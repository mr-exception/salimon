const assert = require('node:assert/strict')
const { test } = require('node:test')
const { applyChange, captureOnline, emptyWorld, restoreOnline, stepOnline } = require('../../dist/online/region-state')
const { openGathering } = require('../../dist/online/gathering')
const { abilities, rested, stepVitals } = require('../../dist/online/vitals')
const { openWalking } = require('../../dist/online/walking')
const { openGround } = require('../../dist/world/ground')
const { freshSurvival, METER } = require('../../dist/survival/survival')

const fence = 3
const frame = { version: 1, kind: 'planet-fixed', regionId: 'zone', supportId: 'planet', position: [0, 100, 0] }
const avatar = (runId, extra) => ({ runId, accountId: runId, actorId: runId, sessionId: runId, connectionId: runId,
  presenceRevision: 0, fence, frame, ...extra })
const world = (...avatars) => ({ ...emptyWorld, avatars: Object.fromEntries(avatars.map(entry => [entry.runId, entry])) })
const tired = fatigue => ({ ...freshSurvival(), fatigue: Math.round(METER * fatigue) })

test('only characters in the world tire and get hungry, also during grace', () => {
  let state = world(avatar('a'), avatar('waiting', { grace: { expiresAtTick: '9' } }), avatar('withdrawn', { fence: 2, vitals: tired(.5) }))
  for (let tick = 1; tick <= 60; tick++) state = stepVitals(state, fence, String(tick))
  for (const runId of ['a', 'waiting']) {
    const { hunger, fatigue, health, activeTicks, offlineAtMs } = state.avatars[runId].vitals
    assert.deepEqual([hunger, fatigue, health, activeTicks, offlineAtMs], [METER - 360, METER - 60, 200, 60, 1000])
  }
  assert.deepEqual(state.avatars.withdrawn.vitals, tired(.5))
  assert.deepEqual(restoreOnline(captureOnline(state)).avatars, state.avatars)
})

test('a full stomach lasts three hours, a ration restores 40 points at most to full, and an empty one ends in death', () => {
  const hungry = share => ({ ...freshSurvival(), hunger: METER * share })
  const eat = share => applyChange(world(avatar('a', { vitals: hungry(share) })), { fed: 'a' }).avatars.a.vitals.hunger / METER
  assert.deepEqual([0, .5, .75, 1].map(eat), [.4, .9, 1, 1])
  assert.deepEqual(applyChange(emptyWorld, { fed: 'gone' }).avatars, {})
  assert.equal(METER / 6, 3 * 3600 * 60)

  const dying = { ...hungry(0), health: 1, recoveryTicks: 0, starvationTicks: 598 }
  const due = (state, tick) => stepOnline(state, { regionId: 'zone', tick, fence }, [], new Set()).effects.map(({ payload }) => payload.request.kind)
  const starving = stepVitals(world(avatar('a', { vitals: dying, grace: { expiresAtTick: '1' } })), fence, '1')
  assert.equal(starving.avatars.a.vitals.health, 1)
  assert.deepEqual(due({ ...starving, avatars: { a: { ...starving.avatars.a, grace: undefined } } }, '1'), [])
  const dead = stepVitals(starving, fence, '2')
  assert.equal(dead.avatars.a.vitals.health, 0)
  // Death settles before an expiry that is due as well.
  assert.deepEqual(due(dead, '2'), ['die'])
  // A meal in time starts the count again.
  assert.equal(stepVitals(applyChange(starving, { fed: 'a' }), fence, '2').avatars.a.vitals.health, 1)
})

test('six hours out of the world restore a character fully, and no rest is counted twice', () => {
  const vitals = { ...tired(0), offlineAtMs: 1000 }
  const half = rested({ vitals }, String(60 + 3 * 3600 * 60))
  assert.equal(half.fatigue, METER / 2)
  assert.equal(rested({ vitals: half }, String(60 + 3 * 3600 * 60)).fatigue, METER / 2)
  assert.equal(rested({ vitals }, String(60 + 9 * 3600 * 60)).fatigue, METER)
  assert.equal(rested({}, '60').fatigue, METER)
})

