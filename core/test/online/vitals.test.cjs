const assert = require('node:assert/strict')
const { test } = require('node:test')
const { applyChange, captureOnline, emptyWorld, restoreOnline } = require('../../dist/online/region-state')
const { openGathering } = require('../../dist/online/gathering')
const { abilities, rested, stepVitals } = require('../../dist/online/vitals')
const { openWalking } = require('../../dist/online/walking')
const { freshSurvival, METER } = require('../../dist/survival/survival')

const fence = 3
const frame = { version: 1, kind: 'planet-fixed', regionId: 'zone', supportId: 'planet', position: [0, 100, 0] }
const avatar = (runId, extra) => ({ runId, accountId: runId, actorId: runId, sessionId: runId, connectionId: runId,
  presenceRevision: 0, fence, frame, ...extra })
const world = (...avatars) => ({ ...emptyWorld, avatars: Object.fromEntries(avatars.map(entry => [entry.runId, entry])) })
const tired = fatigue => ({ ...freshSurvival(), fatigue: Math.round(METER * fatigue) })

test('only characters in the world tire, also during grace, and hunger stays off', () => {
  let state = world(avatar('a'), avatar('waiting', { grace: { expiresAtTick: '9' } }), avatar('withdrawn', { fence: 2, vitals: tired(.5) }))
  for (let tick = 1; tick <= 60; tick++) state = stepVitals(state, fence, String(tick))
  for (const runId of ['a', 'waiting']) {
    const { hunger, fatigue, health, activeTicks, offlineAtMs } = state.avatars[runId].vitals
    assert.deepEqual([hunger, fatigue, health, activeTicks, offlineAtMs], [METER, METER - 60, 200, 60, 1000])
  }
  assert.deepEqual(state.avatars.withdrawn.vitals, tired(.5))
  assert.deepEqual(restoreOnline(captureOnline(state)).avatars, state.avatars)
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

test('tiredness slows walking and gathering, and exhaustion ends work but not walking', () => {
  const walking = openWalking({ regionId: 'zone', planetId: 'planet', radiusM: 100, limitM: 50, surfacePointM: ([x, z]) => [x, 100, z] })
  const gathering = openGathering([{ id: 'ore', itemId: 'mineral', initialGrams: 60_000, frame }])
  function measure(fatigue) {
    const state = { ...world(avatar('a', { vitals: tired(fatigue) })), walks: { a: { connectionId: 'a', sequence: '1', direction: [1, 0] } } }
    const metres = walking.walk(state, fence).avatars.a.frame.position[0]
    const working = { ...state, walks: {}, tools: { a: { connectionId: 'a', depositId: 'ore' } },
      cargo: { a: { revision: 0, inventory: { capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items: {} } } } }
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
