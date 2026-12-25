// From core/: node --experimental-strip-types test/ship-balance/station-report.mts
// Every visit to the station, with stations that turn at different rates and engines that deliver 90, 100 and 110 % of what the program asked for.
import { stationOf, stationPublication, visit, visitors } from './station.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
const rates = [0.5, stationPublication.spin.degreesPerS, 2, 3], guests = visitors(world, terrain)
console.log('| Turn °/s | Engines | From | Port | Meeting min | GJ | Lowest km | Docking min | MJ | Gap cm | mm/s | mrad/s | Undocking min | MJ |\n' + '| --- '.repeat(14) + '|')
for (const rate of rates) for (const delivered of [0.9, 1, 1.1]) for (const [index, { name, me: { program, ...me } }] of guests.entries()) {
  const station = stationOf(world, starter.radiusM, rate), port = stationPublication.ports[index % 4]!.id
  const { meeting, docking, errors, undocking } = visit(world, station, port, me, { delivered, stayS: index * 37 })
  console.log(`| ${[rate, `${Math.round(delivered * 100)} %`, name, port, meeting.done ? meeting.minutes.toFixed(0) : 'never', (meeting.energyJ / 1e9).toFixed(2), (meeting.lowestM / 1000).toFixed(0),
    docking?.done ? docking.minutes.toFixed(1) : 'never', docking && (docking.energyJ / 1e6).toFixed(1), errors && (errors.separationM * 100).toFixed(1), errors && (errors.relativeSpeedMps * 1000).toFixed(0),
    errors && (errors.relativeRotationRadS * 1000).toFixed(2), undocking?.done ? undocking.minutes.toFixed(1) : 'never', undocking && (undocking.energyJ / 1e6).toFixed(1)].join(' | ')} |`)
}
