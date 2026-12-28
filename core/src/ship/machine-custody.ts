import type { ClientSession, Db } from 'mongodb'
import type { CraftingStore } from '../crafting/craftingSources'
import { freshGearBench, type GearBench } from '../crafting/gear-bench'
import type { FabricatorState } from '../crafting/scoutFabricator'
import type { CountedFuelCustody } from '../power/countedCore'
import { releaseFlight, reserveFlight, type PowerLedger } from '../power/powerLedger'
import { OperationRejected } from '../simulation/critical-operations'
import { CharacterCustody, type CharacterBinding } from './character-custody'
import { cargoOf, grantedContainers, storedCargo, validateCountedCargo, type Cargo, type StoredCargo } from './item-custody'
import { requestMachines, SCANNER_PULSE_TICKS, stepShipMachines, validateShipMachines, type MachineGoods, type MachineRequest, type ShipMachines } from './machines'
import type { PodModule } from '../characters/run-persistence'
import { installedPod, type LivePod } from './live-pod'
import type { ScoutModules } from './scout-modules'
import type { UtilityLocker } from './utility-locker'
import { commitShipCustody, shipKey, verifyShipTick, type LiveTick, type Ship } from './ship-custody'

/** One ship's machines as its region owner runs them. */
export interface LiveMachines {
  readonly shipId: string
  /** Tick of the durable commit that this run continues, or null since provisioning. */
  readonly since: LiveTick | null
  readonly machines: ShipMachines
}

/** The machine part of a ship record. It holds the state at the last commit, not the progress made since. */
export type MachineShip = Ship<{
  readonly stores: Readonly<Record<string, CraftingStore>>
  readonly fabricator: FabricatorState
  /** Absent on ships provisioned before the live bench. */
  readonly bench?: GearBench
  readonly modules: ScoutModules
  /** Absent while its mount is empty. */
  readonly locker?: UtilityLocker
  readonly funding: { readonly power: PowerLedger; readonly fuel: CountedFuelCustody; readonly systemsWatts: number; readonly clock: LiveTick | null }
}>

/** What the player saw. Any other change to either side refuses the request. */
export interface MachineRevisions {
  readonly carriedRevision: number
  readonly shipRevision: number
}

type Pilot = Pick<CharacterBinding, 'regionId' | 'actorId'>

/** The ledger account that pays for a ship's own thrust. */
export const THRUST_ID = 'thrust'

const sameTick = (a: LiveTick | null, b: LiveTick | null) => a?.fence === b?.fence && a?.tick === b?.tick

/** The live record and the durable one no longer describe the same machines. No player request can cause this. */
class MachineCustodyConflict extends Error {}

export function committedMachines({ shipId, state: { funding, fabricator, modules, locker, bench = freshGearBench() } }: MachineShip, pod?: LivePod): LiveMachines {
  const { power, fuel, systemsWatts, clock } = funding
  return { shipId, since: clock && { fence: clock.fence, tick: clock.tick },
    machines: validateShipMachines({ power, fuel, systemsWatts, fabricator, bench, modules, scanner: { pulsed: false }, ...(pod && { pod }), ...(locker && { locker }) }) }
}

/** The ship record with its machines as they are at one tick. */
function recorded({ state: { locker: _, ...state } }: MachineShip, { power, fuel, fabricator, bench, modules, locker }: ShipMachines, clock: LiveTick): MachineShip['state'] {
  return { ...state, fabricator, bench, modules, ...(locker && { locker }), funding: { ...state.funding, power, fuel, clock } }
}

export const pulsesAt = (tick: bigint) => tick % BigInt(SCANNER_PULSE_TICKS) === 0n

/** Run machines for the live ticks after one tick, through another. Idle machines keep their identity. */
export function runMachines(live: LiveMachines, after: bigint, through: bigint): LiveMachines {
  let { machines } = live
  for (let tick = after + 1n; tick <= through; tick++) {
    const next = stepShipMachines(machines, live.shipId, pulsesAt(tick))
    if (next === machines) break
    machines = next
  }
  return machines === live.machines ? live : { ...live, machines }
}

/** Whether live machines continue the committed record of the same ship. */
export function continuesCommitted(live: LiveMachines | undefined, ship: Pick<MachineShip, 'shipId' | 'state'>) {
  if (!live || live.shipId !== ship.shipId || !sameTick(live.since, ship.state.funding.clock)) return false
  validateShipMachines(live.machines)
  return true
}

/** Settle machine requests and the live progress they build on inside the caller's fenced transaction. The caller
 * has already checked who is acting, their reach and their live session at the same tick. */
