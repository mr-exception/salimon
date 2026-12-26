// From core/: node --experimental-strip-types test/ship-balance/orbital-wreck-report.mts [periods] [days of drifting]
// Visits to the wrecks of the first periods, with engines and stabilizers that deliver 90, 100 and 110 % of what was asked, and how each wreck drifts when nobody comes.
import { appearing, drift, salvage } from './orbital-wreck.mts'
import { stationOf } from './station.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
const station = stationOf(world, terrain.radiusM), [periods = 12, days = 1] = process.argv.slice(2).map(Number)
console.log('| Period | Turn °/s | Engines | Meeting min | GJ | Stopping min | kJ | Wear points | Docking min | MJ | Drift: height km | Closest to the station km |\n' + '| --- '.repeat(12) + '|')
for (let period = 0; period < periods; period++) {
  const { lowestM, highestM, closestM } = drift(world, station, appearing(period, world, station, terrain.radiusM), days)
  for (const delivered of [0.9, 1, 1.1]) {
    const { turnDegPerS, meeting, docking, stopped } = salvage(world, terrain, station, period, delivered)
    console.log(`| ${[period, turnDegPerS.toFixed(2), `${Math.round(delivered * 100)} %`, meeting.met ? meeting.minutes.toFixed(0) : 'never', (meeting.energyJ / 1e9).toFixed(2),
      stopped.settled ? stopped.minutes.toFixed(1) : 'never', (stopped.energyJ / 1e3).toFixed(0), stopped.worstWear.toFixed(0), docking?.met ? docking.minutes.toFixed(1) : 'never', docking && (docking.energyJ / 1e6).toFixed(1),
      `${(lowestM / 1e3).toFixed(2)} to ${(highestM / 1e3).toFixed(2)}`, (closestM / 1e3).toFixed(0)].join(' | ')} |`)
  }
}
