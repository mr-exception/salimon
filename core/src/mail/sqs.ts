import { setTimeout as delay } from 'node:timers/promises'
import {
  ChangeMessageVisibilityCommand, DeleteMessageCommand, ReceiveMessageCommand, SQSClient, type Message,
} from '@aws-sdk/client-sqs'
import { errorCategory } from '../diagnostics'
import { describeError, log, type ErrorDescription, type Level } from '../log'
import { resolveMailRegion, type MailRegion } from './region'
import { MailNotificationUnavailable } from './sns'

// Every message in a batch is handled concurrently; the next receive waits for the whole batch.
export const mailQueueLimits = {
  batch: 10,
  waitSeconds: 20,
  visibilitySeconds: 120,
  maxVisibilitySeconds: 900,
  receiveTimeout: 30_000,
  handlerTimeout: 30_000,
  requestTimeout: 5000,
  minBackoff: 1000,
  maxBackoff: 60_000,
} as const

type Diagnostic = { level: Level; event: string } & Record<string, string | number | ErrorDescription>
type Options = {
  queueUrl: string
  region: MailRegion
  handle: (body: string) => Promise<void>
  signal: AbortSignal
  /** Belongs to the caller. Without one the consumer opens its own and closes it at the end. */
  client?: Pick<SQSClient, 'send'>
  /** Hears after every poll whether it and all its messages went well, or what failed last. */
  onHealth?: (failure: unknown) => void
  report?: (entry: Diagnostic) => void
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<unknown>
  handlerTimeout?: number
}

/** Accept only the canonical regional URL of a Standard queue. */
export function isMailQueueUrl(value: string, region: MailRegion) {
  const match = /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\/\d{12}\/[A-Za-z0-9_-]{1,80}$/.exec(value)
  return match?.[0] === value && match[1] === region
}

function category(error: unknown) {
  const known = errorCategory(error)
  if (known !== 'unexpected_error') return known
  // Name an AWS error that has no category. Its names are fixed identifiers. Messages can contain account details and are never reported.
  const name = error instanceof Error ? error.name : ''
  return /^[A-Za-z]{1,64}$/.test(name) ? name : known
}

const backoff = (failures: number) =>
  Math.min(mailQueueLimits.minBackoff * 2 ** (failures - 1), mailQueueLimits.maxBackoff)

/** Relay original SNS envelopes from the queue until stopped. A message is deleted only after its handler succeeds. */
export async function consumeMailQueue(options: Options) {
  const { queueUrl, handle, signal } = options
  const region = resolveMailRegion(options.region)
  if (!isMailQueueUrl(queueUrl, region)) throw new Error('Invalid mail queue')
  const own = options.client ? undefined : new SQSClient({ region, maxAttempts: 1 })
  const client = options.client ?? own!
  const report = options.report ?? (({ level, event, ...fields }) => log(level, event, fields))
  const sleep = options.sleep ?? ((milliseconds, stop) => delay(milliseconds, undefined, { signal: stop }))
  const handlerTimeout = options.handlerTimeout ?? mailQueueLimits.handlerTimeout
  const request = () => ({ abortSignal: AbortSignal.timeout(mailQueueLimits.requestTimeout) })

  async function handleInTime(body: string) {
    const settled = new AbortController()
    const deadline = delay(handlerTimeout, undefined, { signal: settled.signal }).then(() => {
      throw new MailNotificationUnavailable('Mail notification timed out')
    })
    try { await Promise.race([handle(body), deadline]) } finally { settled.abort() }
  }

  let failure: unknown
  /** Returns false when a dependency failed, so that intake slows down. */
  async function relay(message: Message) {
    const { MessageId: messageId = 'unknown', ReceiptHandle: receipt, Body: body = '' } = message
    const receiveCount = Math.max(1, Number(message.Attributes?.ApproximateReceiveCount) || 1)
    const context = { messageId, receiveCount }
    try {
      await handleInTime(body)
    } catch (error) {
      const unavailable = error instanceof MailNotificationUnavailable
      report({
        level: unavailable ? 'warn' : 'error',
        event: unavailable ? 'core.mail_event_retry' : 'core.mail_event_rejected', ...context,
        ...(unavailable && { category: category(error.cause ?? error) }), error: describeError(error),
      })
      // Rejected envelopes also stay queued. The redrive policy moves them to the dead-letter queue.
      const seconds = Math.min(mailQueueLimits.visibilitySeconds * 2 ** Math.min(receiveCount - 1, 10),
        mailQueueLimits.maxVisibilitySeconds)
      try {
        await client.send(new ChangeMessageVisibilityCommand({
          QueueUrl: queueUrl, ReceiptHandle: receipt, VisibilityTimeout: seconds,
        }), request())
      } catch (deferral) {
        // The visibility timeout from the receive still applies.
        report({ level: 'warn', event: 'core.mail_event_defer_failed', ...context, category: category(deferral), error: describeError(deferral) })
      }
      if (unavailable) failure = error
      return !unavailable
    }
    try {
      await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: receipt }), request())
    } catch (error) {
      // Redelivery repeats an idempotent suppression and another acknowledgement.
      report({ level: 'warn', event: 'core.mail_event_ack_failed', ...context, category: category(error), error: describeError(error) })
      failure = error
      return false
    }
    report({ level: 'info', event: 'core.mail_event_processed', ...context })
    return true
  }

  let failures = 0
  try {
    report({ level: 'info', event: 'core.mail_events_started' })
    while (!signal.aborted) {
      let healthy: boolean
      try {
        const { Messages: messages = [] } = await client.send(new ReceiveMessageCommand({
          QueueUrl: queueUrl, MaxNumberOfMessages: mailQueueLimits.batch, WaitTimeSeconds: mailQueueLimits.waitSeconds,
          VisibilityTimeout: mailQueueLimits.visibilitySeconds, MessageSystemAttributeNames: ['ApproximateReceiveCount'],
        }), { abortSignal: AbortSignal.any([signal, AbortSignal.timeout(mailQueueLimits.receiveTimeout)]) })
        healthy = (await Promise.all(messages.map(relay))).every(Boolean)
      } catch (error) {
        if (signal.aborted) break
        report({ level: 'warn', event: 'core.mail_queue_unavailable', category: category(error), error: describeError(error) })
        failure = error
        healthy = false
      }
      if (healthy) failure = undefined
      options.onHealth?.(failure)
      failures = healthy ? 0 : Math.min(failures + 1, 10)
      if (failures) {
        await sleep(backoff(failures), signal).catch(error => {
          if (!signal.aborted) throw error
        })
      }
    }
  } finally {
    own?.destroy()
    report({ level: 'info', event: 'core.mail_events_stopped' })
  }
}
