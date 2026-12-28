const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { readFile, readdir } = require('node:fs/promises')
const { test } = require('node:test')
const { openAccountRepository } = require('../../dist/accounts/repository')
const { embeddedMail, loadEmbeddedMailConfig } = require('../../dist/mail/embedded')
const { createOutbox } = require('../../dist/mail/outbox')
const { fakeAws } = require('../fake-aws.cjs')
const { connect, database, entryPoint, until } = require('./fixture.cjs')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')

const region = 'eu-central-1'
const both = { MAIL_WORKER_EMBEDDED: 'true', MAIL_EVENTS_EMBEDDED: 'true' }

test('each role is off until Core gets it, and then needs its whole configuration', async t => {
  const { env: aws } = await fakeAws(t, region)
  const key = letter => Buffer.alloc(32, letter).toString('base64')
  const env = { AUTH_ENABLED: 'true', MAIL_PROVIDER: 'ses', ...aws, MAIL_PAYLOAD_KEY: key('a'), MAIL_SUPPRESSION_KEY: key('b'), AUTH_ABUSE_KEY: key('c') }
  const load = overrides => loadEmbeddedMailConfig({ ...env, ...overrides }, { mode: 'production' })
  assert.deepEqual(load({}), {})
  assert.deepEqual(load({ MAIL_WORKER_EMBEDDED: '', MAIL_EVENTS_EMBEDDED: 'false', SES_SQS_QUEUE_URL: '' }), {})
  assert.deepEqual(Object.keys(load({ MAIL_WORKER_EMBEDDED: 'true', SES_SQS_QUEUE_URL: '' })), ['worker'])
  assert.deepEqual(Object.keys(load({ MAIL_EVENTS_EMBEDDED: 'true', AUTH_ABUSE_KEY: '' })), ['sqs'])
  assert.deepEqual(Object.keys(load(both)), ['worker', 'sqs'])
  for (const [variable, value, refused = variable] of [
    ['MAIL_WORKER_EMBEDDED', 'yes'], ['MAIL_EVENTS_EMBEDDED', '1'], ['AUTH_ENABLED', 'false', 'MAIL_WORKER_EMBEDDED'],
    ['MAIL_PROVIDER', 'mock'], ['SES_CONFIGURATION_SET', ''], ['SES_SQS_QUEUE_URL', ''], ['SES_SNS_TOPIC_ARN', ''], ['MAIL_PAYLOAD_KEY', 'short'],
  ]) assert.throws(() => load({ ...both, [variable]: value }), { variable: refused })
})

test('a role that Core has cannot also run as a command with the same environment', async () => {
  for (const [command, variable] of [['worker', 'MAIL_WORKER_EMBEDDED'], ['sqs', 'MAIL_EVENTS_EMBEDDED']]) {
    const child = spawn(process.execPath, ['dist/mail/main.js', command], { env: { NODE_ENV: 'test', [variable]: 'true' }, stdio: ['ignore', 'ignore', 'pipe'] })
    let output = ''
    child.stderr.on('data', data => { output += data })
    assert.deepEqual(await once(child, 'close'), [1, null])
    assert.equal(JSON.parse(output).variable, variable)
  }
})

test('roles that are off do nothing, and closed ones never start', async () => {
  const untouched = new Proxy({}, { get: (_, name) => assert.fail('used ' + String(name)) })
  const none = embeddedMail({}, { repository: untouched, outbox: untouched, apiOrigin: '' })
  none.start()
  await none.close()
  const closed = embeddedMail({ worker: untouched, sqs: untouched }, { repository: untouched, outbox: untouched, apiOrigin: '' })
  await closed.close()
  closed.start()
  await closed.close()
})

test('a role that fails tries again on its own, ever later, and never twice at once', { timeout: 30_000 }, async t => {
  const { env: aws } = await fakeAws(t, region)
  const key = letter => Buffer.alloc(32, letter).toString('base64')
  const config = loadEmbeddedMailConfig({ AUTH_ENABLED: 'true', MAIL_PROVIDER: 'ses', ...aws, MAIL_WORKER_EMBEDDED: 'true',
    MAIL_PAYLOAD_KEY: key('a'), MAIL_SUPPRESSION_KEY: key('b'), AUTH_ABUSE_KEY: key('c') }, { mode: 'test' })
  const env = await database(t)
  const repository = await openAccountRepository(env)
  env.cleanups.push(() => repository.close())
  let answer, active = 0, overlaps = 0, calls = []
  const outbox = { deliverNext: async provider => {
    if (active++) overlaps++
    calls.push(performance.now())
    try { return await answer(provider) } finally { active-- }
  } }
  const open = limits => embeddedMail(config, { repository, outbox, apiOrigin: 'https://core.example.test' }, { minRetryMs: 100, maxRetryMs: 400, closeMs: 5000, ...limits },
    { send: async message => { if (message === 'refused') throw Error('synthetic'); return 'accepted' } })
  const state = async (mail, wanted) => until(() => mail.states().worker === wanted, 'worker is not ' + wanted)

  answer = () => Promise.reject(Error('synthetic'))
  const mail = open()
  assert.deepEqual(mail.states(), { worker: 'starting' })
  mail.start()
  mail.start()
  await until(() => calls.length === 5, 'no further tries')
  assert.equal(mail.states().worker, 'degraded')
  const waits = calls.slice(1).map((time, index) => time - calls[index])
  for (const [index, least] of [100, 200, 400, 400].entries()) assert(waits[index] >= least - 5, String(waits))
  answer = async () => false
  await state(mail, 'running')
  // The outbox keeps a mail that the provider did not take, and the worker goes on.
  let send = 'refused'
  answer = provider => send && provider.send(send, AbortSignal.timeout(1000)).then(() => true, () => { send = null; return true })
  await state(mail, 'degraded')
  send = 'mail'
  answer = provider => provider.send(send, AbortSignal.timeout(1000)).then(() => false)
  await state(mail, 'running')
  await mail.close()
  assert.deepEqual([mail.states().worker, overlaps], ['stopped', 0])
  const total = calls.length
  mail.start()
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(calls.length, total)

  // A step that hangs does not hold Core's shutdown.
  let release
  answer = () => new Promise(resolve => { release = resolve })
  const hanging = open({ closeMs: 200 })
  hanging.start()
  await until(() => release)
  const from = performance.now()
  await hanging.close()
  assert(performance.now() - from < 1000)
  assert.equal(hanging.states().worker, 'starting')
  release(false)
  await state(hanging, 'stopped')
})

