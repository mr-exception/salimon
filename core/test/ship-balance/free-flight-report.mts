// From core/: node --experimental-strip-types test/ship-balance/free-flight-report.mts
// Every free program with empty and loaded Scouts and engines that deliver 90, 100 and 110 % of what the program asked for,
// the way back to the default orbit after each, and how orbits at the limits drift.
import { FREE_FLIGHT } from '../../src/flight/free-flight.ts'
import { drift, outing, plans, scoutInOrbit } from './free-flight.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
console.log('| Programs | Mass t | Engines | Ended | s | MJ | Lowest km | Highest km | Back min | MJ | Landing GJ |\n' + '| --- '.repeat(11) + '|')
for (const { name, programs } of plans) for (const massT of [100, 160]) for (const delivered of [0.9, 1, 1.1]) {
  const { legs, range, back, landing } = await outing(world, scoutInOrbit(world, terrain, massT * 1000), programs, { delivered })
  const total = (key: 'seconds' | 'energyJ') => legs.reduce((sum, leg) => sum + leg[key], 0)
  console.log(`| ${[name, massT, `${Math.round(delivered * 100)} %`, legs.at(-1)!.ended, total('seconds').toFixed(0), (total('energyJ') / 1e6).toFixed(1), range && (range.lowestM / 1000).toFixed(1), range && (range.highestM / 1000).toFixed(0),
    back.ended === 'done' ? (back.seconds / 60).toFixed(0) : back.ended, (back.energyJ / 1e6).toFixed(1), landing ? (landing.thrustQ / 60e9).toFixed(2) : 'refused'].join(' | ')} |`)
}
console.log('\n| Highest km | Tilt ° | Lap h | Lowest km after 30 days from ' + FREE_FLIGHT.lowestM / 1000 + ' km |\n' + '| --- '.repeat(4) + '|')
for (const highestM of [1e6, 5e6, 1e7, 2e7]) for (const tilt of [0, 45, 90]) {
  const range = drift(world, starter.radiusM, highestM, tilt * Math.PI / 180, 30, FREE_FLIGHT.lowestM)
  console.log(`| ${[highestM / 1000, tilt, range && (range.lapS / 3600).toFixed(1), range ? (range.lowestM / 1000).toFixed(1) : 'hit the ground'].join(' | ')} |`)
}
