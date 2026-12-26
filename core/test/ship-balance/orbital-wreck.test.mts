import assert from 'node:assert/strict'
import test from 'node:test'
import { length } from '../../src/world/vector.ts'
import { ORBITAL_WRECK, orbitalWreck } from '../../src/wrecks/orbital-wreck.ts'
import { appearing, drift, salvage } from './orbital-wreck.mts'
import { stationOf } from './station.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
const station = stationOf(world, terrain.radiusM)

test('every wreck follows from its period, turns within the approved range and starts far from the station', () => {
  for (let period = 0; period < 200; period++) {
    const pose = station.poseAt(period * 1000), wreck = orbitalWreck(period, pose, terrain.radiusM, world.muM3PerS2)
    assert.deepEqual(orbitalWreck(period, pose, terrain.radiusM, world.muM3PerS2), wreck)
    const turn = length(wreck.spin) * 180 / Math.PI, [least, most] = ORBITAL_WRECK.turnDegPerS
    assert.ok(turn >= least && turn <= most, `${turn}`)
    assert.ok(length([0, 1, 2].map(axis => wreck.positionM[axis]! - pose.positionM[axis]!) as [number, number, number]) > 3_000_000)
  }
})

test('a wreck left alone keeps its height and never comes near the station', () => {
  const { lowestM, highestM, closestM } = drift(world, station, appearing(0, world, station, terrain.radiusM), 0.2)
  assert.ok(lowestM > 99_900 && highestM < 100_100 && closestM > 3_000_000, JSON.stringify({ lowestM, highestM, closestM }))
})

test('one Scout with one stabilizer meets, stops and docks with it, also with weak engines', () => {
  for (const delivered of [0.9, 1.1]) {
    const { meeting, docking, stopped } = salvage(world, terrain, station, 1, delivered)
    assert.ok(meeting.met && meeting.minutes < 90 && meeting.energyJ < 3e9 && stopped.settled && stopped.worstWear < 30 && docking?.met, JSON.stringify([meeting, stopped, docking]))
  }
})