test('one Core process serves the game, sends the mail and reads the bounces', { timeout: 90_000 }, async t => {
  const env = await database(t)
  const aws = await fakeAws(t, region)
  const repository = await openAccountRepository(env)
  env.cleanups.push(() => repository.close())
  const outbox = createOutbox(repository.models, Buffer.from(env.env.MAIL_PAYLOAD_KEY, 'base64'), Buffer.from(env.env.MAIL_SUPPRESSION_KEY, 'base64'))
  const enqueue = to => outbox.enqueue({ accountId: 'fixture', kind: 'account-deleted', to, expiresAt: new Date(Date.now() + 3_600_000) })
  const mail = async id => (await repository.models.outbox.findById(id).lean()).outcome
  Object.assign(env.env, aws.env, both, { NODE_OPTIONS: '--require ' + aws.preload })
  const { port, start } = await entryPoint(env)
  const account = await env.account('Operator')

  const first = await start()
  const id = await enqueue('player@example.test')
  await until(async () => await mail(id) === 'accepted', 'mail not sent')
  assert.deepEqual(aws.sent.map(({ Destination }) => Destination.ToAddresses), [['player@example.test']])
  aws.publish(aws.bounce('player@example.test'))
  await until(() => aws.queue.size === 0, 'bounce not read')
  const suppressed = await enqueue('player@example.test')
  await until(async () => await mail(suppressed) === 'suppressed', 'suppression not used')
  assert.equal(aws.sent.length, 1)

  const client = await until(async () => connect(`ws://127.0.0.1:${port}${gameplayPath}`, await account.login()).catch(() => null))
  await client.ask({ kind: 'provision' })
  // Neither SES nor SQS can take the game down.
  const health = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`)
    return [response.status, (await response.json()).mail]
  }
  assert.deepEqual(await health(), [200, { worker: 'running', sqs: 'running' }])
  Object.assign(aws.faults, { ses: 'TooManyRequestsException', sqs: 'ServiceUnavailable' })
  const delayed = await enqueue('patient@example.test')
  await until(async () => (await health())[1].worker === 'degraded' && (await health())[1].sqs === 'degraded', 'fault not reported')
  assert.equal((await health())[0], 200)
  assert.ok((await client.ask({ kind: 'enter' })).result.runId)
  Object.assign(aws.faults, { ses: null, sqs: null })
  await repository.models.outbox.updateOne({ _id: delayed }, { $set: { nextAttemptAt: new Date() } })
  await until(async () => (await health())[1].worker === 'running' && (await health())[1].sqs === 'running', 'recovery not reported')
  assert.equal(await mail(delayed), 'accepted')

  // Nothing of it runs in a second Node process. The clock source comes and goes.
  const children = async () => (await Promise.all((await readdir('/proc')).filter(name => /^\d+$/.test(name)).map(async pid => {
    const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '')
    return status.includes(`\nPPid:\t${first.child.pid}\n`) ? readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '') : ''
  }))).filter(line => line && !line.includes('tracking.cjs'))
  assert.deepEqual(await children(), [])

  // Stop it while a mail is on its way and the queue is being polled.
  aws.faults.waitMs = 20_000
  let accept
  const sending = new Promise(resolve => { aws.faults.holdSend = () => new Promise(done => { accept = done; resolve() }) })
  const last = await enqueue('last@example.test')
  await sending
  const stoppedAt = performance.now()
  first.child.kill('SIGTERM')
  setTimeout(() => accept(), 300)
  // Nest ends the process with the signal once everything is closed.
  assert.deepEqual(await first.exited, [null, 'SIGTERM'])
  assert(performance.now() - stoppedAt < 15_000)
  assert.equal(await mail(last), 'accepted')
  Object.assign(aws.faults, { waitMs: 50, holdSend: null })
  for (const role of ['worker', 'sqs']) {
    assert.match(first.output(), new RegExp(`"core.mail_role_degraded","role":"${role}"`))
    assert.match(first.output(), new RegExp(`"core.mail_role_recovered","role":"${role}"`))
    assert.match(first.output(), new RegExp(`"core.mail_role_started","role":"${role}"`))
    assert.match(first.output(), new RegExp(`"core.mail_role_stopped","role":"${role}"`))
  }
  for (const secret of aws.secrets) assert(!first.output().includes(secret), 'the log contains ' + secret)

  // Without its roles Core only queues the mail, and the commands can take over.
  const queued = await enqueue('later@example.test')
  aws.publish(aws.bounce('other@example.test'))
  const asked = aws.requests.length, sent = aws.sent.length
  Object.assign(env.env, { MAIL_WORKER_EMBEDDED: 'false', MAIL_EVENTS_EMBEDDED: '' })
  const second = await start()
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.deepEqual([await mail(queued) ?? null, aws.sent.length, aws.requests.length, aws.queue.size], [null, sent, asked, 1])
  assert.doesNotMatch(second.output(), /mail_role/)
})
