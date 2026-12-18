import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beginJump, finishJump, type JumpEnvironment, type JumpState } from './jumpDrive.ts'
import { freshModule } from './moduleProgression.ts'

const definition = { id: 'fixture-drive', kind: 'jumpDrive', baseDurability: '100/1', wearPerUnit: '1/1000000000' } as const
const environment: JumpEnvironment = { phase: 'stable-orbit', verified: () => true, destinationReady: true, hazards: [],
  chart: new Map(), definition, maximumSpeedMps: 10_000, minimumDurability: '1/1', alignmentToleranceM: 0.001, clearanceM: 10 }
const opening: JumpState = { revision: 0, ownerId: 'owner', position: [1_000, 0, 0], velocity: [0, 25, 0], forward: [1, 0, 0],
  massKg: 100_000, enginesOff: true, assistActive: false, drive: freshModule(definition), passengers: ['owner', 'guest'], cargo: ['locker'],
  power: { version: 1, revision: 0, freeQ: 500_000_000, safetyQ: 1000, safetyTargetQ: 1000,
    capacityQ: 500_005_000, reservations: [{ consumerId: 'braking', remainingQ: 4000 }] }, pending: null, outcomes: {} }
const request = { id: 'jump-1', intent: { kind: 'manual', lightSeconds: '1/1000000' } } as const

test('reserve, restore, commit and replay one arrival with atomic wear and unchanged cargo', () => {
  const staged = beginJump(opening, 'owner', request, 0, { ...environment,
    hazards: [{ centre: [1150, 0, 0], radiusM: 50 }] })
  assert.deepEqual(staged.position, opening.position)
  assert.deepEqual(staged.drive, opening.drive)
  assert.equal(staged.pending?.chargeQ, 359_750_920)
  assert.equal(staged.power.freeQ, opening.power.freeQ - staged.pending!.chargeQ)
  const restored = JSON.parse(JSON.stringify(staged)) as JumpState
  assert.strictEqual(beginJump(restored, 'owner', request, 0, environment), restored)
  assert.throws(() => beginJump(restored, 'owner', { ...request, intent: { kind: 'manual', lightSeconds: '1/1' } }, 0, environment), /conflicts/)
  assert.throws(() => finishJump(restored, 'owner', request.id, 0, 'commit', environment), /Stale/)
  const arrived = finishJump(restored, 'owner', request.id, 1, 'commit', environment)
  assert.equal(arrived.position[0], 1299.792458)
  assert.deepEqual(arrived.velocity, opening.velocity)
  assert.deepEqual(arrived.forward, opening.forward)
  assert.deepEqual(arrived.passengers, opening.passengers)
  assert.deepEqual(arrived.cargo, opening.cargo)
  assert.deepEqual(arrived.power.reservations, opening.power.reservations)
  assert.equal(arrived.power.safetyQ, opening.power.safetyQ)
  assert.equal(arrived.power.freeQ, restored.power.freeQ)
  assert.notEqual(arrived.drive?.durability, opening.drive?.durability)
  assert.equal(arrived.outcomes[request.id]?.result, 'arrived')
  assert.strictEqual(finishJump(arrived, 'owner', request.id, 1, 'commit', environment), arrived)
})

test('precommit interruption or moving hazards leave origin intact and cancellation refunds once', () => {
  const staged = beginJump(opening, 'owner', request, 0, environment)
  assert.throws(() => finishJump(staged, 'owner', request.id, 1, 'commit', { ...environment, destinationReady: false }), /loading/)
  assert.throws(() => finishJump(staged, 'owner', request.id, 1, 'commit', { ...environment,
    hazards: [{ centre: staged.pending!.target, radiusM: 5 }] }), /destination unavailable/)
  const cancelled = finishJump(staged, 'owner', request.id, 1, 'cancel', environment)
  assert.deepEqual(cancelled.position, opening.position)
  assert.deepEqual(cancelled.drive, opening.drive)
  assert.equal(cancelled.power.freeQ, opening.power.freeQ)
  assert.deepEqual(cancelled.power.reservations, opening.power.reservations)
  assert.strictEqual(finishJump(cancelled, 'owner', request.id, 1, 'cancel', environment), cancelled)
})

test('blocked departures, power, speed and chart admission leave custody unchanged', () => {
  const invalid = [
    [{ ...opening, enginesOff: false }, environment, /shut down/],
    [{ ...opening, drive: null }, environment, /unavailable/],
    [{ ...opening, velocity: [299_792_457, 0, 0] as const }, environment, /qualified range/],
    [opening, { ...environment, phase: 'atmosphere' as const }, /Unsafe/],
    [opening, { ...environment, phase: 'unstable-orbit' as const }, /Unsafe/],
    [{ ...opening, power: { ...opening.power, freeQ: 0 } }, environment, /Insufficient/],
  ] as const
  for (const [ship, env, error] of invalid) assert.throws(() => beginJump(ship, 'owner', request, 0, env), error)
  assert.throws(() => beginJump(opening, 'guest', request, 0, environment), /operator/)
  const discovered = { ...request, intent: { kind: 'discovered', targetId: 'beacon' } } as const
  assert.throws(() => beginJump(opening, 'owner', discovered, 0, environment), /^Error: Target unavailable$/)
  assert.throws(() => beginJump(opening, 'owner', discovered, 0,
    { ...environment, chart: new Map([['beacon', [1000, 100, 0]]]) }), /alignment/)
  const staged = beginJump(opening, 'owner', discovered, 0, { ...environment, chart: new Map([['beacon', [1150, 0, 0]]]) })
  assert.deepEqual(staged.pending?.target, [1150, 0, 0])
})
