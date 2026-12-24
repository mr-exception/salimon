// From core/: node --experimental-strip-types test/ship-balance/sites-report.mts [landing|hazards|scanner]
// Prints the figures behind the approved values for #1280. Without an argument it prints every section.
import { crossingDays, detailShares, directions, flyTo, fromZone, hullReachM, landsFromSlowerOrbit, outing, pad, parkedDays, scannerWatts, siteProposal,
  temperatureC, temperatureHpPerS } from './sites.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const { terrain } = await openStarterSource(), starter = await openStarterWorld()
const world = { ...starter, muM3PerS2: starter.mu }
const { landing, climate, scanner } = siteProposal
const f = (value: number | undefined, digits = 1) => value === undefined ? '-' : value.toFixed(digits)
const table = (title: string, head: string[], rows: (string | number)[][]) =>
  console.log([`\n## ${title}\n`, `| ${head.join(' | ')} |`, `|${' --- |'.repeat(head.length)}`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n'))
const only = process.argv[2]
const section = (name: string, print: () => void) => { if (!only || only === name) print() }

section('landing', () => {
  const pads = directions(20_000).filter(direction => Math.acos(direction[1]) * terrain.radiusM > landing.starterZoneRadiusM)
    .map(direction => pad(terrain, direction))
  console.log(`Hull and apron reach ${f(hullReachM, 2)} m from the centre. ${pads.length} pads outside the starting zone:`,
    `steepest ${f(Math.max(...pads.map(({ slopeDeg }) => slopeDeg)), 2)} degrees, largest bump ${f(Math.max(...pads.map(({ bumpM }) => bumpM)), 3)} m`)
  table('Ground around the starting zone that is too steep', ['Slope limit', 'From m', 'To m'], [3, 5, 8, 12, 20, 32].map(limit => {
    const steep = Array.from({ length: 311 }, (_, i) => 80 + 2 * i).filter(metres =>
      Array.from({ length: 16 }, (_, i) => i * Math.PI / 8).some(bearing => pad(terrain, fromZone(terrain, metres, bearing)).slopeDeg > limit))
    return [`${limit} degrees`, Math.min(...steep), Math.max(...steep)]
  }))
  const targets = directions(20)
  for (const delivered of [1, 0.9, 1.1]) {
    const trips = targets.map(direction => flyTo(world, terrain, direction, delivered))
    const most = (value: (trip: typeof trips[number]) => number) => Math.max(...trips.map(value))
    console.log(`\nThrust ${delivered}: ${trips.filter(({ kind }) => kind === 'landed').length} of ${trips.length} landed;`,
      `at most ${f(most(trip => trip.thrustJ) / 1e9, 2)} GJ (orbit turn ${f(most(trip => trip.planeJ) / 1e9, 2)}), ${f(most(trip => trip.totalS) / 60, 0)} min,`,
      `${f(most(trip => trip.touchdownMps), 2)} m/s, ${f(most(trip => trip.missM) * 100)} cm off, never closer than ${f(-most(trip => -trip.clearanceM), 0)} m to other ground`)
  }
  table('Today\'s landing program from an orbit that is a little too slow', ['Slower by m/s', 'Lands'],
    [0, 0.2, 0.5, 1, 2, 5].map(mps => [mps, landsFromSlowerOrbit(world, terrain, mps) ? 'yes' : 'no, it crashes']))
})

section('hazards', () => {
  const spread = directions(20_000)
  table('Share of the planet where one temperature module keeps out all of the cold', ['Coldest', 'Tier 1', 'Tier 2', 'Tier 3', 'Two tier 3'],
    [-36, climate.coldestC, -116, -176].map(coldest => {
      const rates = spread.map(direction => temperatureHpPerS(temperatureC(direction, coldest)))
      return [`${coldest} C`, ...[2, 5, 10, 20].map(protection => `${f(rates.filter(rate => rate <= protection).length / rates.length * 100, 0)}%`)]
    }))
  const any = Array.from({ length: 361 }, (_, i) => temperatureHpPerS(i - 180))
  console.log('\nThe browser playtest rule draws any of -180 to 180 C:', [2, 5, 10].map(limit => `${f(any.filter(rate => rate <= limit).length / 3.61, 0)}%`).join(', '))
  const gear: Record<string, string[]> = { none: [], 'starting suit': ['temperature:t1'], '+ radiation T1': ['temperature:t1', 'radiation:t1'],
    'T2 + radiation T1': ['temperature:t2', 'radiation:t1'], 'T3 + radiation T1': ['temperature:t3', 'radiation:t1'] }
  for (const radiation of [climate.radiationHpPerS, 2, 3]) {
    table(`Radiation ${radiation} HP/s: seconds until the first module breaks / first damage / death`, ['Outside', ...Object.keys(gear)],
      [24, 14, 4, -26, -76].map(temperature => [`${temperature} C`, ...Object.values(gear).map(modules => {
        const end = outing({ temperatureC: temperature, radiation, poison: climate.toxicityHpPerS }, modules.map(id => `module:${id}`))
        return [end.brokenS, end.hurtS, end.deadS].map(value => f(value, 0)).join(' / ')
      })]))
  }
})

section('scanner', () => {
  table('Scanner draw', ['W', 'Next planet, closest: days', 'Farthest: days', 'Parked on the starting charge: days', 'On a full tank'],
    [0, scannerWatts, 1_000, 2_000, 3_000].map(watts =>
      [watts, f(crossingDays(watts)), f(crossingDays(watts, 4.27e11)), f(parkedDays(45e9, watts), 0), f(parkedDays(60e9, watts), 0)]))
  table('Detail range', ['km', 'Planet covered by one orbit', 'By a parked ship'], [500, scanner.detailM / 1e3, 1500, 2000, 3000].map(km => {
    const { lap, ground } = detailShares(terrain.radiusM, km * 1e3)
    return [km, `${f(lap * 100, 0)}%`, `${f(ground * 100, 0)}%`]
  }))
})