export function openMachineCustody(db: Db) {
  const characters = new CharacterCustody(db, validateCountedCargo)
  const ships = db.collection<MachineShip>('ship_custody')

  /** The pod has its own record, which other lifecycle rules change too. */
  async function commitPod({ pod }: ShipMachines, session: ClientSession) {
    if (!pod) return
    const { power, upgrade } = pod
    const { matchedCount } = await db.collection<PodModule>('stasis_pods').updateOne({ _id: power.podId, version: 1, status: { $ne: 'destroyed' } },
      { $set: { power, upgrade, status: power.durability ? 'functional' : 'disabled' } }, { session })
    if (!matchedCount) throw new MachineCustodyConflict('The pod of a live ship is gone')
  }

  const storedFor = (ship: MachineShip, actorId: string) => grantedContainers(ship, actorId).map(id => storedCargo(ship, id))

  /** Commit live machines after one change to their energy, and to what else the ship holds. A null revision accepts whatever is committed. */
  async function commitLive(regionId: string, live: LiveMachines, shipRevision: number | null, tick: LiveTick, session: ClientSession,
    change: (power: PowerLedger) => PowerLedger, refit: (ship: MachineShip) => MachineShip['state'] = ship => ship.state) {
    verifyShipTick(tick)
    const { shipId } = live
    const ship = await ships.findOne({ _id: shipKey(regionId, shipId), regionId, shipId }, { session })
    if (!ship || !continuesCommitted(live, ship)) throw new MachineCustodyConflict('Live machines do not continue the committed ship')
    if (shipRevision !== null && ship.revision !== shipRevision) throw Error('Stale flight request revision')
    const machines = { ...live.machines, power: change(live.machines.power) }
    const state = recorded({ ...ship, state: refit(ship) }, machines, tick)
    await commitPod(machines, session)
    const { revision } = await commitShipCustody(db, ship, state, session)
    return { ship: { ...ship, revision, state }, revision, live: { shipId, since: tick, machines } satisfies LiveMachines }
  }

  return {
    commit: commitLive,

    async settle(binding: CharacterBinding, live: LiveMachines, request: MachineRequest, observed: MachineRevisions,
      tick: LiveTick, session: ClientSession): Promise<{ carried: Cargo; stored: StoredCargo[]; live: LiveMachines; revision: number }> {
      verifyShipTick(tick)
      const { regionId, actorId } = binding
      const { shipId } = live
      const ship = await ships.findOne({ _id: shipKey(regionId, shipId), regionId, shipId }, { session })
      if (!ship?.craftingGrants.some(grant => grant.actorId === actorId)) throw Error('Ship machines are not authorized')
      if (!continuesCommitted(live, ship)) throw new MachineCustodyConflict('Live machines do not continue the committed ship')
      const carried = cargoOf(await characters.read(binding, session))
      if (carried.revision !== observed.carriedRevision || ship.revision !== observed.shipRevision) {
        throw Error('Stale machine request revision')
      }
      const containers = grantedContainers(ship, actorId)
      for (const id of containers) storedCargo(ship, id)
      const goods = { inventory: carried.inventory, machines: live.machines,
        stores: Object.fromEntries(containers.map(id => [id, ship.state.stores[id]!])) }
      let next: MachineGoods
      // Every record is valid here, so any error comes from what the player asked for.
      try { next = requestMachines(goods, request, shipId) }
      catch (error) { throw new OperationRejected((error as Error).message) }
      await characters.replace(binding, carried.revision, next.inventory, session)
      await commitPod(next.machines, session)
      const state = { ...recorded(ship, next.machines, tick), stores: { ...ship.state.stores, ...next.stores } }
      const { revision } = await commitShipCustody(db, ship, state, session)
      return { revision, carried: { ...carried, revision: carried.revision + 1, inventory: next.inventory },
        stored: storedFor({ ...ship, revision, state }, actorId),
        live: { shipId, since: tick, machines: next.machines } }
    },

    /** Set energy aside for one flight program of a character's ship. A program that starts by itself saw no revision. */
    async setAside({ regionId, actorId }: Pilot, live: LiveMachines, quanta: number, shipRevision: number | null, tick: LiveTick, session: ClientSession) {
      const { power } = live.machines
      // A program that follows another one replaces what that one still had.
      const released = releaseFlight(power, power.revision, THRUST_ID), { state: free } = released
      const reserved = reserveFlight(free, free.revision, THRUST_ID, quanta)
      const { ship, revision, live: next } = await commitLive(regionId, live, shipRevision, tick, session, () => {
        if (reserved.kind !== 'accepted') throw new OperationRejected('Not enough energy for this flight')
        return reserved.state
      })
      return { revision, live: next, stored: storedFor(ship, actorId) }
    },

    /** Return what is left of the energy that a cancelled program set aside, unless the ship still `needs` it. */
    async giveBack({ regionId, actorId }: Pilot, live: LiveMachines, shipRevision: number | null, needs: boolean, tick: LiveTick, session: ClientSession) {
      const { power } = live.machines
      const released = releaseFlight(power, power.revision, THRUST_ID)
      const { ship, revision, live: next } = await commitLive(regionId, live, shipRevision, tick, session, () => released.kind === 'accepted' && !needs ? released.state : power)
      return { revision, live: next, stored: storedFor(ship, actorId) }
    },

    /** Commit the live progress of a ship that is about to end, and return its last revision. */
    async record(regionId: string, live: LiveMachines, tick: LiveTick, session: ClientSession) {
      return (await commitLive(regionId, live, null, tick, session, power => power)).revision
    },
  }
}
