import assert from 'node:assert/strict'
import test from 'node:test'
import { SCOUT_MEETING } from '../../src/flight/meeting.ts'
import { landAfterLoss, meetAndDock, orbitPairs } from './meeting.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
/** Near, late, crossing and opposite orbits. The report flies all of them. */
const pairs = orbitPairs(world, terrain).filter((_, index) => index % 5 === 0)

test('ships from any two orbits meet and dock within the approved values, also with engines that are a little off', () => {
  const { contact } = SCOUT_MEETING
  for (const { name, me, target } of pairs) for (const delivered of [0.9, 1, 1.1]) {
    const { meeting, docking, errors } = meetAndDock(world, me, target, delivered), label = `${name} at ${delivered}`
    assert.ok(meeting.met && docking?.met, label)
    assert.ok(meeting.minutes < 95 && meeting.energyJ < 4.1e9 && docking.minutes < 5, `${label}: ${meeting.minutes} min, ${meeting.energyJ} J`)
    // Nobody passes through the other ship, and nobody comes down to the mountains on the way.
    assert.ok(meeting.closestM > 30 && docking.closestM > 11 && meeting.lowestM > 20_000, `${label}: ${meeting.closestM}, ${docking.closestM}, ${meeting.lowestM}`)
    assert.ok(errors!.separationM <= contact.separationM && errors!.relativeSpeedMps <= contact.relativeSpeedMps, label)
  }
})

test('a ship that loses its target anywhere on the way comes back to an orbit from which it lands', async () => {
  for (const { name, me, target } of pairs.slice(0, 3)) for (const lostAfterS of [60, 900, 1800]) {
    const { landing } = await landAfterLoss(world, terrain, me, target, lostAfterS)
    assert.ok(landing, `${name} after ${lostAfterS} s`)
  }
})
