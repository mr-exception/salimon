const { generateKeyPairSync, sign } = require('node:crypto')
const { setImmediate: turn } = require('node:timers/promises')
const assert = require('node:assert/strict')
const test = require('node:test')
const { SQSClient } = require('@aws-sdk/client-sqs')
const { createMailNotificationHandler, MailNotificationUnavailable } = require('../dist/mail/sns')
const { consumeMailQueue, isMailQueueUrl, mailQueueLimits } = require('../dist/mail/sqs')

const region = 'us-east-1'
const topic = `arn:aws:sns:${region}:123456789012:fixture`
const queueUrl = `https://sqs.${region}.amazonaws.com/123456789012/salimon-ses-events-queue`
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })

function envelope(event, change = {}) {
  const value = {
    Type: 'Notification', TopicArn: topic, MessageId: 'fixture', Timestamp: '2026-12-09T00:00:00Z',
    Message: JSON.stringify(event), SignatureVersion: '2',
    SigningCertURL: `https://sns.${region}.amazonaws.com/SimpleNotificationService-abc123.pem`,
  }
  const canonical = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map(key => `${key}\n${value[key]}\n`).join('')
  value.Signature = sign('RSA-SHA256', Buffer.from(canonical), privateKey).toString('base64')
  return JSON.stringify({ ...value, ...change })
}
const bounce = (addresses, bounceType = 'Permanent') => ({ eventType: 'Bounce',
  bounce: { bounceType, bouncedRecipients: addresses.map(emailAddress => ({ emailAddress })) } })
const message = (Body, count = 1, id = 'message') => ({
  MessageId: id, ReceiptHandle: 'receipt-' + id, Body, Attributes: { ApproximateReceiveCount: String(count) },
})

// Each entry of `receives` is one poll: a batch, an error to throw, or a function. The consumer stops after the last one.
async function consume(receives, options = {}) {
  const stop = options.stop ?? new AbortController()
  const calls = []
  const reports = []
  const sleeps = []
  let destroyed = 0
  const client = {
    async send(command, { abortSignal }) {
      const name = command.constructor.name.replace('Command', '')
      calls.push({ name, input: command.input })
      assert.ok(abortSignal instanceof AbortSignal)
      if (name !== 'ReceiveMessage') return options.respond?.(name, command.input) ?? {}
      const next = receives.shift()
      if (!receives.length && !options.stop) stop.abort()
      if (next instanceof Error) throw next
      return { Messages: typeof next === 'function' ? await next(abortSignal) : next }
    },
    destroy() { destroyed++ },
  }
  await consumeMailQueue({
    queueUrl, region, client, signal: stop.signal, handle: options.handle, handlerTimeout: options.handlerTimeout,
    report: entry => reports.push(entry), sleep: async milliseconds => { sleeps.push(milliseconds) },
  })
  assert.equal(destroyed, 0, 'an injected client belongs to its caller')
  const named = name => calls.filter(call => call.name === name).map(call => call.input)
  return { calls, reports, sleeps, deleted: named('DeleteMessage'), deferred: named('ChangeMessageVisibility'),
    received: named('ReceiveMessage'), events: reports.map(entry => entry.event) }
}
const verified = suppress => createMailNotificationHandler(topic, suppress, async () => publicKey, region)

test('queue URL must be the canonical Standard queue in the selected region', async () => {
  assert.equal(isMailQueueUrl(queueUrl, region), true)
  for (const invalid of ['', queueUrl + '\n', queueUrl + '.fifo', queueUrl + '/', queueUrl + '?a=1',
    queueUrl.replace('https', 'http'), queueUrl.replace('us-east-1', 'eu-central-1'),
    queueUrl.replace('amazonaws.com', 'amazonaws.com.example.test'), queueUrl.replace('sqs.', 'user@sqs.'),
    queueUrl.replace('123456789012', '123'), 'https://queue.amazonaws.com/123456789012/fixture']) {
    assert.equal(isMailQueueUrl(invalid, region), false, invalid)
  }
  const client = { send: () => assert.fail('must not poll'), destroy: () => assert.fail('must not close') }
  await assert.rejects(consumeMailQueue({ queueUrl, region: 'eu-central-1', client, handle: async () => {},
    signal: new AbortController().signal }), /Invalid mail queue/)
})

