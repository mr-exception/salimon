import { openAccountRepository } from '../accounts/repository'
import { ConfigError, loadConfig } from '../config'
import { log, logCommandFailure, logCrashes } from '../log'
import { loadMailConfig, type MailCommand } from './config'
import { embeddedMailVariables, mailRoleEmbedded } from './embedded'
import { createOutbox } from './outbox'
import { createMailNotificationHandler } from './sns'
import { consumeMailQueue } from './sqs'
import { openMailProvider, runMailWorker } from './worker'

// The standalone mail commands. The work itself is in `worker.ts` and `sqs.ts`, which start nothing when they are imported.

const commands: readonly MailCommand[] = ['worker', 'sns', 'sqs']
const command = commands.find(name => name === process.argv[2])
/** What the command is doing, for the record of its failure. */
let phase = 'command'

async function readInput(limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const input of process.stdin) {
    const chunk = Buffer.from(input)
    size += chunk.length
    if (size > limit) throw new Error('Invalid SNS message size')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString()
}

async function run() {
  if (!command) throw new Error('Unknown mail command')
  phase = 'configuration'
  const config = loadConfig(process.env)
  // One environment for Core and this command would run the role twice.
  if (command !== 'sns' && mailRoleEmbedded(command, process.env)) throw new ConfigError(embeddedMailVariables[command])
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
    if (command === 'worker') {
      phase = 'provider_setup'
      const provider = openMailProvider(mail)
      log('info', 'core.mail_worker_started', { provider: mail.mode })
      try {
        await runMailWorker({ repository, outbox, provider, apiOrigin: config.apiPublicUrl, abuseKey: mail.abuseKey, ingressKey: mail.payloadKey,
          signal: stop.signal, onPhase: next => { phase = next } })
      } finally {
        provider.close?.()
      }
      return
    }
    const handle = createMailNotificationHandler(mail.topic, outbox.suppress, undefined, mail.region)
    if (command === 'sqs') {
      phase = 'queue'
      await consumeMailQueue({ queueUrl: mail.queueUrl, region: mail.region, handle, signal: stop.signal })
      return
    }
    phase = 'input'
    const envelope = await readInput(256 * 1024)
    phase = 'notification'
    await handle(envelope)
  } finally {
    await repository.close()
  }
}

logCrashes({ component: 'mail', command })
void run().catch(error => {
  logCommandFailure('core.mail_command_failed', error, { component: 'mail', command: command ?? 'unknown', phase })
  process.exitCode = 1
})
