import assert from 'node:assert/strict'
import test from 'node:test'
import { SCOUT_MEETING } from '../../src/flight/meeting.ts'
import { SCOUT_FLIGHT } from '../../src/flight/scout-flight.ts'
import { scoutInertia, spinOn, type Turning } from '../../src/flight/spin.ts'
import { localVector } from '../../src/stabilization/rigid-body.ts'
import { cross, dot, length, sub, type Vec3 } from '../../src/world/vector.ts'
import { leave, stationOf, visit, visitors } from './station.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
const station = stationOf(world, terrain.radiusM)
const near = (actual: number, wanted: number, within: number, label = '') => assert.ok(Math.abs(actual - wanted) <= within, `${label} ${actual} is not ${wanted}`)

test('the station keeps its circle and its turn at any time', () => {
  const orbitM = terrain.radiusM + 100_000
  for (const epochS of [0, 1234.5, 40 * 86_400]) {
    const pose = station.poseAt(epochS), later = station.poseAt(epochS + 0.01)
    near(length(pose.positionM), orbitM, 1e-3)
    near(length(pose.velocityMps) ** 2 * orbitM, world.muM3PerS2, world.muM3PerS2 * 1e-9)
    near(dot(pose.positionM, pose.velocityMps), 0, 1e-1)
    const moved = sub(later.positionM, pose.positionM), pulled = sub(later.velocityMps, pose.velocityMps)
    for (const axis of [0, 1, 2] as const) {
      near(moved[axis] / 0.01, pose.velocityMps[axis], 0.1)
      near(pulled[axis] / 0.01, pose.pullMps2[axis], 1e-3)
      // Its hull turns as fast as it says.
      near((later.aft[axis] - pose.aft[axis]) / 0.01, cross(pose.spin, pose.aft)[axis], 1e-5)
    }
    near(length(pose.spin), Math.PI / 180, 1e-12)
  }
  assert.throws(() => stationOf(world, terrain.radiusM).sideOf(station.poseAt(0), 'up'))
})

test('Scouts meet, dock with and leave every port of the turning station, also with engines that are a little off', () => {
  const { contact } = SCOUT_MEETING, all = visitors(world, terrain)
  for (const [index, { id }] of station.ports.entries()) for (const delivered of [0.9, 1.1]) {
    const { name, me } = all[index * 3]!, { program, ...start } = me
    const { meeting, docking, errors, undocking } = visit(world, station, id, start, { delivered, stayS: 500 * index }), label = `${name} at ${id}, ${delivered}`
    assert.ok(meeting.done && docking?.done && undocking?.done, label)
    assert.ok(meeting.energyJ < 3.6e9 && docking.energyJ < 2.2e6 && docking.minutes < 4 && undocking.minutes < 2, label)
    assert.ok(meeting.lowestM > 20_000 && docking.closestM > station.portM + SCOUT_MEETING.portM - 0.01 && undocking.closestM > station.portM + SCOUT_MEETING.portM - 0.05, label)
    for (const key of Object.keys(contact) as (keyof typeof contact)[]) assert.ok(errors![key] <= contact[key], `${label}: ${key}`)
    // Without energy it just drifts away and keeps the turn of its port.
    const { me: loose } = leave(world, station, id, docking.me, { fuelS: 5 })
    assert.equal(loose.program, undefined)
    near(length(loose.spin!), Math.PI / 180, 1e-3, label)
  }
})

test('a freely turning hull keeps its angular momentum and energy', () => {
  const massKg = SCOUT_FLIGHT.dryMassKg, inertia = scoutInertia(massKg)
  const measure = ({ heading, aft, spin }: Turning) => {
    const own = localVector({ heading, up: aft }, spin), turned = own.map((rate, axis) => rate * inertia[axis]!) as unknown as Vec3
    return { momentum: length(turned), energy: dot(own, turned) / 2 }
  }
  let hull: Turning = { heading: [0, 0, 1], aft: [0, 1, 0], spin: [0.05, 0.002, 0.03] }
  const before = measure(hull)
  for (let seconds = 0; seconds < 3600; seconds++) hull = spinOn(hull, massKg, 1)
  const after = measure(hull)
  near(after.momentum / before.momentum, 1, 1e-6)
  near(after.energy / before.energy, 1, 1e-3)
  near(dot(hull.heading, hull.aft), 0, 1e-9)
})