test('polls with bounded settings and acknowledges only after every recipient is suppressed', async () => {
  const order = []
  const suppress = async (address, reason) => { await turn(); order.push([address, reason]) }
  const body = envelope(bounce(['one@example.test', 'two@example.test']))
  const result = await consume([[message(body)]], {
    handle: input => { assert.equal(input, body); return verified(suppress)(input) },
    respond: name => { order.push(name) },
  })
  assert.deepEqual(order, [['one@example.test', 'bounce'], ['two@example.test', 'bounce'], 'DeleteMessage'])
  assert.deepEqual(result.received, [{ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20,
    VisibilityTimeout: 120, MessageSystemAttributeNames: ['ApproximateReceiveCount'] }])
  assert.deepEqual(result.deleted, [{ QueueUrl: queueUrl, ReceiptHandle: 'receipt-message' }])
  assert.deepEqual(result.deferred, [])
  assert.deepEqual(result.sleeps, [])
  assert.deepEqual(result.events, ['core.mail_events_started', 'core.mail_event_processed', 'core.mail_events_stopped'])
})

test('verified events that need no suppression are acknowledged', async () => {
  const result = await consume([[
    message(envelope(bounce(['one@example.test'], 'Transient')), 1, 'transient'),
    message(envelope({ eventType: 'Delivery' }), 1, 'delivery'),
  ]], { handle: verified(async () => assert.fail('must not suppress')) })
  assert.deepEqual(result.deleted.map(input => input.ReceiptHandle).sort(), ['receipt-delivery', 'receipt-transient'])
})

test('untrusted, malformed and oversized envelopes are never suppressed or acknowledged', async () => {
  const event = bounce(['private@example.test'])
  const certificate = `https://sns.${region}.amazonaws.com/SimpleNotificationService-abc123.pem`
  const invalid = [
    envelope(event, { TopicArn: topic + '-other' }),
    envelope(event, { SignatureVersion: '1' }),
    envelope(event, { Signature: Buffer.from('forged').toString('base64') }),
    envelope(event, { Message: JSON.stringify(bounce(['forged@example.test'])) }),
    envelope(event, { SigningCertURL: 'https://example.test/cert.pem' }),
    envelope(event, { SigningCertURL: certificate.replace(region, 'eu-central-1') }),
    envelope(event, { Type: 'SubscriptionConfirmation' }),
    envelope(event, { Padding: 'x'.repeat(256 * 1024) }),
    JSON.stringify(event), // Raw delivery drops the signed envelope.
    'not json', '',
  ]
  const messages = invalid.map((body, index) => message(body, 1, 'm' + index))
  const result = await consume([messages.slice(0, 10), messages.slice(10)], {
    handle: verified(async () => assert.fail('must not suppress')),
  })
  assert.deepEqual(result.deleted, [])
  assert.equal(result.deferred.length, invalid.length)
  assert.equal(result.events.filter(name => name === 'core.mail_event_rejected').length, invalid.length)
  assert.deepEqual(result.sleeps, [], 'a poison message must not slow down valid events')
  assert.doesNotMatch(JSON.stringify(result.reports), /example\.test|receipt|Signature|123456789012/)
})

test('one poison message does not block the valid messages in its batch', async () => {
  const suppressed = []
  const result = await consume([[
    message('not json', 3, 'poison'), message(envelope(bounce(['one@example.test'])), 1, 'valid'),
  ]], { handle: verified(async address => { suppressed.push(address) }) })
  assert.deepEqual(suppressed, ['one@example.test'])
  assert.deepEqual(result.deleted.map(input => input.ReceiptHandle), ['receipt-valid'])
  assert.deepEqual(result.deferred, [{ QueueUrl: queueUrl, ReceiptHandle: 'receipt-poison', VisibilityTimeout: 480 }])
})

test('partial recipient failure keeps the message, and redelivery completes it', async () => {
  const suppressed = new Set()
  let failing = true
  const handle = verified(async address => {
    if (address === 'two@example.test' && failing) {
      failing = false
      throw Object.assign(new Error('private two@example.test'), { code: 'ECONNRESET' })
    }
    suppressed.add(address)
  })
  const body = envelope(bounce(['one@example.test', 'two@example.test']))
  const result = await consume([[message(body)], [message(body, 2)]], { handle })
  assert.deepEqual([...suppressed], ['one@example.test', 'two@example.test'])
  assert.deepEqual(result.calls.map(call => call.name),
    ['ReceiveMessage', 'ChangeMessageVisibility', 'ReceiveMessage', 'DeleteMessage'])
  assert.deepEqual(result.sleeps, [1000])
  const { error, ...report } = result.reports[1]
  assert.deepEqual(report, { level: 'warn', event: 'core.mail_event_retry', messageId: 'message',
    receiveCount: 1, category: 'connection_reset' })
  assert.equal(error.name, 'MailNotificationUnavailable')
  assert.doesNotMatch(JSON.stringify(result.reports), /example\.test/)
})

