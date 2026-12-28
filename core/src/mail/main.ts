import { setTimeout as delay } from 'node:timers/promises'
import { purgeDueAccounts } from '../account-lifecycle/purge'
import { accountLifecycle } from '../account-lifecycle/service'
import { pwnedPasswordsRange } from '../auth/password'
import { accountPasswords } from '../passwords/service'
import { openAccountRepository } from '../accounts/repository'
import { loadConfig } from '../config'
import { log, logCommandFailure, logCrashes } from '../log'
import { verificationMail } from '../registration/verification-mail'
import { loadMailConfig, type MailCommand } from './config'
import { createOutbox } from './outbox'
import { mailpitProvider, MockMailProvider, sesProvider } from './provider'
import { createMailNotificationHandler } from './sns'
import { consumeMailQueue } from './sqs'

const commands: readonly MailCommand[] = ['worker', 'sns', 'sqs']
const command = commands.find(name => name === process.argv[2])
/** What the command is doing, for the record of its failure. */
let phase = 'command'

async function run() {
  if (!command) throw new Error('Unknown mail command')
  phase = 'configuration'
  const config = loadConfig(process.env)
  const mail = loadMailConfig(command, process.env, config)
  log('info', 'core.mail_command_starting', { component: 'mail', command, provider: mail.mode })

  const stop = new AbortController()
  if (command === 'worker' || command === 'sqs') {
    process.once('SIGTERM', () => stop.abort())
    process.once('SIGINT', () => stop.abort())
  }
  phase = 'database_connection'
  const repository = await openAccountRepository(config)
  try {
    phase = 'database_schema'
    await repository.verifyRuntimeSchema()
    const outbox = createOutbox(repository.models, mail.payloadKey, mail.suppressionKey)
    if (command === 'sqs') {
      phase = 'queue'
      const handle = createMailNotificationHandler(mail.topic, outbox.suppress, undefined, mail.region)
      await consumeMailQueue({ queueUrl: mail.queueUrl, region: mail.region, handle, signal: stop.signal })
      return
    }
    if (command === 'sns') {
      phase = 'input'
      const chunks: Buffer[] = []
      let size = 0
      for await (const input of process.stdin) {
        const chunk = Buffer.from(input)
        size += chunk.length
        if (size > 256 * 1024) throw new Error('Invalid SNS message size')
        chunks.push(chunk)
      }
      phase = 'notification'
      await createMailNotificationHandler(mail.topic, outbox.suppress, undefined, mail.region)(Buffer.concat(chunks).toString())
      return
    }
    phase = 'provider_setup'
    const provider = mail.mode === 'ses' ? sesProvider(mail.configurationSet, undefined, mail.region)
      : mail.mode === 'mailpit' ? mailpitProvider(mail.mailpitPort) : new MockMailProvider()
    const verification = verificationMail(repository, outbox, config.apiPublicUrl)
    const options = { outbox, ingressKey: mail.payloadKey, screenPassword: pwnedPasswordsRange() }
    const passwords = accountPasswords(repository, mail.abuseKey, config.apiPublicUrl, options)
    const lifecycle = accountLifecycle(repository, mail.abuseKey, config.apiPublicUrl, options)
    log('info', 'core.mail_worker_started', { provider: mail.mode })
    let nextMaintenance = 0
    while (!stop.signal.aborted) {
      if (Date.now() >= nextMaintenance) {
        phase = 'reminders'
        for (let count = 0; count < 20 && !stop.signal.aborted; count++) {
          if (!await verification.queueDueReminder()) break
        }
        phase = 'purge'
        if (!stop.signal.aborted) await purgeDueAccounts(repository)
        nextMaintenance = Date.now() + 60_000
      }
      if (stop.signal.aborted) break
      phase = 'password_resets'
      const reset = await passwords.processNextReset()
      if (stop.signal.aborted) break
      phase = 'account_recovery'
      const reactivation = await lifecycle.processNextRecovery()
      if (stop.signal.aborted) break
      phase = 'delivery'
      const sent = await outbox.deliverNext(provider)
      if (!reset && !reactivation && !sent) {
        await delay(1000, undefined, { signal: stop.signal }).catch(error => {
          if (error.name !== 'AbortError') throw error
        })
      }
    }
    log('info', 'core.mail_worker_stopped')
  } finally {
    await repository.close()
  }
}

logCrashes({ component: 'mail', command })
void run().catch(error => {
  logCommandFailure('core.mail_command_failed', error, { component: 'mail', command: command ?? 'unknown', phase })
  process.exitCode = 1
})
