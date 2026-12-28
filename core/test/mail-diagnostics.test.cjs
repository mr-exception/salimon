const { spawn } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')
const { localAuthMongoUri } = require('./local-auth-mongo.cjs')

const sentinels = /sentinel|123456789012/
const key = () => randomBytes(32).toString('base64')
const env = {
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://127.0.0.1:1/?replicaSet=rs0&directConnection=true', MONGODB_DATABASE: 'sentinel_database',
  MAIL_PROVIDER: 'ses', AWS_REGION: 'us-east-1', SES_CONFIGURATION_SET: 'sentinel-set',
  SES_SNS_TOPIC_ARN: 'arn:aws:sns:us-east-1:123456789012:sentinel', SES_SQS_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123456789012/sentinel',
  MAIL_PAYLOAD_KEY: key(), MAIL_SUPPRESSION_KEY: key(), AUTH_ABUSE_KEY: key(),
  AWS_ACCESS_KEY_ID: 'sentinel-access', AWS_SECRET_ACCESS_KEY: 'sentinel-secret', AWS_EC2_METADATA_DISABLED: 'true',
}

/** Run a compiled mail command until it ends or logs `last`, and return its records. */
async function run(command, overrides = {}, { last, preload } = {}) {
  const child = spawn(process.execPath, [...(preload ? ['--require', preload] : []), 'dist/mail/main.js', command], { env: { ...env, ...overrides } })
  child.stdin.end()
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => {
    output += chunk
    // A second signal would end the process at once.
    if (last && !child.killed && output.includes(`"event":"${last}"`)) child.kill('SIGTERM')
  })
  const [code] = await once(child, 'close')
  assert.doesNotMatch(output, sentinels)
  for (const secret of [env.MAIL_PAYLOAD_KEY, env.MAIL_SUPPRESSION_KEY, env.AUTH_ABUSE_KEY]) assert(!output.includes(secret))
  return { code, records: output.trim().split('\n').map(line => JSON.parse(line)) }
}

test('a mail command names the variable that it refuses, and never its value', { timeout: 60_000 }, async () => {
  const cases = [
    ['worker', { MAIL_PROVIDER: 'sentinel' }, 'MAIL_PROVIDER'],
    ['sqs', { MAIL_PROVIDER: 'mock' }, 'MAIL_PROVIDER'],
    ['worker', { MAIL_PAYLOAD_KEY: 'sentinel' }, 'MAIL_PAYLOAD_KEY'],
    ['worker', { MAIL_SUPPRESSION_KEY: '' }, 'MAIL_SUPPRESSION_KEY'],
    ['worker', { MAIL_SUPPRESSION_KEY: env.MAIL_PAYLOAD_KEY }, 'MAIL_SUPPRESSION_KEY'],
    ['worker', { AUTH_ABUSE_KEY: env.MAIL_PAYLOAD_KEY }, 'AUTH_ABUSE_KEY'],
    ['worker', { AWS_REGION: 'sentinel-region' }, 'AWS_REGION'],
    ['sns', { SES_SNS_TOPIC_ARN: 'sentinel' }, 'SES_SNS_TOPIC_ARN'],
    ['worker', { SES_CONFIGURATION_SET: 'sentinel set' }, 'SES_CONFIGURATION_SET'],
    ['sqs', { SES_SQS_QUEUE_URL: 'https://sentinel.test' }, 'SES_SQS_QUEUE_URL'],
    ['worker', { MAIL_PROVIDER: 'mailpit', MAILPIT_PORT: 'sentinel' }, 'MAILPIT_PORT'],
    ['worker', { MONGODB_URI: 'sentinel' }, 'MONGODB_URI'],
  ]
  const results = await Promise.all(cases.map(([command, overrides]) => run(command, overrides)))
  for (const [index, { code, records }] of results.entries()) {
    const [command, , variable] = cases[index], [record] = records
    assert.equal(code, 1)
    assert.equal(records.length, 1)
    assert.deepEqual([record.level, record.event, record.component, record.command, record.phase, record.category, record.variable],
      ['error', 'core.mail_command_failed', 'mail', command, 'configuration', 'configuration_invalid', variable])
  }
})

