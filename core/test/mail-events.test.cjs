const { spawn } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const test = require('node:test')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')
const { fakeAws } = require('./fake-aws.cjs')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')

const region = 'us-east-1'

async function until(check, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('Timed out waiting for ' + label)
}

// Runs the compiled command with the real AWS SDK. The preload sends its HTTPS requests to a loopback SQS stub.
test('compiled SQS consumer persists suppression and survives failure, crash and restart', { timeout: 60_000 }, async t => {
  const { env: aws, preload, queue, requests, faults, publish, bounce, secrets } = await fakeAws(t, region)
  const { SES_SNS_TOPIC_ARN: topic, SES_SQS_QUEUE_URL: queueUrl } = aws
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

  const env = {
    NODE_ENV: 'test', MONGODB_URI: uri, MONGODB_DATABASE: database, MAIL_PROVIDER: 'ses', ...aws,
    MAIL_PAYLOAD_KEY: payloadKey.toString('base64'), MAIL_SUPPRESSION_KEY: suppressionKey.toString('base64'),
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
    faults.certificates = 1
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
    const held = new Promise(resolve => { faults.holdDelete = async id => { resolve(id); await crashed.exited } })
    const { id } = publish(bounce('crash@example.test'))
    const crashed = start()
    assert.equal(await held, id)
    assert.equal(await suppressions(), before + 1)
    crashed.child.kill('SIGKILL')
    assert.deepEqual(await crashed.exited, [null, 'SIGKILL'])
    faults.holdDelete = null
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
    const held = new Promise(resolve => { faults.holdDelete = async () => { resolve(); await released } })
    const { id } = publish(bounce('stopping@example.test'))
    const { child, exited } = start()
    await held
    child.kill('SIGTERM')
    const later = publish(bounce('later@example.test'))
    await delay(100)
    release()
    assert.deepEqual(await exited, [0, null])
    faults.holdDelete = null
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
  for (const secret of secrets) {
    assert.ok(!logs.includes(secret), 'diagnostics contain ' + secret)
  }
})
