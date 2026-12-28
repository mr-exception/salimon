const assert = require('node:assert/strict')
const { test } = require('node:test')
const { begin } = require('../online/readiness-fixture.cjs')
const { until } = require('../online/fixture.cjs')
const { containers, roles } = require('./containers.cjs')

// Needs Docker and the image: docker build --tag salimon-core:qualify core
test('the Core image serves the game and all its mail as one application', { timeout: 300_000 }, async t => {
  const { world, aws, repository, start, health, ready, enqueue, outcome } = await containers(t)
  const { accounts, outbox, suppression, recoveryRequests, tokens } = repository.models
  const settle = (check, label) => until(check, label, 3000)

  await t.test('a role without its settings stops the container and names the variable', async () => {
    const refused = await start({ ...roles, SES_SQS_QUEUE_URL: '' })
    assert.equal(await refused.ended(), 1)
    assert.match(await refused.logs(), /"core.invalid_configuration".*"variable":"SES_SQS_QUEUE_URL"/)
  })

  const player = await world.register('Player')
  await world.register('Overdue')
  await accounts.updateOne({ usernameKey: 'overdue' }, { $set: { status: 'deleted', deletionDeadline: new Date(Date.now() - 1000) } })
  const { id: unverified } = await world.account('Unverified')
  await accounts.updateOne({ _id: unverified }, { $set: { nextVerificationReminderAt: new Date(Date.now() - 1000) } })

  const core = await start(roles)
  await ready()
  const session = await world.signIn('Player')
  let client = await world.join(session)
  const { runId } = await begin(client)
  const all = [core]

  await t.test('it is one Core process with its host and clock, and both roles run', async () => {
    const commands = (await core.exec('ps', '-o', 'args')).split('\n').filter(line => /^\S*(node|chronyd) /.test(line))
    assert.deepEqual(commands.filter(line => /^\S*node /.test(line)).map(line => line.replace(/^\S*node /, '').trim()).sort(), ['/app/dist/main.js', 'dist/hosting.js'], String(commands))
    await settle(async () => (await health()).mail?.sqs === 'running', 'the roles do not run')
    assert.equal((await health()).mail.worker, 'running')
  })

  await t.test('it looks after reminders, deleted accounts and password resets', async () => {
    await settle(async () => await outbox.exists({ accountId: unverified, status: 'sent' }), 'no reminder')
    assert.equal(await accounts.exists({ usernameKey: 'overdue' }), null)
    assert.equal((await world.request('POST', 'auth/forgot-password', { body: { email: 'Player@example.test' } })).status, 202)
    await settle(async () => await outbox.exists({ accountId: player, kind: 'reset', status: 'sent' }), 'no reset mail')
    assert.equal(await tokens.countDocuments({ accountId: player, purpose: 'reset' }), 1)
    assert.equal(await recoveryRequests.countDocuments(), 0)
    assert.equal(aws.sent.length, 2)
  })

  await t.test('a signed bounce blocks its address, and a forged one does not', async () => {
    aws.faults.certificates = 1
    const bounced = aws.publish(aws.bounce('gone@example.test'))
    const forged = aws.publish(aws.bounce('safe@example.test'), { Message: JSON.stringify(aws.bounce('victim@example.test')) })
    await settle(() => !aws.queue.has(bounced.id) && aws.queue.get(forged.id).deadLettered, 'the messages were not handled')
    aws.queue.clear()
    assert.equal(await suppression.countDocuments(), 1)
    const [gone, victim] = [await enqueue('gone@example.test'), await enqueue('victim@example.test')]
    await settle(async () => await outcome(gone) === 'suppressed' && await outcome(victim) === 'accepted', 'the wrong address is blocked')
  })

  await t.test('faults of SES and SQS leave the game running, and mail returns', async () => {
    Object.assign(aws.faults, { ses: 'TooManyRequestsException', sqs: 'ServiceUnavailable' })
    const waiting = await enqueue('patient@example.test')
    await settle(async () => { const { mail } = await health(); return mail.worker === 'degraded' && mail.sqs === 'degraded' }, 'the faults are not visible')
    assert.equal((await health()).status, 'ready')
    assert.equal((await client.ask({ kind: 'move', x: 0, y: 0 })).status, 'accepted')
    Object.assign(aws.faults, { ses: null, sqs: null })
    await outbox.updateOne({ _id: waiting }, { $set: { nextAttemptAt: new Date() } })
    await settle(async () => { const { mail } = await health(); return mail.worker === 'running' && mail.sqs === 'running' }, 'the roles did not recover')
    assert.equal(await outcome(waiting), 'accepted')
    assert.equal((await core.state()).Running, true)
  })

  await t.test('an orderly stop keeps the mail, and the next start goes on', async () => {
    aws.faults.waitMs = 20_000
    let accept
    const sending = new Promise(resolve => { aws.faults.holdSend = () => new Promise(done => { accept = done; resolve() }) })
    const last = await enqueue('last@example.test')
    await sending
    const from = performance.now()
    const stopping = core.stop()
    setTimeout(() => accept(), 500)
    await stopping
    const stoppedMs = Math.round(performance.now() - from)
    t.diagnostic(`stopped in ${stoppedMs} ms`)
    assert(stoppedMs < 60_000)
    assert.equal((await core.state()).OOMKilled, false)
    assert.notEqual((await core.state()).ExitCode, 137)
    assert.equal(await outcome(last), 'accepted')
    Object.assign(aws.faults, { waitMs: 50, holdSend: null })

    const offline = await enqueue('offline@example.test')
    const event = aws.publish(aws.bounce('missed@example.test'))
    await core.again()
    await ready()
    await settle(async () => await outcome(offline) === 'accepted' && !aws.queue.has(event.id), 'the waiting mail was not handled')
    client = await world.join(session)
    const { result } = await client.ask({ kind: 'enter' })
    assert.deepEqual([result.kind, result.runId], ['reconnected', runId])
  })

  await t.test('after a kill during a delivery the mail is sent by the next start', async () => {
    const sending = new Promise(resolve => { aws.faults.holdSend = () => new Promise(() => resolve()) })
    const interrupted = await enqueue('interrupted@example.test')
    await sending
    await core.kill()
    aws.faults.holdSend = null
    await world.endAbandonedTransactions()
    // Only the lease of the dead process keeps the mail and the world. Let both run out at once.
    await outbox.updateOne({ _id: interrupted }, { $set: { leaseUntil: new Date(0) } })
    await world.db.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(0) } })
    await core.again()
    await ready()
    await settle(async () => await outcome(interrupted) === 'accepted', 'the interrupted mail is lost')
    await core.stop()
  })

  await t.test('the way back: Core without roles beside the two commands', async () => {
    const refused = await start(roles, ['node', 'dist/mail/main.js', 'worker'])
    assert.equal(await refused.ended(), 1)
    assert.match(await refused.logs(), /"variable":"MAIL_WORKER_EMBEDDED"/)
    const split = await start()
    await ready()
    assert.equal((await health()).mail, undefined)
    const id = await enqueue('split@example.test')
    const event = aws.publish(aws.bounce('split-bounce@example.test'))
    await new Promise(resolve => setTimeout(resolve, 1500))
    assert.deepEqual([await outcome(id) ?? null, aws.queue.has(event.id)], [null, true])
    const worker = await start({}, ['node', 'dist/mail/main.js', 'worker']), events = await start({}, ['node', 'dist/mail/main.js', 'sqs'])
    all.push(split, worker, events)
    await settle(async () => await outcome(id) === 'accepted' && !aws.queue.has(event.id), 'the commands do not work')
    for (const each of [worker, events]) {
      await each.stop()
      assert.equal((await each.state()).ExitCode, 0)
    }
  })

  const logs = (await Promise.all(all.map(each => each.logs()))).join('')
  for (const secret of [...aws.secrets, session.token, world.env.MAIL_PAYLOAD_KEY]) assert(!logs.includes(secret), 'the logs contain ' + secret.slice(0, 20))
})
