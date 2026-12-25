const assert = require('node:assert/strict')
const { test } = require('node:test')
const { GEAR_DEFINITIONS } = require('../../dist/crafting/equipment')
const { exposeTo, hazardous, wornInventory } = require('../../dist/online/exposure')
const { applyChange, captureOnline, emptyWorld, restoreOnline } = require('../../dist/online/region-state')
const { stepVitals } = require('../../dist/online/vitals')
const { openStarterCatalog } = require('../../dist/world/catalog')

const fence = 3
const frame = { version: 1, kind: 'planet-fixed', regionId: 'zone', supportId: 'planet', position: [0, 100, 0] }
const safe = { temperatureC: 24, radiation: 0, toxicity: 0 }, cold = { temperatureC: 4, radiation: 1, toxicity: 0 }
const suit = { id: 'gear:0:suit', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'equipped' } }
const fitted = (type, slot, remaining = '1000/1') => ({ id: 'gear:0:' + type, definitionId: `module:${type}:t1`, remaining,
  location: { kind: 'installed', suitId: suit.id, slot } })
const inventory = (...modules) => ({ capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items: {},
  equipment: { version: 1, generation: 0, instances: [suit, ...modules] } })
const world = (modules, extra) => ({ ...emptyWorld, avatars: { a: { runId: 'a', accountId: 'a', actorId: 'a', sessionId: 'a', connectionId: 'a',
  presenceRevision: 0, fence, frame, ...extra } }, cargo: { a: { revision: 0, inventory: inventory(...modules) } } })
/** Live through some seconds and note when health first fell. */
function live(state, seconds, climate, from = 0) {
  let hurtS
  for (let tick = from * 60 + 1; tick <= (from + seconds) * 60; tick++) {
    state = stepVitals(state, fence, String(tick), () => climate)
    if (state.avatars.a.exposure?.harm) hurtS ??= tick / 60
  }
  return { state, hurtS, ...state.avatars.a }
}

test('the published conditions are the approved ones', async () => {
  const { environment, source: { terrain: { radiusM, surfacePointM } } } = await openStarterCatalog()
  assert.deepEqual(environment.shelter, safe)
  for (const spot of [[0, 0], [128 - 1e-6, -128 + 1e-6]]) assert.deepEqual(environment.climateAt(surfacePointM(spot)), safe)
  assert.deepEqual(environment.climateAt(surfacePointM([128.01, 0])), { ...safe, radiation: 1 })
  // The other side of the planet lies on the equator too, but it is not the starting zone.
  assert.deepEqual(environment.climateAt([0, -radiusM, 0]), { ...safe, radiation: 1 })
  const at = z => environment.climateAt([Math.sqrt(1 - z * z) * radiusM, 0, z * radiusM]).temperatureC
  assert.deepEqual([0, .1, -.5, Math.SQRT1_2, 1, -1].map(at), [24, 23, -1, -26, -76, -76])
  assert.deepEqual([safe, cold, { ...safe, radiation: 1 }, { ...safe, temperatureC: 23 }].map(hazardous), [false, true, true, true])
})

test('live exposure follows the approved study: without radiation protection a suit holds for 100 s and its wearer for 300 s', () => {
  const start = world([fitted('temperature', 0)])
  const { state, hurtS, vitals, exposure } = live(start, 200, cold)
  assert.ok(Math.abs(hurtS - 100) < .1, String(hurtS))
  assert.ok(Math.abs(vitals.health - 100) < .1, String(vitals.health))
  assert.deepEqual([exposure.meters, exposure.harm, exposure.wear], [{ radiation: '100/1', poison: '0/1' }, ['radiation'], { 'gear:0:temperature': '600/1' }])
  // The checkpoint carries all of it, and going on from there is the same as never stopping.
  const restored = { ...restoreOnline(captureOnline(state)), cargo: state.cargo }
  assert.deepEqual(restored.avatars, state.avatars)
  const [dead] = [live(restored, 101, cold, 200)]
  assert.deepEqual([dead.vitals.health, dead.exposure.harm], [0, ['radiation']])
  // Shelter ends the harm at once and clears the meter at 5 points a second.
  const inside = live(state, 10, safe, 200)
  assert.deepEqual([inside.exposure.meters.radiation, inside.exposure.harm, inside.exposure.wear], ['50/1', undefined, exposure.wear])
  assert.equal(live(state, 21, safe, 200).exposure.meters, undefined)
})

test('a character without a trace of hazards is left alone, and one without gear is not protected', () => {
  assert.equal(exposeTo(safe), undefined)
  assert.equal(live(world([fitted('temperature', 0)]), 1, safe).exposure, undefined)
  assert.ok(Math.abs(live(world([]), 1, { ...safe, temperatureC: -76 }).vitals.health - 190) < 1e-9)
})

test('a module that wears out protects until its last moment and is destroyed in the next commit', () => {
  const { state, exposure } = live(world([fitted('radiation', 1, '3/1')]), 5, { ...safe, radiation: 1 })
  assert.deepEqual(exposure, { meters: { radiation: '2/1', poison: '0/1' }, wear: { 'gear:0:radiation': '0/1' } })
  const { inventory: before } = state.cargo.a
  const after = wornInventory(before, exposure.wear)
  assert.deepEqual(after.equipment.instances[1], { ...before.equipment.instances[1], remaining: '0/1', location: { kind: 'destroyed' } })
  assert.equal(wornInventory(after, exposure.wear), after)
  assert.equal(GEAR_DEFINITIONS['module:radiation:t1'].protection, 2)
  // Once committed, nothing is left to settle.
  assert.equal(applyChange(state, { cargo: [{ runId: 'a', revision: 1, inventory: after }] }).avatars.a.exposure.wear, undefined)
})

test('wear is never undone: not by an outcome that settled meanwhile, nor by an older checkpoint', () => {
  const outside = { ...safe, radiation: 1 }, id = 'gear:0:radiation'
  const checkpoint = live(world([fitted('radiation', 1)]), 5, outside).state
  const settling = live(checkpoint, 5, outside, 5)
  const outcome = { avatars: [settling.state.avatars.a], cargo: [{ runId: 'a', revision: 1, inventory: wornInventory(checkpoint.cargo.a.inventory, settling.exposure.wear) }] }
  const later = applyChange(live(settling.state, 5, outside, 10).state, outcome)
  assert.deepEqual(later.avatars.a.exposure.wear, { [id]: '985/1' })
  // Recovery starts from the older checkpoint. The committed load already holds more wear than it.
  const recovered = applyChange(checkpoint, { cargo: outcome.cargo })
  assert.equal(recovered.avatars.a.exposure.wear, undefined)
  assert.equal(live(recovered, 1, outside, 5).exposure.wear[id], '989/1')
})
