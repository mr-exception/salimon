import { usualAft } from '../flight/meeting'
import type { Turning } from '../flight/spin'
import type { LiveStabilizer } from '../ship/stabilizer-custody'
import { isSteady, mountAt, stabilize, STABILIZER, type StabilizerProgram } from '../stabilization/scout-units'
import type { Station } from '../world/station'
import { length, sub } from '../world/vector'
import { cmp, decode, ZERO } from '../crafting/exact'
import { hullsOf, inWorld, withHulls, type ActCommand, type LandedShip, type OnlineState, type World } from './region-state'

type Ships = World['ships']
type Work = NonNullable<LandedShip['stabilizing']>

const works = ({ remaining }: LiveStabilizer) => cmp(decode(remaining), ZERO) > 0
const hullOf = ({ flight }: LandedShip): Turning => ({ heading: flight!.heading, aft: flight!.aft ?? usualAft(flight!.heading), spin: flight!.spin ?? [0, 0, 0] })

const programs: Readonly<Partial<Record<ActCommand['action'], StabilizerProgram>>> = {
  'stabilizers-stop': 'stop', 'stabilizers-match': 'match', 'stabilizers-align': 'align', 'stabilizers-maintain': 'maintain' }

export const isStabilizerAction = (action: ActCommand['action']) => action.includes('stabilizers')

/** The hull that a ship waits beside, while it circles the planet alone. Nothing else can hold stabilizers. */
export function besideShip(ships: Ships, originId: string) {
  const program = ships[originId]?.flight?.program
  const hull = program?.kind === 'meeting' && program.stage === 'hold' && program.port === undefined ? ships[program.targetId] : undefined
  const flight = hull?.flight
  return hull && flight?.orbiting && !flight.program && !flight.down && flight.docked === undefined && !flight.moored ? hull : undefined
}

/** Whether a ship is close enough to power, send or fetch a unit at one mount. */
export function reachesMount(origin: LandedShip, hull: LandedShip, mount: string) {
  return !!origin.flight && !!hull.flight && length(sub(mountAt(hull.flight.motion.positionM, hullOf(hull), mount), origin.flight.motion.positionM)) <= STABILIZER.rangeM
}

/** The ships that an outcome of one ship has to be recovered with: energy that a unit used here turned a hull there.
 * That stays so after the work ended, because the newest checkpoint can still be from before. */
export function linkedShips(ships: Ships, shipId: string): readonly LandedShip[] {
  const turns = (originId: string, hull: LandedShip) => ships[originId]?.stabilizing?.hullId === hull.shipId ||
    besideShip(ships, originId) === hull && !!hull.units?.some(unit => unit.originId === originId)
  const own = ships[shipId]
  return own ? Object.values(ships).filter(other => other !== own && (turns(shipId, other) || turns(other.shipId, own))) : []
}

/** Turn ships with the stabilizers on their hulls. Units only work while Core runs and while no outcome is pending, so that
 * every outcome holds exactly the energy, wear and turn of its tick. Meanwhile the hull keeps turning freely. */
