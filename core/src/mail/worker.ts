import { setTimeout as delay } from 'node:timers/promises'
import { endExpiredAccounts } from '../accounts/provisional'
import { purgeDueAccounts } from '../account-lifecycle/purge'
import { accountLifecycle } from '../account-lifecycle/service'
import type { openAccountRepository } from '../accounts/repository'
import { pwnedPasswordsRange } from '../auth/password'
import { log } from '../log'
import { accountPasswords } from '../passwords/service'
import { verificationMail } from '../registration/verification-mail'
import type { MailConfig } from './config'
import type { createOutbox } from './outbox'
import { mailpitProvider, MockMailProvider, sesProvider, type MailProvider } from './provider'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>

/** How long the worker rests after it found nothing to do, and how often it looks after accounts. */
export const mailWorkerLimits = { idleMs: 1000, maintenanceMs: 60_000, remindersPerRound: 20 } as const

export type MailWorkerPhase = 'reminders' | 'purge' | 'password_resets' | 'account_recovery' | 'delivery'

/** Everything here belongs to the caller. The worker never closes any of it. */
export interface MailWorkerOptions {
  readonly repository: Repository
  readonly outbox: ReturnType<typeof createOutbox>
  readonly provider: MailProvider
  readonly apiOrigin: string
  readonly abuseKey: Buffer
  /** Opens the requests for password resets and recovery that Core sealed. */
  readonly ingressKey: Buffer
  readonly signal: AbortSignal
  /** Hears what the worker does next, for the record of a failure. */
  readonly onPhase?: (phase: MailWorkerPhase) => void
  /** Hears that every step of a round went through. */
  readonly onRound?: () => void
}

export const openMailProvider = ({ mode, configurationSet, region, mailpitPort }: MailConfig): MailProvider =>
  mode === 'ses' ? sesProvider(configurationSet, undefined, region) : mode === 'mailpit' ? mailpitProvider(mailpitPort) : new MockMailProvider()

/** Send the queued mail and look after reminders, resets, recovery and deleted accounts, one thing at a time, until stopped.
 * A stop lets the running step finish. An error ends the worker, and everything it was doing is still in the database. */
export async function runMailWorker({ repository, outbox, provider, apiOrigin, abuseKey, ingressKey, signal, onPhase, onRound }: MailWorkerOptions) {
  const options = { outbox, ingressKey, screenPassword: pwnedPasswordsRange() }
  const verification = verificationMail(repository, outbox, apiOrigin)
  const passwords = accountPasswords(repository, abuseKey, apiOrigin, options)
  const lifecycle = accountLifecycle(repository, abuseKey, apiOrigin, options)
  /** Do one step unless the worker has to stop. */
  const step = async (phase: MailWorkerPhase, work: () => Promise<unknown>) => {
    if (signal.aborted) return false
    onPhase?.(phase)
    return Boolean(await work())
  }
  let nextMaintenance = 0
  while (!signal.aborted) {
    if (Date.now() >= nextMaintenance) {
      for (let count = 0; count < mailWorkerLimits.remindersPerRound; count++) {
        if (!await step('reminders', () => verification.queueDueReminder())) break
      }
      await step('purge', () => purgeDueAccounts(repository))
      await step('purge', () => endExpiredAccounts(repository))
      nextMaintenance = Date.now() + mailWorkerLimits.maintenanceMs
    }
    const reset = await step('password_resets', () => passwords.processNextReset())
    const recovery = await step('account_recovery', () => lifecycle.processNextRecovery())
    const sent = await step('delivery', () => outbox.deliverNext(provider))
    if (!signal.aborted) onRound?.()
    if (!reset && !recovery && !sent) {
      await delay(mailWorkerLimits.idleMs, undefined, { signal }).catch(error => {
        if (!signal.aborted) throw error
      })
    }
  }
  log('info', 'core.mail_worker_stopped')
}
