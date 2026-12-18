const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { compileLootRetention } = require('../../dist/loot/valuation.js')
const { openLootRetention } = require('../../dist/loot/retention.js')
const { command, frame } = require('../characters/fixture.cjs')
const { makeLoot, recovery } = require('./fixture.cjs')

function config() {
  const ordinary = { base: 1, rarity: 'basic', upgradeRank: 0, specialWeight: 1 }
  return {
    version: 'test-v1',
    items: { mineral: ordinary, 'suit:basic': { base: 5, rarity: 'unusual', upgradeRank: 1, specialWeight: 3 },
      'module:temperature:t1': ordinary },
    rarityWeights: { basic: 1, unusual: 10 },
    upgradeWeight: 100,
    conditionFloorPermille: 500,
    grades: [{ id: 'common', minimumScore: '0', lifetimeTicks: 60, allowExpiry: true },
      { id: 'exceptional', minimumScore: '100', lifetimeTicks: null, allowExpiry: false }],
    pressure: { records: 1, grams: 1000 },
  }
}

function cleanupContext(operationId, tick = '62', fence = 1) {
  const { intent, ...context } = command(operationId, 'account-owner')
  return { ...context, tick: { tick, fence } }
}

test('trusted catalog, condition and upgrade inputs determine explainable exact grade boundaries', () => {
  const profile = config()
  const policy = compileLootRetention(profile)
  const suit = { definitionId: 'suit:basic', instanceId: 'gear:0:suit', count: 1, conditionPermille: 1000 }
  const score = policy.evaluate([suit], '500')
  assert.equal(score.score, '165')
  assert.equal(score.grade, 'exceptional')
  assert.equal(score.expiresAtTick, null)
  assert.equal(score.canExpire, false)
  assert.deepEqual(score.inputs[0], { ...suit, ...profile.items['suit:basic'], rarityWeight: 10, contribution: '165' })
  const damaged = policy.evaluate([{ ...suit, conditionPermille: 0 }], '500')
  assert.equal(damaged.score, '82')
  assert.equal(damaged.grade, 'common')
  assert.equal(damaged.expiresAtTick, '560')
  const stock = count => policy.evaluate([{ definitionId: 'mineral', count }], '500')
  assert.equal(stock(99).grade, 'common')
  assert.equal(stock(100).grade, 'exceptional')
  assert.equal(stock(101).grade, 'exceptional')
  assert.deepEqual(policy.evaluate([{ definitionId: 'biomass', count: 1 }], '0').unknownDefinitions, ['biomass'])
  assert.equal(policy.evaluate([{ definitionId: 'biomass', count: 1 }], '0').canExpire, false)
  profile.items['suit:basic'].base = 1
  assert.equal(policy.evaluate([suit], '500').score, '165')
  profile.version = 'test-v2'
  assert.equal(compileLootRetention(profile).evaluate([suit], '500').grade, 'common')
  assert.notEqual(compileLootRetention(profile).digest, policy.digest)
  assert.equal(compileLootRetention(config()).digest, policy.digest)
})

test('malformed, unordered and deletion-enabling protected policies fail closed', () => {
  const mutations = [
    value => { value.rarityWeights.basic = Infinity },
    value => { value.items.mineral.base = -1 },
    value => { value.items.mineral.rarity = 'unknown' },
    value => { value.items.unknown = value.items.mineral },
    value => { value.grades[1].minimumScore = '0' },
    value => { value.grades[1].lifetimeTicks = 22 },
    value => { value.grades[1].allowExpiry = true },
    value => { value.pressure.grams = NaN },
  ]
  for (const mutate of mutations) {
    const value = config()
    mutate(value)
    assert.throws(() => compileLootRetention(value), /Invalid retention|Invalid rarity|Invalid loot valuation/)
  }
})

test('removing the last rare item recomputes value on commit without restarting original age', async t => {
  const { db, lootId, recipient, authority, uri, name } = await makeLoot(t)
  const policy = compileLootRetention(config())
  const maintenance = openLootRetention(db, policy, authority(db))
  const player = await recipient('b', frame('planet-fixed', 'landing'))
  const service = recovery(db, policy)
  const view = await service.inspect(player.ctx('inspect'), player.query)
  const suit = view.equipment.find(item => item.location.kind === 'equipped')
  assert.equal(view.valuation.grade, 'exceptional')
  const pressure = await maintenance.measure('outpost')
  assert.equal(pressure.overMassBudget, true)
  assert.equal(pressure.protectedRecords, 1)
  await assert.rejects(maintenance.expire(cleanupContext('protected'), { lootId, revision: 0, policyDigest: policy.digest }), /protected/)
  await service.take(player.ctx('recover-suit'), { ...player.request, item: { instanceId: suit.id } })
  const row = await db.collection('character_loot_outcomes').findOne({ _id: lootId })
  assert.equal(row.recovery.valuation.grade, 'common')
  assert.equal(row.recovery.valuation.expiresAtTick, '62')
  const different = config()
  different.pressure.grams = 10
  await assert.rejects(recovery(db, compileLootRetention(different)).inspect(player.ctx('same-version'), player.query),
    /without a new version/)
  const request = { lootId, revision: 1, policyDigest: policy.digest }
  await assert.rejects(maintenance.expire(cleanupContext('early', '61'), request), /not yet/)
  await assert.rejects(maintenance.expire(cleanupContext('stale-owner', '62', 2), request), /not authorized/)
  const expiry = await maintenance.expire(cleanupContext('expire'), request)
  assert.equal(expiry.expiredGrams, 2000)
  const expired = await db.collection('character_loot_outcomes').findOne({ _id: lootId })
  assert.deepEqual(expired.recovery.expiry.contents, { items: { mineral: 2 }, equipment: [], grams: 2000 })
  assert.equal(expired.recovery.status, 'expired')
  assert.equal((await maintenance.measure('outpost')).records, 0)
  const replacement = new MongoClient(uri)
  t.after(() => replacement.close())
  const reconnected = replacement.db(name)
  assert.deepEqual(await openLootRetention(reconnected, policy, authority(reconnected)).expire(cleanupContext('expire'), request), expiry)
  await assert.rejects(service.inspect(player.ctx('removed'), player.query), /unavailable/)
})

test('scheduled expiry and withdrawal race on the same revision and preserve exact custody', async t => {
  const { db, lootId, recipient, authority } = await makeLoot(t)
  const settings = config()
  settings.items['suit:basic'] = settings.items.mineral
  const policy = compileLootRetention(settings)
  const cleanup = openLootRetention(db, policy, authority(db))
  const player = await recipient('b', frame('planet-fixed', 'landing'))
  const service = recovery(db, policy)
  const expiry = { lootId, revision: 0, policyDigest: policy.digest }
  const results = await Promise.allSettled([
    cleanup.expire(cleanupContext('race-expiry'), expiry),
    service.take(player.ctx('race-take'), { ...player.request, item: { definitionId: 'mineral', count: 1 } }),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const row = await db.collection('character_loot_outcomes').findOne({ _id: lootId })
  const run = await db.collection('characters').findOne({ _id: player.query.runId })
  assert.equal(row.recovery.remaining.grams + (row.recovery.expiry?.contents.grams ?? 0) +
    1000 * (run.carried.inventory.items.mineral ?? 0), 5500)
  assert.equal(row.recovery.revision, 1)
  await assert.rejects(cleanup.expire(cleanupContext('stale-checkpoint'), expiry), /unavailable|revision changed/)
})
