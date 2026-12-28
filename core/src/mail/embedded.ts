import type { openAccountRepository } from '../accounts/repository'
import { ConfigError, type CoreConfig } from '../config'
import { log } from '../log'
import { loadMailConfig, type MailConfig } from './config'
import type { createOutbox } from './outbox'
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

export interface EmbeddedMail {
  /** Call once Core serves its players. A second call does nothing. */
  start(): void
  /** Let the running steps finish. Never rejects. */
  close(): Promise<void>
}

export function embeddedMail(config: EmbeddedMailConfig, { repository, outbox, apiOrigin }: CoreResources): EmbeddedMail {
  const stop = new AbortController()
  let running: Promise<unknown> | undefined

  async function worker(mail: MailConfig, onPhase: (phase: MailWorkerPhase) => void) {
    const provider = openMailProvider(mail)
    try {
      await runMailWorker({ repository, outbox, provider, apiOrigin, abuseKey: mail.abuseKey, ingressKey: mail.payloadKey, signal: stop.signal, onPhase })
    } finally {
      provider.close?.()
    }
  }

  const events = (mail: MailConfig) => consumeMailQueue({ queueUrl: mail.queueUrl, region: mail.region, signal: stop.signal,
    handle: createMailNotificationHandler(mail.topic, outbox.suppress, undefined, mail.region) })

  async function run(role: MailRole, mail: MailConfig) {
    let phase = role === 'worker' ? 'provider_setup' : 'queue'
    log('info', 'core.mail_role_started', { role, provider: mail.mode })
    try {
      await (role === 'worker' ? worker(mail, next => { phase = next }) : events(mail))
      log('info', 'core.mail_role_stopped', { role })
    } catch (error) {
      log('error', 'core.mail_role_failed', { role, phase }, error)
    }
  }

  return {
    start() {
      if (stop.signal.aborted) return
      running ??= Promise.all((['worker', 'sqs'] as const).map(role => config[role] && run(role, config[role])))
    },
    async close() {
      stop.abort()
      await running
    },
  }
}
