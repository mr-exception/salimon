// From core/: node --experimental-strip-types test/ship-balance/report.mts [flights|thrust|safety|fuel]
// Without an argument it prints every section.
import { roundTrip, candidate, type Candidate } from './simulation.mts'
import { awakeFor, cheapestTrip, crossing, forecastJ, isSafe, podSurvivesTenDays, refuel, robustTrip, siteFuelJ } from './study.mts'
import { cohortWorlds, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld()
const worlds = [starter, ...cohortWorlds]
const f = (value: number, digits = 2) => value.toFixed(digits)
const table = (title: string, head: string[], rows: (string | number)[][]) =>
  console.log([`\n## ${title}\n`, `| ${head.join(' | ')} |`, `|${' --- |'.repeat(head.length)}`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n'))

const only = process.argv[2]
const section = (name: string, print: () => void) => { if (!only || only === name) print() }
const best = new Map(worlds.map(world => [world.id, only === 'thrust' || (only === 'fuel' && world !== starter) ? undefined : robustTrip(world, candidate)]))
section('flights', () => table('Round trip to a 100 km orbit and back, proposed ship', ['World', 'g', 'Up GJ', 'Down GJ', 'Burn s', 'Whole trip min', 'Peak MW', 'Peak m/s2', 'Touchdown m/s'],
  worlds.map(world => {
    const found = best.get(world.id)
    if (!found) return [world.id, f(world.gravityMps2), 'no safe flight', '', '', '', '', '', '']
    const { trip } = found
    return [world.id, f(world.gravityMps2), f(trip.takeoffJ / 1e9, 3), f(trip.landingJ / 1e9, 3), f(trip.takeoffS, 0), f(trip.totalS / 60, 0),
      f(trip.peakW / 1e6), f(trip.peakMps2, 1), f(trip.touchdownMps)]
  })))

const heaviest = worlds.at(-1)!
const variants = (change: Partial<Candidate>): Candidate => ({ ...candidate, ...change })
section('thrust', () => table('Thrust: worlds with a safe undisturbed round trip (of 15)', ['Ahead/Reverse MW', '100 t ship', '200 t ship', '400 t ship', 'Full-power tick m/s', 'Stop from starter orbit speed'],
  [[2, 1], [5, 2.5], [10, 5], [20, 10], [50, 25], [100, 50]].map(([ahead, reverse]) => {
    const ship = (dryMassKg: number) => variants({ dryMassKg, aheadW: ahead! * 1e6, reverseW: reverse! * 1e6 })
    const count = (mass: number) => worlds.filter(world => cheapestTrip(world, ship(mass), { stepS: 1 / 2 }, [300, 400, 500, 700, 900])).length
    const speed = Math.sqrt(starter.mu / (starter.radiusM + 1e5)), brake = reverse! * 1e6 / 1e5
    return [`${ahead}/${reverse}`, count(1e5), count(2e5), count(4e5), f(ahead! * 1e6 / 1e5 / 60), `${f(speed / brake, 0)} s, ${f(speed ** 2 / 2 / brake / 1e3, 0)} km`]
  })))

section('flights', () => table('Orbit height on the starting planet', ['Height km', 'Round trip GJ', 'Orbit min'], [20, 50, 100, 200].map(km => {
  const found = cheapestTrip(starter, variants({ orbitAltitudeM: km * 1e3 }))
  return [km, found ? f(found.trip.thrustJ / 1e9, 3) : 'none', f(2 * Math.PI * Math.sqrt((starter.radiusM + km * 1e3) ** 3 / starter.mu) / 60, 0)]
})))

section('safety', () => table('Five percent errors in mass and thrust', ['World', 'Safe', 'Worst energy vs quote', 'Worst touchdown m/s', 'Worst miss m'], worlds.map(world => {
  const found = best.get(world.id)
  if (!found) return [world.id, 'n/a', '', '', '']
  const trips = found.disturbed
  return [world.id, `${trips.filter(({ trip }) => isSafe(trip, candidate)).length}/9`, f(Math.max(...trips.map(({ trip }) => trip.thrustJ)) / found.trip.thrustJ, 3),
    f(Math.max(...trips.map(({ trip }) => trip.touchdownMps))), f(Math.max(...trips.map(({ trip }) => trip.siteErrorM)))]
})))

section('safety', () => {
  console.log('\nEmergency reserve / landing on the heaviest world:', f(candidate.emergencyReserveJ / best.get(heaviest.id)!.trip.landingJ))
  const home = best.get(starter.id)!
  const cuts = Array.from({ length: Math.floor(home.trip.takeoffS + home.trip.landingS) }, (_, second) =>
    ({ second, trip: roundTrip(starter, candidate, { ascentS: home.ascentS, cutAtPoweredS: second + 0.5 }) })).filter(({ trip }) => trip.cut)
  const band = (from: number, to: number) => cuts.filter(({ trip }) => trip.contact && trip.touchdownMps > from && trip.touchdownMps <= to).length
  table('Thrust lost at each second of the starting-planet trip, nobody reacts', ['Seconds tested', 'Never hits', '<=5 m/s', '5-20', '20-100', '>100'],
    [[cuts.length, cuts.filter(({ trip }) => !trip.contact).length, band(0, 5), band(5, 20), band(20, 100), band(100, Infinity)]])
})

section('fuel', () => {
  const home = best.get(starter.id)!
  table('Fuel yield (mineral/biomass per item)', ['Yield', 'One site GJ', 'Local trips per site', 'Biomass for a full tank', 'Mineral for a full tank', 'Minutes to fill', 'Seconds a loaded queue lasts'],
    [[0.5, 1], [50, 100], [250, 500], [500, 1000], [1000, 2000]].map(([mineral, biomass]) => {
      const ship = variants({ fuelJ: { mineral: mineral! * 1e6, biomass: biomass! * 1e6 } })
      const site = siteFuelJ(ship), tank = [ship.capacityJ / ship.fuelJ.biomass, ship.capacityJ / ship.fuelJ.mineral]
      const run = biomass! >= 100 ? refuel(ship, 'biomass') : undefined
      return [`${mineral}/${biomass} MJ`, f(site / 1e9), f(site / home.trip.thrustJ, 1), tank[0]!, tank[1]!, run ? f(run.seconds / 60, 0) : 'queue starves', f(5 * ship.fuelJ.biomass / ship.generationW)]
    }))

  const spendable = forecastJ(candidate) - home.trip.thrustJ
  table('Next planet (3.0e11 m at closest, 4.3e11 m at farthest) on one full tank', ['Ship systems kW', 'Closest', 'Farthest', 'Landed: days from full to reserve'], [110, 20, 10, 5, 2].map(kw => {
    const ship = variants({ shipSystemsW: kw * 1e3 })
    const show = (distance: number) => { const trip = crossing(ship, distance, spendable); return trip ? `${f(trip.days, 0)} days at ${f(trip.cruiseMps / 1e3, 0)} km/s` : 'out of reach' }
    return [kw, show(3.0e11), show(4.27e11), f((candidate.capacityJ - candidate.emergencyReserveJ) / (kw * 1e3) / 86_400, 0)]
  }))

  console.log('\nPod sustained ten days by a full tank alone:', podSurvivesTenDays(candidate))
  console.log('Awake through one starting-planet round trip:', JSON.stringify(awakeFor(home.trip.totalS)))
  console.log('Round trips on the starting charge:', Math.floor((candidate.initialJ - candidate.emergencyReserveJ - home.trip.thrustJ * candidate.quoteMargin) / (home.trip.thrustJ + home.trip.systemsJ)),
    '; on a full tank:', Math.floor((candidate.capacityJ - candidate.emergencyReserveJ - home.trip.thrustJ * candidate.quoteMargin) / (home.trip.thrustJ + home.trip.systemsJ)))
  const live = roundTrip(starter, candidate, { ascentS: home.ascentS, stepS: 1 / 60 })
  console.log('60 Hz check: ', f(live.thrustJ / 1e9, 4), 'GJ vs', f(home.trip.thrustJ / 1e9, 4), 'touchdown', f(live.touchdownMps))
})
