const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { calm } = require('../../dist/admin/system')
const { adminCore } = require('./fixture.cjs')

const region = { tick: '123456789012345678901', fence: 1, ready: true, accepting: true, lagTicks: '0', queuedCommands: 0, pendingEffects: 0, reason: null, checkpointAgeMs: 2000.4, checkpointWriteMs: 31.6, checkpointFailedAttempts: 0 }

test('health tells healthy, degraded, unavailable, unknown and off apart', { timeout: 40_000 }, async t => {
  let state = { database: async () => true, ready: true, regions: { 'region:a': region }, mail: { worker: 'running', sqs: 'degraded' } }
  const core = await adminCore(t, { health: { database: () => state.database(), mail: () => state.mail,
    simulation: { ready: () => state.ready, metrics: () => { if (!state.regions) throw Error('secret-host'); return state.regions } } } })
  const { page } = await core.member('ada', 'viewer'), read = async change => {
    state = { ...state, ...change }
    const { status, body } = await page.get('system/health')
    assert.equal(status, 200)
    return body
  }
  const well = await read()
  assert.deepEqual([well.database.status, well.simulation.status, well.mail], ['healthy', 'healthy', { worker: { status: 'healthy', state: 'running' }, sqs: { status: 'degraded', state: 'degraded' } }])
  assert.deepEqual(well.simulation.regions, [{ id: 'region:a', status: 'healthy', reason: null, tick: region.tick, lagTicks: 0, queuedCommands: 0, checkpointAgeMs: 2000, checkpointWriteMs: 32, checkpointFailures: 0 }])
  assert.ok(Date.now() - Date.parse(well.observedAt) < 5000 && well.uptimeSeconds >= 0)
  assert.equal((await read({ regions: { a: { ...region, checkpointAgeMs: calm.checkpointAgeMs + 1 } } })).simulation.status, 'degraded')
  // A value that the game does not have is empty, not zero.
  const { checkpointAgeMs, checkpointFailedAttempts, ...bare } = region
  assert.deepEqual((await read({ regions: { a: bare } })).simulation.regions[0].checkpointFailures, null)
  const stopped = await read({ ready: false, regions: { a: { ...region, ready: false, reason: 'ownership' } } })
  assert.deepEqual([stopped.simulation.status, stopped.simulation.regions[0].reason], ['unavailable', 'ownership'])
  const blind = await read({ regions: undefined, database: async () => { throw Error('secret-host') }, mail: { worker: 'stopped' } })
  assert.deepEqual([blind.simulation, blind.database.status, blind.mail], [{ status: 'unknown', regions: [] }, 'unknown', { worker: { status: 'unavailable', state: 'stopped' }, sqs: { status: 'unknown', state: null } }])
  assert.equal((await read({ database: async () => false })).database.status, 'unavailable')
  assert.doesNotMatch(JSON.stringify(blind), /secret/)
  assert.equal((await core.browser().request('GET', '/admin/system/health')).status, 401)
})

test('a Core without the game says so, and asks its real database', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { page } = await core.member('ada', 'viewer'), { body } = await page.get('system/health')
  assert.deepEqual([body.database.status, body.simulation, body.mail.worker], ['healthy', { status: 'off', regions: [] }, { status: 'unknown', state: null }])
})

test('the mail queue shows its state and nothing about the people', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core, { page } = await core.member('ada', 'viewer')
  const empty = (await page.get('mail/summary')).body
  assert.deepEqual([empty.counts, empty.oldestPendingAt], [{ pending: 0, sent: 0, failed: 0 }, null])
  const start = Date.parse('2026-12-01T00:00:00Z'), mail = (number, values) => ({ _id: randomUUID(), accountId: 'secret-account', kind: 'verification', status: 'sent', attempts: 1, outcome: 'accepted', providerMessageId: 'secret-id',
    createdAt: new Date(start + number * 1000), nextAttemptAt: new Date(start + number * 1000), ...values })
  await db.collection('mail_outbox').insertMany([
    mail(1, { status: 'pending', attempts: 2, outcome: 'retry', payload: 'secret-payload', recipientKey: 'secret-digest', payloadExpiresAt: new Date(Date.now() + 3_600_000), leaseId: 'secret-lease' }),
    mail(2, { status: 'failed', outcome: 'suppressed' }), mail(3, { status: 'failed', outcome: 'secret words of somebody else' }), ...Array.from({ length: 2000 }, (_, number) => mail(10 + number)),
  ])
  const { body: summary } = await page.get('mail/summary')
  assert.deepEqual([summary.counts, summary.more, summary.oldestPendingAt], [{ pending: 1, sent: 2000, failed: 2 }, [], '2026-12-01T00:00:01.000Z'])
  const failed = (await page.get('mail?status=failed')).body.items
  assert.deepEqual(failed.map(({ outcome, nextAttemptAt }) => [outcome, nextAttemptAt]), [['other', null], ['suppressed', null]])
  const [waiting] = (await page.get('mail?status=pending')).body.items
  assert.deepEqual(Object.keys(waiting).sort(), ['attempts', 'createdAt', 'id', 'kind', 'nextAttemptAt', 'outcome', 'status'])
  assert.deepEqual([waiting.attempts, waiting.outcome, waiting.nextAttemptAt], [2, 'retry', '2026-12-01T00:00:01.000Z'])

  await db.command({ profile: 2 })
  const since = new Date(), first = (await page.get('mail?status=sent')).body
  const second = (await page.get('mail?status=sent&cursor=' + first.nextCursor)).body, all = (await page.get('mail')).body
  await db.command({ profile: 0 })
  assert.deepEqual([first.items.length, second.items.length, all.items.length], [25, 25, 25])
  assert.ok(first.items.at(-1).createdAt > second.items[0].createdAt)
  const plans = await db.collection('system.profile').find({ ts: { $gte: since }, ns: /mail_outbox$/ }).toArray()
  assert.ok(plans.length === 3 && plans.every(({ docsExamined, hasSortStage, planSummary }) => docsExamined <= 52 && !hasSortStage && !/COLLSCAN/.test(planSummary)))

  for (const query of ['status=lost', 'kind=verification', 'recipient=a@b.c', 'sort=attempts']) assert.equal((await page.get('mail?' + query)).status, 400, query)
  assert.doesNotMatch(JSON.stringify([summary, failed, waiting, first, all]), /secret/)
  for (const path of ['mail', 'mail/summary']) assert.equal((await core.browser().request('GET', '/admin/' + path)).status, 401)
})

test('somebody who asks too often has to wait', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { page } = await core.member('ada', 'viewer')
  const answers = []
  for (let round = 0; round < 25; round++) answers.push(...await Promise.all(Array.from({ length: 10 }, () => page.get('system/health'))))
  const refused = answers.filter(({ status }) => status === 429)
  assert.ok(refused.length && Number(refused[0].headers.get('retry-after')) > 0)
})
