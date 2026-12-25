// From core/: node --experimental-strip-types test/ship-balance/meeting-report.mts
// Every pair of orbits, with engines that deliver 90, 100 and 110 % of what the program asked for.
import { meetAndDock, orbitPairs } from './meeting.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
console.log('| Orbits | Engines | Meeting min | GJ | Closest m | Lowest km | Docking s | MJ |\n' + '| --- '.repeat(8) + '|')
for (const { name, me, target } of orbitPairs(world, terrain)) for (const delivered of [0.9, 1, 1.1]) {
  const { meeting, docking } = meetAndDock(world, me, target, delivered)
  console.log(`| ${[name, `${delivered * 100} %`, meeting.met ? meeting.minutes.toFixed(0) : 'never met', (meeting.energyJ / 1e9).toFixed(2), meeting.closestM.toFixed(0),
    (meeting.lowestM / 1000).toFixed(0), docking?.met ? (docking.minutes * 60).toFixed(0) : 'never docked', docking ? (docking.energyJ / 1e6).toFixed(1) : ''].join(' | ')} |`)
}
