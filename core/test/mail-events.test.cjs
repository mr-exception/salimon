const { execFileSync, spawn } = require('node:child_process')
const { createHash, randomBytes, randomUUID, sign } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const test = require('node:test')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')

const region = 'us-east-1'
const topic = `arn:aws:sns:${region}:123456789012:fixture`
const queueUrl = `https://sqs.${region}.amazonaws.com/123456789012/fixture-queue`

async function until(check, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('Timed out waiting for ' + label)
}

// Runs the compiled command with the real AWS SDK. The preload sends its HTTPS requests to a loopback SQS stub.
test('compiled SQS consumer persists suppression and survives failure, crash and restart', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'core-mail-events-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const keyFile = join(directory, 'key.pem')
  const certificateFile = join(directory, 'certificate.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=sns.fixture.invalid', '-days', '1',
    '-keyout', keyFile, '-out', certificateFile], { stdio: 'ignore' })
  const privateKey = await readFile(keyFile, 'utf8')
  const certificate = await readFile(certificateFile, 'utf8')

  const uri = localAuthMongoUri()
  const database = 'core_mail_events_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  t.after(async () => { try { await client.db(database).dropDatabase() } finally { await client.close() } })
  await requireLocalReplicaPrimary(client)
  const repository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database })
  t.after(() => repository.close())
  await repository.applyIndexes()
  const payloadKey = randomBytes(32)
  const suppressionKey = randomBytes(32)
  const outbox = createOutbox(repository.models, payloadKey, suppressionKey)
  const suppressions = () => repository.models.suppression.countDocuments()

  const queue = new Map()
  const requests = []
  let holdDelete = null
  let certificateFailures = 0
  function publish(event, change = {}) {
    const value = {
      Type: 'Notification', TopicArn: topic, MessageId: randomUUID(), Timestamp: new Date().toISOString(),
      Message: JSON.stringify(event), SignatureVersion: '2',
      SigningCertURL: `https://sns.${region}.amazonaws.com/SimpleNotificationService-abc123.pem`,
    }
    const canonical = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map(key => `${key}\n${value[key]}\n`).join('')
    value.Signature = sign('RSA-SHA256', Buffer.from(canonical), privateKey).toString('base64')
    const id = randomUUID()
    const body = JSON.stringify({ ...value, ...change })
    queue.set(id, { body, visible: true, receives: 0 })
    return { id, body }
  }
  const bounce = (...addresses) => ({ eventType: 'Bounce', bounce: { bounceType: 'Permanent',
    bouncedRecipients: addresses.map(emailAddress => ({ emailAddress })) } })

  const server = createServer(async (request, response) => {
    if (request.url === '/certificate') {
      if (certificateFailures-- > 0) response.statusCode = 503
      return response.end(certificate)
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const action = request.headers['x-amz-target']
    const input = JSON.parse(Buffer.concat(chunks))
    requests.push({ action, input, host: request.headers.host, authorization: request.headers.authorization })
    response.setHeader('content-type', 'application/x-amz-json-1.0')
    if (action === 'AmazonSQS.ReceiveMessage') {
      const ready = [...queue].filter(([, message]) => message.visible).slice(0, input.MaxNumberOfMessages)
      if (!ready.length) await delay(50)
      return response.end(JSON.stringify({ Messages: ready.map(([id, message]) => {
        message.visible = false
        return { MessageId: id, ReceiptHandle: id, Body: message.body,
          MD5OfBody: createHash('md5').update(message.body).digest('hex'),
          Attributes: { ApproximateReceiveCount: String(++message.receives) } }
      }) }))
    }
    const message = queue.get(input.ReceiptHandle)
    if (action === 'AmazonSQS.DeleteMessage') {
      if (holdDelete) await holdDelete(input.ReceiptHandle)
      if (!request.socket.destroyed) queue.delete(input.ReceiptHandle)
    } else if (action === 'AmazonSQS.ChangeMessageVisibility') {
      // Redeliver at once instead of waiting. The third receive stands in for the redrive policy.
      if (message.receives < 3) message.visible = true
      else message.deadLettered = true
    } else assert.fail('Unexpected SQS action ' + action)
    response.end('{}')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = server.address().port

  const preload = join(directory, 'transport.cjs')
  await writeFile(preload, `
    const http = require('node:http')
    const https = require('node:https')
    https.request = (options, callback) => http.request({ ...options, protocol: 'http:', agent: undefined,
      host: '127.0.0.1', hostname: '127.0.0.1', port: ${port},
      headers: { ...options.headers, host: options.hostname ?? options.host } }, callback)
    const load = globalThis.fetch
    globalThis.fetch = (url, options) => {
      if (String(url) !== 'https://sns.${region}.amazonaws.com/SimpleNotificationService-abc123.pem') {
        throw Error('Unexpected certificate request')
      }
      return load('http://127.0.0.1:${port}/certificate', options)
    }
  `)
  const env = {
    NODE_ENV: 'test', MONGODB_URI: uri, MONGODB_DATABASE: database, MAIL_PROVIDER: 'ses', AWS_REGION: region,
    SES_CONFIGURATION_SET: 'fixture', SES_SNS_TOPIC_ARN: topic, SES_SQS_QUEUE_URL: queueUrl,
    MAIL_PAYLOAD_KEY: payloadKey.toString('base64'), MAIL_SUPPRESSION_KEY: suppressionKey.toString('base64'),
    AWS_ACCESS_KEY_ID: 'fixture-access', AWS_SECRET_ACCESS_KEY: 'fixture-secret-value',
  }
  let logs = ''
  function start(command = 'sqs', overrides = {}) {
    const child = spawn(process.execPath, ['--require', preload, 'dist/mail/main.js', command], {
      env: { ...env, ...overrides }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { logs += chunk })
    const exited = once(child, 'close')
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    })
    return { child, exited }
  }

  await t.test('invalid or mismatched queue configuration stops before polling', async () => {
    const results = await Promise.all([
      { SES_SQS_QUEUE_URL: '' }, { SES_SQS_QUEUE_URL: queueUrl + '.fifo' },
      { SES_SQS_QUEUE_URL: queueUrl.replace(region, 'eu-central-1') },
      { SES_SNS_TOPIC_ARN: topic.replace(region, 'eu-central-1') }, { AWS_REGION: 'us-west-2' }, { MAIL_PROVIDER: 'mock' },
    ].map(overrides => start('sqs', overrides).exited))
    for (const [code] of results) assert.equal(code, 1)
    assert.equal(requests.length, 0)
  })

  await t.test('suppresses every recipient, fails their queued mail and dead-letters a forged event', async () => {
    const queued = await outbox.enqueue({ accountId: 'fixture', kind: 'verification', to: 'one@example.test',
      expiresAt: new Date(Date.now() + 3_600_000), url: 'https://example.test/verify', tokenHash: randomUUID() })
    certificateFailures = 1
    const { child, exited } = start()
    const valid = publish(bounce('one@example.test', 'two@example.test'))
    const duplicate = publish(bounce('two@example.test'))
    const complaint = publish({ notificationType: 'Complaint',
      complaint: { complainedRecipients: [{ emailAddress: 'three@example.test' }] } })
    const forged = publish(bounce('safe@example.test'), { Message: JSON.stringify(bounce('victim@example.test')) })
    await until(() => queue.size === 1 && queue.get(forged.id)?.deadLettered, 'message dispositions')
    for (const { id } of [valid, duplicate, complaint]) assert.equal(queue.has(id), false)
    assert.equal(await suppressions(), 3)
    const mail = await repository.models.outbox.findById(queued).lean()
    assert.equal(mail.outcome, 'suppressed')
    assert.equal(mail.payload, undefined)
    child.kill('SIGTERM')
    assert.deepEqual(await exited, [0, null])
    queue.clear()
  })

  await t.test('a crash between the write and the acknowledgement is repaired by redelivery', async () => {
    const before = await suppressions()
    const held = new Promise(resolve => { holdDelete = async id => { resolve(id); await crashed.exited } })
    const { id } = publish(bounce('crash@example.test'))
    const crashed = start()
    assert.equal(await held, id)
    assert.equal(await suppressions(), before + 1)
    crashed.child.kill('SIGKILL')
    assert.deepEqual(await crashed.exited, [null, 'SIGKILL'])
    holdDelete = null
    assert.equal(queue.has(id), true)
    queue.get(id).visible = true // The visibility timeout expires.
    const restarted = start()
    await until(() => !queue.has(id), 'redelivered message')
    assert.equal(await suppressions(), before + 1)
    restarted.child.kill('SIGTERM')
    assert.deepEqual(await restarted.exited, [0, null])
  })

  await t.test('SIGTERM lets the in-flight message finish and stops intake', async () => {
    let release
    const released = new Promise(resolve => { release = resolve })
    const held = new Promise(resolve => { holdDelete = async () => { resolve(); await released } })
    const { id } = publish(bounce('stopping@example.test'))
    const { child, exited } = start()
    await held
    child.kill('SIGTERM')
    const later = publish(bounce('later@example.test'))
    await delay(100)
    release()
    assert.deepEqual(await exited, [0, null])
    holdDelete = null
    assert.equal(queue.has(id), false)
    assert.equal(queue.get(later.id).receives, 0)
    queue.clear()
  })

  await t.test('the one-shot stdin command still processes the same envelope', async () => {
    const before = await suppressions()
    const { body } = publish(bounce('manual@example.test'))
    queue.clear()
    const polls = requests.length
    const { child, exited } = start('sns')
    child.stdin.end(body)
    assert.deepEqual(await exited, [0, null])
    assert.equal(await suppressions(), before + 1)
    assert.equal(requests.length, polls)
  })

  for (const { host, input, authorization } of requests) {
    assert.equal(host, `sqs.${region}.amazonaws.com`)
    assert.equal(input.QueueUrl, queueUrl)
    assert.match(authorization, /Credential=fixture-access\/\d{8}\/us-east-1\/sqs\//)
  }
  assert.match(logs, /core\.mail_event_retry/)
  assert.match(logs, /core\.mail_event_rejected/)
  for (const secret of ['example.test', 'fixture-secret-value', 'fixture-access', '123456789012', 'SigningCertURL']) {
    assert.ok(!logs.includes(secret), 'diagnostics contain ' + secret)
  }
})
