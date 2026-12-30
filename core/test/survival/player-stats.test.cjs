const { test } = require('node:test')
const assert = require('node:assert/strict')
const { abilities } = require('../../dist/online/vitals')
const { characterStats, effectsByStat, helps, readStatEffects, STAT_IDS } = require('../../dist/survival/player-stats')
const { advanceSurvival, freshSurvival, METER, survivalPolicy } = require('../../dist/survival/survival')

const suit = (remaining = '1000/1', location = { kind: 'equipped' }) => ({ id: 'gear:0:suit', definitionId: 'suit:basic', remaining, location })
const fitted = (id, definitionId, location = { kind: 'installed', suitId: 'gear:0:suit', slot: 0 }, remaining = '1000/1') => ({ id: 'gear:0:' + id, definitionId, remaining, location })
const second = { kind: 'installed', suitId: 'gear:0:suit', slot: 1 }
const gear = (...instances) => ({ version: 1, generation: 0, instances })
const vitals = (hunger = 1, fatigue = 1, health = 200) => ({ health, hunger, fatigue })
const brief = ({ effects }) => effects.map(({ stat, amount, unit, source }) => [stat, amount, unit, source.name])

test('a rested character without gear has its base values and no effects', () => {
  const { readings, effects } = characterStats({ vitals: vitals(), equipment: gear(), toolUpgrades: 0, exposure: { radiation: 0, poison: 0 } })
  assert.deepEqual(effects, [])
  assert.deepEqual(readings['movement-speed'], { current: 2.4, base: 2.4 })
  assert.deepEqual(readings['gathering-speed'], { current: 1, base: 1 })
  assert.deepEqual(readings.health, { current: 200, min: 0, max: 200 })
  assert.equal(readings['radiation-protection'].current, 0)
})

test('values agree with the rules of Core at every border of hunger and tiredness', () => {
  for (const hunger of [0, .1999, .2, .4999, .5, 1]) for (const fatigue of [0, .1, .2, .2001, .5, .5001, 1]) for (const upgrades of [0, 1]) {
    const units = { hunger: Math.round(hunger * METER), fatigue: Math.round(fatigue * METER) }, policy = abilities({ vitals: { ...freshSurvival(), ...units } })
    const { readings, effects } = characterStats({ vitals: vitals(units.hunger / METER, units.fatigue / METER), toolUpgrades: upgrades }), where = `${hunger} ${fatigue}`
    assert.equal(readings['movement-speed'].current, 2.4 * policy.movement, where)
    assert.equal(readings['gathering-speed'].current, Math.floor((upgrades ? 24 : 16) * policy.miningUnits / 16) / 16, where)
    assert.equal(readings['gathering-speed'].current === 0, !policy.canWork, where)
    // The listed causes explain the walking pace in full.
    const product = effects.filter(({ stat }) => stat === 'movement-speed').reduce((left, { amount }) => left * (1 + amount / 100), 1)
    assert.ok(Math.abs(product - policy.movement) < 1e-9, where)
  }
})

test('hunger and tiredness are separate causes, and starving takes the health that Core takes', () => {
  assert.deepEqual(brief(characterStats({ vitals: vitals(0, 0) })), [['movement-speed', -25, '%', 'Hunger'], ['movement-speed', -70, '%', 'Fatigue'], ['gathering-speed', -100, '%', 'Fatigue'], ['health-rate', -6, 'HP/min', 'Starvation']]
    .toSpliced(1, 0, ['gathering-speed', -25, '%', 'Hunger']))
  assert.equal(advanceSurvival({ ...freshSurvival(), hunger: 0 }, 3600).health, 194)
  const dead = characterStats({ vitals: vitals(0, 0, 0), toolUpgrades: 0 })
  assert.deepEqual([dead.effects, dead.readings['movement-speed'].current, dead.readings['gathering-speed'].current, dead.readings.health.current], [[], 0, 0, 0])
  assert.equal(survivalPolicy({ health: 0, hunger: METER, fatigue: METER }).canWork, false)
})