export function openStabilizing(station: Station | null) {
  /** The station turns at a constant rate. Without one, hulls come to rest instead of turning along. */
  const turn = station?.poseAt(0).spin ?? [0, 0, 0]

  /** The hull and working units of a program, or nothing once any of its conditions ended. */
  function target(ships: Ships, originId: string, { hullId }: Pick<Work, 'hullId'>) {
    const origin = ships[originId], hull = besideShip(ships, originId)
    if (!origin || hull?.shipId !== hullId || hull.stabilizers !== 'allowed') return
    const units = (hull.units ?? []).filter(unit => unit.originId === originId && works(unit) && reachesMount(origin, hull, unit.mount))
    return units.length ? { origin, hull, units } : undefined
  }

  const without = ({ stabilizing, ...ship }: LandedShip): LandedShip => ship
  function turned(hull: LandedShip, { heading, aft, spin }: Turning, steady: boolean): LandedShip {
    const { spin: _, ...flight } = hull.flight!
    return { ...hull, flight: { ...flight, heading, aft, ...(!steady && { spin }) } }
  }

  return {
    /** One live tick, after every ship flew. `before` is the world that they flew from. */
    step(before: OnlineState, state: OnlineState, tick: string, pending: boolean): OnlineState {
      const hulls = hullsOf(state), flown = hullsOf(before)
      let ships = hulls, { machines } = state
      for (const { shipId, stabilizing } of Object.values(state.ships)) {
        if (!stabilizing) continue
        const found = target(ships, shipId, stabilizing), live = machines[shipId], was = flown[stabilizing.hullId]
        if (!found || !live) { ships = { ...ships, [shipId]: without(ships[shipId]!) }; continue }
        const { origin, hull } = found
        // A ship that an outcome just placed catches up first.
        if (pending || !was?.flight || BigInt(hull.flight!.tick) !== BigInt(was.flight.tick) + 1n) continue
        const { program } = stabilizing
        const next = stabilize({ hull: hullOf(was), massKg: hull.flight!.motion.massKg, units: found.units, program, like: hullOf(origin), turn,
          power: live.machines.power, tick })
        const worn = new Map(next.units.map(unit => [unit.id, unit.remaining])), ended = next.status === 'interrupted' || next.status === 'settled'
        const steady = program === 'stop' && ended && isSteady(next.hull.spin)
        ships = { ...ships, [hull.shipId]: { ...turned(hull, next.hull, steady), units: hull.units!.map(unit => ({ ...unit, remaining: worn.get(unit.id) ?? unit.remaining })) } }
        machines = { ...machines, [shipId]: { ...live, machines: { ...live.machines, power: next.power } } }
        // A ship that points the right way still has to come to rest there.
        if (next.status === 'settled' && program === 'align') ships = { ...ships, [shipId]: { ...origin, stabilizing: { ...stabilizing, program: 'stop' } } }
        else if (ended && program !== 'maintain' || next.status === 'interrupted') ships = { ...ships, [shipId]: without(origin) }
      }
      return ships === hulls ? state : { ...withHulls(state, ships), machines }
    },

    /** The seated owner allows units on the own hull, or runs those on the ship beside. */
    act(state: OnlineState, fence: number, { connectionId, action, targetId }: ActCommand): OnlineState | null {
      const avatar = Object.values(state.avatars).find(entry => inWorld(entry, fence) && !entry.grace && entry.connectionId === connectionId)
      const own = avatar?.ownedShipId === undefined ? undefined : state.ships[avatar.ownedShipId]
      if (!own || !avatar!.seated || avatar!.frame.supportId !== own.shipId || own.shipId + ':cockpit' !== targetId) return null
      const change = (ship: LandedShip): OnlineState => ({ ...state, ships: { ...state.ships, [own.shipId]: ship } })
      if (action === 'allow-stabilizers') return change({ ...own, stabilizers: 'allowed' })
      if (action === 'refuse-stabilizers') {
        // The next tick already finds no consent, so every unit on this hull stops at once.
        const { stabilizers, ...ship } = own
        return change(ship)
      }
      if (action === 'stabilizers-idle') return change(without(own))
      const program = programs[action], hulls = hullsOf(state), hull = besideShip(hulls, own.shipId)
      if (!program || !hull || !target(hulls, own.shipId, { hullId: hull.shipId })) return null
      // Two pilots cannot turn one hull at the same time.
      if (Object.values(state.ships).some(({ shipId, stabilizing }) => shipId !== own.shipId && stabilizing?.hullId === hull.shipId)) return null
      return change({ ...own, stabilizing: { hullId: hull.shipId, program } })
    },
  }
}

/** What a pilot is told about the stabilizers on a hull. */
export function unitViews(units: readonly LiveStabilizer[] | undefined, shipId: string) {
  return (units ?? []).map(({ id, mount, originId, remaining }) => ({ id, mount, remaining, own: originId === shipId }))
}