test('a mail command tells an unknown command and an unreachable database apart', { timeout: 30_000 }, async () => {
  const closed = createServer().listen(0, '127.0.0.1')
  await once(closed, 'listening')
  const { port } = closed.address()
  closed.close()
  const [unknown, refused] = await Promise.all([run('sentinel'),
    run('worker', { MONGODB_URI: `mongodb://sentinel:sentinel@127.0.0.1:${port}/?replicaSet=rs0&directConnection=true` })])
  assert.deepEqual([unknown.code, unknown.records[0].command, unknown.records[0].phase], [1, 'unknown', 'command'])
  assert.equal(refused.code, 1)
  const [starting, failed] = refused.records
  assert.deepEqual([starting.event, starting.command, starting.provider], ['core.mail_command_starting', 'worker', 'ses'])
  assert.deepEqual([failed.phase, failed.category], ['database_connection', 'connection_refused'])
})

test('a database without the migration, and what SES answers, are told apart', { timeout: 60_000 }, async t => {
  const mongodbUri = localAuthMongoUri(), mongodbDatabase = 'core_mail_diagnostics_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  const directory = await mkdtemp(join(tmpdir(), 'core-mail-diagnostics-'))
  t.after(async () => {
    await rm(directory, { recursive: true, force: true })
    try { await client.db(mongodbDatabase).dropDatabase() } finally { await client.close() }
  })
  const database = { MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase }
  const outdated = await run('worker', database)
  assert.deepEqual([outdated.code, outdated.records.at(-1).phase, outdated.records.at(-1).category], [1, 'database_schema', 'database_schema_outdated'])

  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase })
  t.after(() => repository.close())
  await repository.applyIndexes()
  const outbox = createOutbox(repository.models, Buffer.from(env.MAIL_PAYLOAD_KEY, 'base64'), Buffer.from(env.MAIL_SUPPRESSION_KEY, 'base64'))
  const answers = [
    ['aws_access_denied', `answer(403, 'AccessDeniedException')`, {}],
    ['aws_throttled', `answer(429, 'TooManyRequestsException')`, {}],
    ['aws_service_unavailable', `answer(500, 'InternalFailure')`, {}],
    ['mail_rejected', `answer(400, 'MessageRejected')`, {}],
    ['dns_lookup_failed', `fail('ENOTFOUND')`, {}],
    ['aws_credentials_missing', `fail('ENOTFOUND')`, { AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', HOME: directory }],
  ]
  for (const [category, reply, overrides] of answers) {
    await outbox.enqueue({ accountId: 'fixture', kind: 'account-deleted', to: 'sentinel@example.test', expiresAt: new Date(Date.now() + 3_600_000) })
    const preload = join(directory, category + '.cjs')
    await writeFile(preload, `
      const { EventEmitter } = require('node:events'), { Readable, Writable } = require('node:stream'), https = require('node:https')
      https.request = (options, callback) => {
        const request = Object.assign(new Writable({ write(chunk, encoding, done) { done() } }), { setTimeout() {}, setNoDelay() {}, setSocketKeepAlive() {}, abort() {} })
        const fail = code => request.destroy(Object.assign(Error('sentinel'), { code }))
        const answer = (statusCode, name) => callback(Object.assign(Readable.from([JSON.stringify({ message: 'sentinel 123456789012' })]),
          { statusCode, headers: { 'content-type': 'application/json', 'x-amzn-errortype': name } }))
        request.on('finish', () => ${reply})
        return request
      }`)
    const { code, records } = await run('worker', { ...database, ...overrides }, { last: 'core.mail_delivery_failed', preload })
    const failed = records.find(({ event }) => event === 'core.mail_delivery_failed')
    assert.equal(failed?.category, category, JSON.stringify(failed))
    assert.equal(code, 0)
    await repository.models.outbox.deleteMany({})
  }
})