test('only working modules of the worn suit protect, and each one is its own source', () => {
  const of = (...instances) => characterStats({ equipment: gear(...instances) }), cold = fitted('a', 'module:temperature:t1'), same = fitted('b', 'module:temperature:t2', second)
  const both = of(suit(), cold, same)
  assert.equal(both.readings['temperature-protection'].current, 7)
  assert.deepEqual(both.effects.map(({ source, amount }) => [source.instanceId, source.category, amount]), [['gear:0:a', 'gear', 2], ['gear:0:b', 'gear', 5]])
  // A worn-out module, a broken suit, a carried suit and a loose module give nothing.
  for (const idle of [of(suit(), fitted('a', 'module:temperature:t1', { kind: 'destroyed' }, '0/1')), of(suit('0/1'), cold), of(suit('1000/1', { kind: 'inventory' }), cold), of(suit(), fitted('a', 'module:temperature:t1', { kind: 'inventory' }))]) {
    assert.deepEqual([idle.effects, idle.readings['temperature-protection'].current], [[], 0])
  }
})

test('what is not known gets no reading instead of a zero', () => {
  assert.deepEqual(characterStats({}), { readings: {}, effects: [] })
  const { readings } = characterStats({ vitals: vitals() })
  assert.deepEqual(Object.keys(readings), ['health', 'hunger', 'fatigue', 'movement-speed'])
})

test('an upgraded tool is a lasting change', () => {
  const { readings, effects } = characterStats({ vitals: vitals(.1), toolUpgrades: 1 })
  assert.deepEqual(readings['gathering-speed'], { current: 18 / 16, base: 1.5 })
  assert.deepEqual(effects.at(-1), { id: 'learned:gathering-speed', stat: 'gathering-speed', source: { category: 'learned', name: 'Gathering tool upgrade' }, amount: 50, unit: '%' })
})

// Nothing in the game makes these yet.
const gel = { id: 'x', stat: 'hunger-drain', source: { category: 'food', name: 'Test gel' }, amount: -50, unit: '%', expiresAtTick: '9000', stacks: 2 }
test('future effects keep their unit, source and end, and are grouped without being added up', () => {
  const tonic = { id: 'y', stat: 'hunger-drain', source: { category: 'potion', name: 'Test tonic' }, amount: 5, unit: 'points/h' }, pill = { ...gel, id: 'z', stat: 'health', amount: 10, unit: 'HP' }
  const effects = readStatEffects([gel, tonic, pill])
  assert.deepEqual([gel, tonic, pill].map(helps), [true, false, true])
  assert.deepEqual(effectsByStat(effects, 0), [['health', [pill]], ['hunger-drain', [gel, tonic]]])
  assert.deepEqual(effectsByStat(effects, 9000), [['hunger-drain', [tonic]]])
  assert.deepEqual(effectsByStat([], 0), [])
})

test('unknown, unbounded or half-written effects are refused as a whole', () => {
  const { unit, ...unitless } = gel
  for (const wrong of [null, [unitless], [{ ...gel, unit: 'HP' }], [{ ...gel, stat: 'armor' }], [{ ...gel, stat: 'toString' }], [{ ...gel, amount: NaN }], [{ ...gel, amount: 0 }], [{ ...gel, amount: Infinity }], [{ ...gel, amount: -101 }], [{ ...gel, amount: 1e7 }],
    [{ ...gel, expiresAtTick: 9000 }], [{ ...gel, expiresAtTick: '-1' }], [{ ...gel, stacks: 0 }], [{ ...gel, source: null }], [{ ...gel, source: { category: 'magic', name: 'x' } }], [{ ...gel, source: { category: 'food', name: '' } }],
    [{ ...gel, active: true }], [gel, gel], Array.from({ length: 65 }, (_, id) => ({ ...gel, id: String(id) }))]) assert.throws(() => readStatEffects(wrong), /Invalid stat effects/)
  const real = characterStats({ vitals: vitals(0, .1), equipment: gear(suit(), fitted('a', 'module:poison:t3')), toolUpgrades: 1 }).effects
  assert.deepEqual(readStatEffects(real), real)
  // No live effect has an end, and none changes a stat that Core does not compute.
  assert.ok(real.every(({ expiresAtTick, stat }) => expiresAtTick === undefined && STAT_IDS.includes(stat) && !['hunger-drain', 'rest-rate'].includes(stat)))
})
