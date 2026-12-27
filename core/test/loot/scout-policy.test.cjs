const assert = require('node:assert/strict')
const { test } = require('node:test')
const { GEAR_DEFINITIONS } = require('../../dist/crafting/equipment')
const { GATHERING_TOOL_ID, RATION_ID } = require('../../dist/crafting/scoutFabricator')
const { WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog')
const { LIVE_LOOT_POLICY, liveLootRetention, SCOUT_STRUCTURE } = require('../../dist/loot/scout-policy')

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

test('a changed policy needs a new version, because records name the one that graded them', () => {
  assert.deepEqual([policy.version, policy.digest], ['live-loot:v3', 'a16244dfbf83b5feb9e3acc940f6e9092e6cc02222847d0a26d373f411de2c07'])
})