test('certificate outage is retried rather than treated as a rejection', async () => {
  const handle = createMailNotificationHandler(topic, async () => assert.fail('must not suppress'),
    async () => { throw new Error('offline') }, region)
  const result = await consume([[message(envelope(bounce(['one@example.test'])))]], { handle })
  assert.deepEqual(result.deleted, [])
  assert.equal(result.events[1], 'core.mail_event_retry')
})

test('retry delay grows with the receive count and stays bounded', async () => {
  const counts = [1, 2, 3, 4, 10, 5000]
  const result = await consume([counts.map(count => message('', count, 'm' + count))], {
    handle: async () => { throw new MailNotificationUnavailable('offline') },
    respond: () => { throw new Error('visibility request failed') },
  })
  assert.deepEqual(result.deferred.map(input => input.VisibilityTimeout), [120, 240, 480, 900, 900, 900])
  assert.equal(result.events.filter(name => name === 'core.mail_event_defer_failed').length, counts.length)
})

test('failed acknowledgement is safe to redeliver', async () => {
  const suppressed = []
  let failed = false
  const body = envelope(bounce(['one@example.test']))
  const result = await consume([[message(body)], [message(body, 2)]], {
    handle: verified(async address => { suppressed.push(address) }),
    respond: () => { if (!failed) { failed = true; throw new Error('offline') } },
  })
  assert.deepEqual(suppressed, ['one@example.test', 'one@example.test'])
  assert.equal(result.deleted.length, 2)
  assert.deepEqual(result.events.slice(1, 3), ['core.mail_event_ack_failed', 'core.mail_event_processed'])
})

test('queue outage backs off up to the limit, recovers and resets', async () => {
  const outage = Object.assign(new Error(`Denied for ${queueUrl}`), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })
  const result = await consume([...Array(8).fill(outage), [], outage, []], { handle: async () => {} })
  assert.deepEqual(result.sleeps, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 1000])
  const { error, ...report } = result.reports[1]
  assert.deepEqual(report, { level: 'warn', event: 'core.mail_queue_unavailable', category: 'aws_access_denied' })
  assert.equal(error.name, 'AccessDenied')
  assert.doesNotMatch(JSON.stringify(result.reports), /123456789012/)
})

test('a stalled handler is abandoned without acknowledgement, even if it finishes later', async () => {
  let finish
  const result = await consume([[message('stalled')]], {
    handle: () => new Promise(resolve => { finish = resolve }), handlerTimeout: 5,
  })
  finish()
  await turn()
  assert.deepEqual(result.deleted, [])
  assert.equal(result.deferred.length, 1)
  assert.equal(result.events[1], 'core.mail_event_retry')
})

test('shutdown interrupts an idle poll and finishes in-flight messages before returning', async () => {
  const idle = new AbortController()
  const polling = consume([signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
    idle.abort()
  })], { stop: idle, handle: async () => {} })
  assert.deepEqual((await polling).events, ['core.mail_events_started', 'core.mail_events_stopped'])

  const busy = new AbortController()
  const result = await consume([[message('in-flight')], () => assert.fail('must not poll again')], {
    stop: busy, handle: async () => { busy.abort(); await turn() },
  })
  assert.equal(result.received.length, 1)
  assert.equal(result.deleted.length, 1)

  // Shutdown work must fit the 60 second stop grace period in Compose.
  assert.ok(mailQueueLimits.handlerTimeout + mailQueueLimits.requestTimeout < 45_000)
  assert.ok(mailQueueLimits.handlerTimeout + mailQueueLimits.requestTimeout < mailQueueLimits.visibilitySeconds * 1000)
})

test('default client targets the configured queue host and leaves retries to the consumer', async t => {
  const stop = new AbortController()
  const seen = []
  t.mock.method(SQSClient.prototype, 'send', async function (command) {
    seen.push([await this.config.region(), await this.config.maxAttempts(), command.input.QueueUrl])
    stop.abort()
    return {}
  })
  const destroy = t.mock.method(SQSClient.prototype, 'destroy')
  await consumeMailQueue({ queueUrl, region, signal: stop.signal, handle: async () => {}, report() {} })
  assert.deepEqual(seen, [[region, 1, queueUrl]])
  assert.equal(destroy.mock.callCount(), 1)
})
