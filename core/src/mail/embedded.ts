import { setTimeout as delay } from 'node:timers/promises'
import type { openAccountRepository } from '../accounts/repository'
import { ConfigError, type CoreConfig } from '../config'
import { log } from '../log'
import { loadMailConfig, type MailConfig } from './config'
import type { createOutbox } from './outbox'
import { PermanentMailFailure, type MailProvider } from './provider'
import { createMailNotificationHandler } from './sns'
import { consumeMailQueue } from './sqs'
import { openMailProvider, runMailWorker, type MailWorkerPhase } from './worker'

/** Core runs these inside its own process. The standalone commands `worker` and `sqs` do the same work. */
export type MailRole = 'worker' | 'sqs'

/** Which variable gives each role to Core. */
export const embeddedMailVariables = { worker: 'MAIL_WORKER_EMBEDDED', sqs: 'MAIL_EVENTS_EMBEDDED' } as const satisfies Record<MailRole, string>

/** Whether this environment gives the role to Core. */
export function mailRoleEmbedded(role: MailRole, env: NodeJS.ProcessEnv) {
  const variable = embeddedMailVariables[role]
  const value = env[variable] || 'false'
  if (value !== 'true' && value !== 'false') throw new ConfigError(variable)
  return value === 'true'
}

export type EmbeddedMailConfig = Readonly<Partial<Record<MailRole, MailConfig>>>

/** Both roles are off by default. A role that is on needs everything that its command needs, and Core with authentication. */
export function loadEmbeddedMailConfig(env: NodeJS.ProcessEnv, core: Pick<CoreConfig, 'mode'>): EmbeddedMailConfig {
  const config: Partial<Record<MailRole, MailConfig>> = {}
  for (const role of ['worker', 'sqs'] as const) {
    if (!mailRoleEmbedded(role, env)) continue
    // Only then does Core open the accounts that both roles work on.
    if (env.AUTH_ENABLED !== 'true') throw new ConfigError(embeddedMailVariables[role])
    config[role] = loadMailConfig(role, env, core)
  }
  return config
}

/** What Core already has open. It stays Core's, which closes it only after `close` of the roles has ended. */
interface CoreResources {
  readonly repository: Awaited<ReturnType<typeof openAccountRepository>>
  readonly outbox: ReturnType<typeof createOutbox>
  readonly apiOrigin: string
}

export type MailRoleState = 'starting' | 'running' | 'degraded' | 'stopped'

export interface EmbeddedMail {
  /** Call once Core serves its players. A second call does nothing. */
  start(): void
  /** What each role of this Core is doing. Fixed words, so anyone may see them. */
  states(): Readonly<Partial<Record<MailRole, MailRoleState>>>
  /** Let the running steps finish, but do not wait for one that hangs. Never rejects. */
  close(): Promise<void>
}

/** A failed role tries again after `minRetryMs`, then after twice as long each time. `closeMs` covers the longest step of
 * either role and leaves the rest of Core time to close within the 60 seconds of its container. */
export const embeddedMailLimits = { minRetryMs: 1000, maxRetryMs: 60_000, closeMs: 40_000 }

/** Run the roles that Core has. Whatever happens to one, Core and the other go on. */
export function embeddedMail(config: EmbeddedMailConfig, { repository, outbox, apiOrigin }: CoreResources,
  limits = embeddedMailLimits, provider?: MailProvider): EmbeddedMail {
  const stop = new AbortController()
  const roles = (['worker', 'sqs'] as const).filter(role => config[role])
  const states = new Map<MailRole, MailRoleState>(roles.map(role => [role, 'starting']))
  let running: Promise<unknown> | undefined

  /** `failure` is what went wrong last, or undefined when all is well. */
  function report(role: MailRole, failure: unknown) {
    const before = states.get(role)
    const now = failure === undefined ? 'running' : 'degraded'
    if (before === now || stop.signal.aborted) return
    states.set(role, now)
    if (failure !== undefined) log('warn', 'core.mail_role_degraded', { role }, failure)
    else log('info', before === 'degraded' ? 'core.mail_role_recovered' : 'core.mail_role_running', { role })
  }

  async function worker(mail: MailConfig, onPhase: (phase: MailWorkerPhase) => void, onHealthy: () => void) {
    const mailer = provider ?? openMailProvider(mail)
    /** The outbox keeps and retries a mail that the provider did not take, so only the state of the role shows it. */
    let failure: unknown
    const watched: MailProvider = { send: (message, signal) => mailer.send(message, signal).then(id => {
      failure = undefined
      return id
    }, error => {
      if (!(error instanceof PermanentMailFailure)) failure = error
      throw error
    }) }
    try {
      await runMailWorker({ repository, outbox, provider: watched, apiOrigin, abuseKey: mail.abuseKey, ingressKey: mail.payloadKey,
        signal: stop.signal, onPhase, onRound: () => {
          onHealthy()
          report('worker', failure)
        } })
    } finally {
      if (mailer !== provider) mailer.close?.()
    }
  }

  const events = (mail: MailConfig, onHealthy: () => void) => consumeMailQueue({ queueUrl: mail.queueUrl, region: mail.region, signal: stop.signal,
    handle: createMailNotificationHandler(mail.topic, outbox.suppress, undefined, mail.region),
    onHealth: failure => {
      if (failure === undefined) onHealthy()
      report('sqs', failure)
    } })

  /** One run at a time, so a role never works twice at once. */
  async function supervise(role: MailRole, mail: MailConfig) {
    let failures = 0
    const healthy = () => { failures = 0 }
    log('info', 'core.mail_role_started', { role, provider: mail.mode })
    while (!stop.signal.aborted) {
      let phase = role === 'worker' ? 'provider_setup' : 'queue'
      try {
        await (role === 'worker' ? worker(mail, next => { phase = next }, healthy) : events(mail, healthy))
      } catch (error) {
        const retryMs = Math.min(limits.minRetryMs * 2 ** failures, limits.maxRetryMs)
        failures = Math.min(failures + 1, 10)
        if (!stop.signal.aborted) states.set(role, 'degraded')
        log('error', 'core.mail_role_failed', { role, phase, ...(!stop.signal.aborted && { retryMs }) }, error)
        // Only the stop ends this early.
        await delay(retryMs, undefined, { signal: stop.signal }).catch(() => undefined)
      }
    }
    states.set(role, 'stopped')
    log('info', 'core.mail_role_stopped', { role })
  }

  return {
    states: () => Object.fromEntries(states),
    start() {
      if (stop.signal.aborted) return
      running ??= Promise.all(roles.map(role => supervise(role, config[role]!)))
    },
    async close() {
      stop.abort()
      const finished = new AbortController()
      const late = delay(limits.closeMs, true, { signal: finished.signal }).catch(() => false)
      if (await Promise.race([running, late]) === true) {
        // Its lease or visibility timeout runs out, and the next start does the work again.
        log('error', 'core.mail_role_abandoned', { roles: roles.filter(role => states.get(role) !== 'stopped').join(' ') })
      }
      finished.abort()
    },
  }
}