test('an outcome never takes a character back to an earlier condition', () => {
  const state = stepVitals(stepVitals(world(avatar('a')), fence, '1'), fence, '2')
  const older = stepVitals(world(avatar('a')), fence, '1').avatars.a
  assert.equal(applyChange(state, { avatars: [{ ...older, seated: true }] }).avatars.a.vitals.activeTicks, 2)
  // During recovery the checkpoint is the earlier one.
  assert.equal(applyChange(world(avatar('a')), { avatars: [older] }).avatars.a.vitals.activeTicks, 1)
  // Entering keeps the time awake and adds rest.
  const back = { ...state.avatars.a, fence: 4, vitals: rested(state.avatars.a, '100') }
  assert.equal(applyChange(state, { avatars: [back] }).avatars.a.vitals.fatigue, METER)
})

test('only lost health counts as damage, whatever else the tick does, and it is remembered', () => {
  const run = (avatars, climate, ticks = 1) => {
    let state = world(...avatars)
    for (let tick = 1; tick <= ticks; tick++) state = stepVitals(state, fence, String(tick), () => climate)
    return state
  }
  const safe = { temperatureC: 24, radiation: 0, toxicity: 0 }, radiant = { ...safe, radiation: 1 }
  const hungry = { ...freshSurvival(), hunger: 0, starvationTicks: 598 }
  const starved = run([avatar('a', { vitals: hungry }), avatar('b')], safe, 3)
  assert.deepEqual([starved.avatars.a.vitals.health, starved.avatars.a.damagedAt, starved.avatars.b.damagedAt], [199, '2', undefined])
  // Radiation first builds up without taking health.
  const exposed = run([avatar('a')], radiant)
  assert.ok(exposed.avatars.a.exposure.meters)
  assert.equal(exposed.avatars.a.damagedAt, undefined)
  const full = { exposure: { meters: { radiation: '100/1', poison: '0/1' } } }
  assert.equal(run([avatar('a', full)], radiant, 2).avatars.a.damagedAt, '2')

  assert.equal(restoreOnline(captureOnline(starved)).avatars.a.damagedAt, '2')
  // An outcome that began before the damage does not hide it.
  assert.equal(applyChange(starved, { avatars: [avatar('a', { vitals: { ...hungry, activeTicks: 1 } })] }).avatars.a.damagedAt, '2')
})

test('tiredness slows walking and gathering, and exhaustion ends work but not walking', () => {
  const radiusM = 100, walking = openWalking({ regionId: 'zone', planetId: 'planet', groundM: ([x, y, z]) => [x / y * radiusM, radiusM, z / y * radiusM],
    ground: openGround({ radiusM, zoneLimitM: 50, outerLimitM: 90 }) })
  const gathering = openGathering([{ id: 'ore', itemId: 'mineral', initialGrams: 60_000, frame }])
  function measure(fatigue) {
    const state = { ...world(avatar('a', { vitals: tired(fatigue) })), walks: { a: { connectionId: 'a', sequence: '1', direction: [1, 0] } } }
    const metres = walking.walk(state, fence).avatars.a.frame.position[0]
    const working = { ...state, walks: {}, tools: { a: { connectionId: 'a', depositId: 'ore' } },
      cargo: { a: { revision: 0, inventory: { capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items: { 'gathering-tool': 1 } } } } }
    const worked = gathering.work(working, fence)
    const started = gathering.act({ ...working, tools: { a: { connectionId: 'a' } } }, fence, { connectionId: 'a', action: 'gather', targetId: 'ore' })
    return [Math.round(metres / .04 * 100), worked.deposits.ore?.work.a, worked.tools.a.stopped, started !== null]
  }
  assert.deepEqual(measure(1), [100, 16, undefined, true])
  assert.deepEqual(measure(.4), [85, 16, undefined, true])
  assert.deepEqual(measure(.2), [65, 12, undefined, true])
  assert.deepEqual(measure(0), [30, undefined, 'exhausted', false])
  assert.equal(abilities(avatar('a')).canWork, true)
})
