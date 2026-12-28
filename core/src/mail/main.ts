import { setTimeout as delay } from 'node:timers/promises'
import { purgeDueAccounts } from '../account-lifecycle/purge'
import { accountLifecycle } from '../account-lifecycle/service'
import { pwnedPasswordsRange } from '../auth/password'
import { accountPasswords } from '../passwords/service'
import { openAccountRepository } from '../accounts/repository'
import { loadConfig } from '../config'
import { log, logCommandFailure, logCrashes } from '../log'
import { verificationMail } from '../registration/verification-mail'
import { createOutbox } from './outbox'
import { mailpitProvider, MockMailProvider, sesProvider } from './provider'
import { createMailNotificationHandler, isMailTopic } from './sns'
import { consumeMailQueue, isMailQueueUrl } from './sqs'
import { defaultMailRegion, resolveMailRegion } from './region'

async function run() {
  const config = loadConfig(process.env)
  const command = process.argv[2]
  const mode = process.env.MAIL_PROVIDER ?? (config.mode === 'production' ? '' : 'mock')
  const encodedKey = process.env.MAIL_PAYLOAD_KEY ?? ''
  const encodedSuppressionKey = process.env.MAIL_SUPPRESSION_KEY ?? ''
  const isKey = (value: string) => /^[a-zA-Z0-9+/]{43}=$/.test(value)
  if ((command !== 'worker' && command !== 'sns' && command !== 'sqs') ||
      (!isKey(encodedKey) || !isKey(encodedSuppressionKey)) ||
      !['mock', 'mailpit', 'ses'].includes(mode) || (config.mode === 'production' && mode !== 'ses')) {
    throw new Error('Invalid mail configuration')
  }
  const topic = process.env.SES_SNS_TOPIC_ARN ?? ''
  const configurationSet = process.env.SES_CONFIGURATION_SET ?? ''
  const region = mode === 'ses' ? resolveMailRegion(process.env.AWS_REGION) : defaultMailRegion
  if (mode === 'ses' && (!isMailTopic(topic, region) || !/^[A-Za-z0-9_-]{1,64}$/.test(configurationSet))) {
    throw new Error('Invalid SES configuration')
  }
  if (command !== 'worker' && mode !== 'ses') throw new Error('SNS requires SES configuration')
  const queueUrl = process.env.SES_SQS_QUEUE_URL ?? ''
  if (command === 'sqs' && !isMailQueueUrl(queueUrl, region)) throw new Error('Invalid SQS configuration')
  const encodedAbuseKey = process.env.AUTH_ABUSE_KEY ?? ''
  if (command === 'worker' && (!isKey(encodedAbuseKey) ||
      [encodedKey, encodedSuppressionKey].includes(encodedAbuseKey))) throw new Error('Invalid worker key')
  const port = Number(process.env.MAILPIT_PORT ?? '1025')
  if (mode === 'mailpit' && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid Mailpit port')

  const stop = new AbortController()
  if (command === 'worker' || command === 'sqs') {
    process.once('SIGTERM', () => stop.abort())
    process.once('SIGINT', () => stop.abort())
  }
  const repository = await openAccountRepository(config)
  try {
    await repository.verifyRuntimeSchema()
    const ingressKey = Buffer.from(encodedKey, 'base64')
    const outbox = createOutbox(repository.models, ingressKey, Buffer.from(encodedSuppressionKey, 'base64'))
    if (command === 'sqs') {
      const handle = createMailNotificationHandler(topic, outbox.suppress, undefined, region)
      await consumeMailQueue({ queueUrl, region, handle, signal: stop.signal })
      return
    }
    if (command === 'sns') {
      const chunks: Buffer[] = []
      let size = 0
      for await (const input of process.stdin) {
        const chunk = Buffer.from(input)
        size += chunk.length
        if (size > 256 * 1024) throw new Error('Invalid SNS message size')
        chunks.push(chunk)
      }
      await createMailNotificationHandler(topic, outbox.suppress, undefined, region)(Buffer.concat(chunks).toString())
      return
    }
    const provider = mode === 'ses' ? sesProvider(configurationSet, undefined, region) :
      mode === 'mailpit' ? mailpitProvider(port) : new MockMailProvider()
    const verification = verificationMail(repository, outbox, config.apiPublicUrl)
    const options = { outbox, ingressKey, screenPassword: pwnedPasswordsRange() }
    const abuseKey = Buffer.from(encodedAbuseKey, 'base64')
    const passwords = accountPasswords(repository, abuseKey, config.apiPublicUrl, options)
    const lifecycle = accountLifecycle(repository, abuseKey, config.apiPublicUrl, options)
    log('info', 'core.mail_worker_started', { provider: mode })
    let nextMaintenance = 0
    while (!stop.signal.aborted) {
      if (Date.now() >= nextMaintenance) {
        for (let count = 0; count < 20 && !stop.signal.aborted; count++) {
          if (!await verification.queueDueReminder()) break
        }
        if (!stop.signal.aborted) await purgeDueAccounts(repository)
        nextMaintenance = Date.now() + 60_000
      }
      if (stop.signal.aborted) break
      const reset = await passwords.processNextReset()
      if (stop.signal.aborted) break
      const reactivation = await lifecycle.processNextRecovery()
      if (stop.signal.aborted) break
      const mail = await outbox.deliverNext(provider)
      if (!reset && !reactivation && !mail) {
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

logCrashes()
void run().catch(error => {
  logCommandFailure('core.mail_command_failed', error)
  process.exitCode = 1
})
