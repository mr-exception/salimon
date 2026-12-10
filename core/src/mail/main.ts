import { setTimeout as delay } from 'node:timers/promises'
import { openAccountRepository } from '../accounts/repository'
import { loadConfig } from '../config'
import { verificationMail } from '../registration/verification-mail'
import { createOutbox } from './outbox'
import { mailpitProvider, MockMailProvider, sesProvider } from './provider'
import { createMailNotificationHandler, isMailTopic } from './sns'

async function run() {
  const config = loadConfig(process.env)
  const command = process.argv[2]
  const mode = process.env.MAIL_PROVIDER ?? (config.mode === 'production' ? '' : 'mock')
  const encodedKey = process.env.MAIL_PAYLOAD_KEY ?? ''
  const encodedSuppressionKey = process.env.MAIL_SUPPRESSION_KEY ?? ''
  const isKey = (value: string) => /^[a-zA-Z0-9+/]{43}=$/.test(value)
  if ((command !== 'worker' && command !== 'sns') ||
      (!isKey(encodedKey) || !isKey(encodedSuppressionKey)) ||
      !['mock', 'mailpit', 'ses'].includes(mode) || (config.mode === 'production' && mode !== 'ses')) {
    throw new Error('Invalid mail configuration')
  }
  const topic = process.env.SES_SNS_TOPIC_ARN ?? ''
  const configurationSet = process.env.SES_CONFIGURATION_SET ?? ''
  if (mode === 'ses' && (!isMailTopic(topic) || !/^[A-Za-z0-9_-]{1,64}$/.test(configurationSet))) {
    throw new Error('Invalid SES configuration')
  }
  if (command === 'sns' && mode !== 'ses') throw new Error('SNS requires SES configuration')
  const port = Number(process.env.MAILPIT_PORT ?? '1025')
  if (mode === 'mailpit' && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid Mailpit port')

  const repository = await openAccountRepository(config)
  try {
    const outbox = createOutbox(repository.models, Buffer.from(encodedKey, 'base64'), Buffer.from(encodedSuppressionKey, 'base64'))
    if (command === 'sns') {
      const chunks: Buffer[] = []
      let size = 0
      for await (const input of process.stdin) {
        const chunk = Buffer.from(input)
        size += chunk.length
        if (size > 256 * 1024) throw new Error('Invalid SNS message size')
        chunks.push(chunk)
      }
      await createMailNotificationHandler(topic, outbox.suppress)(Buffer.concat(chunks).toString())
      return
    }
    const provider = mode === 'ses' ? sesProvider(configurationSet) :
      mode === 'mailpit' ? mailpitProvider(port) : new MockMailProvider()
    const verification = verificationMail(repository, outbox, config.apiPublicUrl)
    let nextReminderSweep = 0
    let stop = false
    process.once('SIGTERM', () => { stop = true })
    process.once('SIGINT', () => { stop = true })
    while (!stop) {
      if (Date.now() >= nextReminderSweep) {
        // Bound the batch so reminders cannot starve existing deliveries.
        for (let count = 0; count < 20 && !stop; count++) {
          if (!await verification.queueDueReminder()) break
        }
        nextReminderSweep = Date.now() + 60_000
      }
      if (!await outbox.deliverNext(provider) && !stop) await delay(1000)
    }
  } finally {
    await repository.close()
  }
}

void run().catch(() => {
  process.stderr.write('{"level":"error","event":"core.mail_command_failed"}\n')
  process.exitCode = 1
})
