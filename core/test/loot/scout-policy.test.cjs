const assert = require('node:assert/strict')
const { test } = require('node:test')
const { GEAR_DEFINITIONS } = require('../../dist/crafting/equipment')
const { GATHERING_TOOL_ID, RATION_ID } = require('../../dist/crafting/scoutFabricator')
const { WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog')
const { LIVE_LOOT_POLICY, liveLootRetention, SCOUT_STRUCTURE } = require('../../dist/loot/scout-policy')

const { compileLootRetention } = require('../../dist/loot/valuation')
const { openLifetimes } = require('../../dist/online/lifetimes')

const policy = liveLootRetention(), days = days => String(days * 86_400 * 60)
const item = (definitionId, count = 1, conditionPermille = 1000) => ({ definitionId, count, conditionPermille })
const wreck = { definitionId: SCOUT_STRUCTURE, count: 1, conditionPermille: 0 }
const grade = (...subjects) => {
  const { score, grade, expiresAtTick } = policy.evaluate(subjects, '0')
  return [Number(score), grade, expiresAtTick]
}

test('the approved examples get the approved grades and lifetimes', () => {
  assert.deepEqual(grade(item('mineral', 5)), [50, 'common', days(1)])
  assert.deepEqual(grade(item('suit:basic'), item('module:temperature:t1')), [120, 'uncommon', days(7)])
  assert.deepEqual(grade(wreck), [100, 'uncommon', days(7)])
  assert.deepEqual(grade(wreck, item('utility-locker:v1', 1, 0)), [115, 'uncommon', days(7)])
  assert.deepEqual(grade(wreck, item('mineral', 30), item('biomass', 10)), [500, 'rare', days(30)])
  assert.deepEqual(grade(item('module:radiation:t3', 3)), [3000, 'epic', days(90)])
  assert.equal(grade(item('suit:basic', 1, 0), item('module:temperature:t1', 1, 0))[1], 'common')
})

test('every item that the live game can drop has a value, and anything else never expires', () => {
  for (const id of [...Object.keys(GEAR_DEFINITIONS), 'mineral', 'biomass', RATION_ID, GATHERING_TOOL_ID]) assert.ok(grade(item(id))[1], id)
  assert.deepEqual(Object.keys(WHOLE_ITEM_CATALOG).filter(id => !Object.hasOwn(LIVE_LOOT_POLICY.items, id)), [])
  assert.equal(policy.evaluate([item('unknown:thing'), item('mineral')], '0').canExpire, false)
})

test('more contents never shorten a lifetime', () => {
  let before = 0
  for (let count = 0; count <= 6000; count += 50) {
    const lifetime = Number(grade(wreck, ...count ? [item('mineral', count)] : [])[2])
    assert.ok(lifetime >= before)
    before = lifetime
  }
})

test('players see the grade and end that decide about removal, for a wreck together with all it holds', () => {
  const lifetimes = openLifetimes(policy, { watched: () => false }), createdAt = '6000'
  const loot = (id, items, frame, expiresAt = null) => ({ [id]: { lootId: id, revision: 0, contents: { items, equipment: [], grams: 0 }, frame, expiresAt } })
  const inside = { kind: 'wreck-local', supportId: 'w' }, outside = { kind: 'planet-fixed', supportId: 'p' }
  const state = (items, avatars = {}) => ({ avatars, wrecks: { w: { wreckId: 'w', createdAt, frame: outside, structure: [wreck] } },
    loot: { ...loot('a', items, inside), ...loot('b', { mineral: 5000 }, outside, null) } })
  const after = days => String(6000 + days * 86_400 * 60)
  const around = items => lifetimes.around(state(items), { frame: inside })
  assert.deepEqual(around({ mineral: 40 }), { id: 'w', grade: 'rare', expiresAtTick: after(30) })
  // Taking things out counts from the crash, too.
  assert.deepEqual(around({ mineral: 1 }), { id: 'w', grade: 'uncommon', expiresAtTick: after(7) })
  assert.deepEqual(around({ 'unknown:thing': 1 }), { id: 'w', grade: null, expiresAtTick: null })
  assert.equal(lifetimes.around(state({}), { frame: outside }), undefined)
  const due = (items, tick) => lifetimes.due(state(items), { fence: 1, tick })
  assert.equal(due({ mineral: 40 }, String(BigInt(after(30)) - 60n)), undefined)
  assert.deepEqual(due({ mineral: 40 }, after(30)), { kind: 'expire-loot', wreckId: 'w' })
  assert.equal(due({ 'unknown:thing': 1 }, after(400)), undefined)
  const [pile] = Object.values(loot('c', { mineral: 5 }, outside, '77'))
  assert.deepEqual(lifetimes.ofLoot(pile), { grade: 'common', expiresAtTick: '77' })

  // Nothing in the live policy is exceptional yet. Such a thing keeps its container for good, and an end that may not come is not shown.
  const { grades } = LIVE_LOOT_POLICY
  const kept = openLifetimes(compileLootRetention({ ...LIVE_LOOT_POLICY, version: 'test:v1', grades: [...grades, { id: 'exceptional', minimumScore: '60000', lifetimeTicks: null, allowExpiry: false }] }, [SCOUT_STRUCTURE, 'utility-locker:v1']), { watched: () => false })
  assert.deepEqual(kept.around(state({ mineral: 7000 }), { frame: inside }), { id: 'w', grade: 'exceptional', expiresAtTick: null })
})

test('a changed policy needs a new version, because records name the one that graded them', () => {
  assert.deepEqual([policy.version, policy.digest], ['live-loot:v3', 'a16244dfbf83b5feb9e3acc940f6e9092e6cc02222847d0a26d373f411de2c07'])
})
