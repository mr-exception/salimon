import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initialNavigation, qualification } from '../tests/jumpScenario.ts'
import { advanceJumpNavigation as advance, contributeDriveItem, placeDriveBlueprint, scheduleJump, upgradeDrive, type JumpNavigation } from './jumpNavigation.ts'

function installed() {
  let state = placeDriveBlueprint(initialNavigation, 'owner', qualification)
  state = contributeDriveItem(state, 'owner', 'mineral', qualification)
  state = advance(state, 1, qualification)
  assert.equal(state.jump.drive, null)
  assert.equal(state.project?.remainingTicks, 2)
  state = contributeDriveItem(state, 'owner', 'mineral', qualification)
  state = advance(state, 2, qualification)
  assert.equal(state.jump.drive, null)
  state = advance(state, 3, qualification)
  assert.equal(state.jump.drive?.id, 'fixture-drive')
  return state
}

test('physical admission and whole inputs precede independent paid upgrades', () => {
  assert.throws(() => placeDriveBlueprint(initialNavigation, 'guest', qualification), /owner/)
  assert.throws(() => placeDriveBlueprint(initialNavigation, 'owner', { ...qualification, mount: { ...qualification.mount, fits: false } }), /mount/)
  let state = installed()
  const charge = state.jump.power.freeQ
  state = upgradeDrive(state, 'owner', 'n', new Set(['n-tier']), qualification)
  state = advance(state, 4, qualification)
  assert.equal(state.jump.drive?.levels.n, undefined)
  state = advance(state, 5, qualification)
  assert.equal(state.jump.drive?.levels.n, 1)
  assert.equal(state.jump.drive?.levels.durability, undefined)
  state = upgradeDrive(state, 'owner', 'durability', new Set(['durability-tier']), qualification)
  state = advance(state, 6, qualification)
  assert.deepEqual(state.jump.drive?.levels, { n: 1, durability: 1 })
  assert.equal(state.jump.power.freeQ, charge - 3000)
  assert.equal(state.jump.drive?.durability, '100/1')
})

test('scheduled discovered navigation pays for orientation and survives loading interruption', () => {
  let state = installed()
  const opening = state.jump.power.freeQ
  const intent = { kind: 'discovered', targetId: 'survey-beacon' } as const
  assert.throws(() => scheduleJump(state, 'guest', 'beacon', 5, intent, qualification.environment), /owner/)
  state = scheduleJump(state, 'owner', 'beacon', 5, intent, qualification.environment)
  assert(!advance(state, 4, qualification).jump.pending)
  for (let index = 0; index < 240 && !state.jump.pending && !state.failures.beacon; index++) state = advance(state, state.tick + 1, qualification)
  assert(state.jump.pending)
  assert(opening > state.jump.power.freeQ + state.jump.pending.chargeQ)
  const restarted = JSON.parse(JSON.stringify(state)) as JumpNavigation
  const interrupted = advance(restarted, restarted.tick + 1, { ...qualification, destinationFailed: true })
  assert.equal(interrupted.failures.beacon, 'interrupted')
  assert.deepEqual(interrupted.jump.position, initialNavigation.jump.position)
  assert.equal(interrupted.jump.power.freeQ, state.jump.power.freeQ + state.jump.pending.chargeQ)
  const ready = { ...qualification, environment: { ...qualification.environment, destinationReady: true } }
  const arrived = advance(restarted, restarted.tick + 1, ready)
  assert.equal(arrived.jump.outcomes.beacon?.result, 'arrived')
  assert.deepEqual(arrived.jump.passengers, initialNavigation.jump.passengers)
  assert.equal(advance(arrived, arrived.tick + 1, ready).jump.power.freeQ, arrived.jump.power.freeQ)
})

test('scheduled execution rechecks the owner, engines and destination', () => {
  const state = scheduleJump(installed(), 'owner', 'flight', 4, { kind: 'manual', lightSeconds: '1/1000000' }, qualification.environment)
  const enginesOn = advance({ ...state, jump: { ...state.jump, enginesOff: false } }, 4, qualification)
  assert.equal(enginesOn.failures.flight, 'unsafe')
  const ownershipChanged = advance({ ...state, jump: { ...state.jump, ownerId: 'other' } }, 4, qualification)
  assert.equal(ownershipChanged.failures.flight, 'cancelled')
  const staged = advance(state, 4, qualification)
  assert(staged.jump.pending)
  const unsafe = advance(staged, 5, { ...qualification,
    environment: { ...qualification.environment, destinationReady: true, verified: () => false } })
  assert.equal(unsafe.failures.flight, 'unsafe')
  assert.equal(unsafe.jump.power.freeQ, state.jump.power.freeQ)
})
