import type { ClientSession, Db } from 'mongodb'
import type { GearInstance } from '../crafting/equipment'
import { cmp, decode, ZERO } from '../crafting/exact'
import { depositGear, withdrawGear } from '../crafting/gear-custody'
import { allocatePowerTick, type PowerLedger } from '../power/powerLedger'
import { OperationRejected } from '../simulation/critical-operations'
import { SCOUT_MOUNTS, STABILIZER } from '../stabilization/scout-units'
import type { CharacterBinding } from './character-custody'
import { grantedContainers, storedCargo, validateCountedCargo, type StoredCargo } from './item-custody'
import type { LiveMachines, MachineShip, openMachineCustody } from './machine-custody'
import { commitShipCustody, shipKey, type LiveTick } from './ship-custody'
import type { Wreck } from '../wrecks/terminal-conversion'

/** A stabilizer on the hull of a ship or wreck. The record of that hull holds it until someone takes it off. */
export interface MountedStabilizer {
  readonly gear: GearInstance
  readonly mount: string
  /** The ship that sent it, which powers and controls it. */
  readonly originId: string
}
/** The same unit while Core runs it. Only the wear is newer than the record. */
export interface LiveStabilizer {
  readonly id: string
  readonly mount: string
  readonly originId: string
  readonly remaining: string
}

export type StabilizedShip = MachineShip & { readonly state: { readonly stabilizers?: readonly MountedStabilizer[] } }
export const liveStabilizers = (stabilizers: readonly MountedStabilizer[] = []): readonly LiveStabilizer[] =>
  stabilizers.map(({ gear: { id, remaining }, mount, originId }) => ({ id, mount, originId, remaining }))

type Pilot = Pick<CharacterBinding, 'regionId' | 'actorId'>
interface Moved {
  readonly live: LiveMachines
  readonly revision: number
  readonly stored: readonly StoredCargo[]
  /** What the hull carries now. */
  readonly hull: readonly LiveStabilizer[]
}

/** Move stabilizers between a ship's storage and a hull, inside the caller's fenced transaction. The caller has already checked
 * who is acting, both ships, their distance and their consent at the same tick. */
export function openStabilizerCustody(db: Db, machinery: Pick<ReturnType<typeof openMachineCustody>, 'commit'>) {
  const ships = db.collection<StabilizedShip>('ship_custody')
  const wrecks = db.collection<Pick<Wreck, '_id' | 'version' | 'regionId' | 'stabilizers' | 'expiry'>>('wreck_custody')

  /** The units on the hull of another ship or of a wreck, and how to change them. A ship also shows what its storage holds. */
  async function read(regionId: string, hullId: string, wreck: boolean, session: ClientSession) {
    if (wreck) {
      const target = { _id: hullId, version: 1, regionId, expiry: { $exists: false } } as const, found = await wrecks.findOne(target, { session })
      if (!found) throw Error('Wreck is unavailable')
      return { stabilizers: found.stabilizers, async keep(stabilizers: readonly MountedStabilizer[]): Promise<readonly StoredCargo[]> {
        const changed = await wrecks.updateOne(target, stabilizers.length ? { $set: { stabilizers } } : { $unset: { stabilizers: '' } }, { session })
        if (changed.matchedCount !== 1) throw Error('Wreck custody changed')
        return []
      } }
    }
    const ship = await ships.findOne({ _id: shipKey(regionId, hullId), regionId, shipId: hullId }, { session })
    if (!ship) throw Error('Ship is unavailable')
    return { stabilizers: ship.state.stabilizers, async keep(stabilizers: readonly MountedStabilizer[]) {
      const state = withHull(ship.state, stabilizers)
      return contentsOf({ ...ship, state, revision: (await commitShipCustody(db, ship, state, session)).revision })
    } }
  }
  /** Everything that whoever uses a ship's storage sees of it. */
  const contentsOf = (ship: StabilizedShip) => grantedContainers(ship, ship.craftingGrants[0]?.actorId ?? '').map(id => storedCargo(ship, id))
  const withHull = ({ stabilizers: _, ...state }: StabilizedShip['state'], stabilizers: readonly MountedStabilizer[]): StabilizedShip['state'] =>
    ({ ...state, ...(stabilizers.length && { stabilizers }) })

  /** Keep the wear that every unit on this hull had in the live world. */
  const worn = ({ stabilizers = [] }: { readonly stabilizers?: readonly MountedStabilizer[] | undefined }, hull: readonly LiveStabilizer[]) => stabilizers.map(unit => {
    const live = hull.find(({ id }) => id === unit.gear.id)
    if (!live) throw Error('Live stabilizers do not continue the committed hull')
    return { ...unit, gear: { ...unit.gear, remaining: live.remaining } }
  })

  function funded(power: PowerLedger) {
    const { state, spentQ } = allocatePowerTick(power, power.revision,
      [{ consumerId: 'stabilizer-deploy', eligibility: 'ordinary', priority: 2, watts: STABILIZER.deployJ * 60, shortage: 'pause' }], { maxWatts: 0, availableQ: 0 })
    if (!spentQ) throw new OperationRejected('Not enough energy to send a stabilizer')
    return state
  }

  return {
    /** Send one stored unit to a free mount of another ship or of a wreck. */
    async send({ regionId, actorId }: Pilot, live: LiveMachines, { hullId, wreck, gearId, mount, shipRevision }:
      { readonly hullId: string; readonly wreck: boolean; readonly gearId: string; readonly mount: string; readonly shipRevision: number }, hull: readonly LiveStabilizer[],
      tick: LiveTick, session: ClientSession): Promise<Moved> {
      if (hullId === live.shipId || !Object.hasOwn(SCOUT_MOUNTS, mount)) throw Error('A stabilizer has no such place')
      const target = await read(regionId, hullId, wreck, session), mounted = worn(target, hull)
      if (mounted.some(unit => unit.mount === mount)) throw Error('This place on the hull is taken')
      let sent: GearInstance | undefined
      const { ship, revision, live: next } = await machinery.commit(regionId, live, shipRevision, tick, session, funded, ship => {
        for (const id of grantedContainers(ship, actorId)) {
          const { inventory } = storedCargo(ship, id)
          if (!inventory.equipment?.instances.some(gear => gear.id === gearId && gear.location.kind === 'inventory')) continue
          const { gear: [gear], inventory: { equipment } } = withdrawGear(inventory, gearId)
          if (gear!.definitionId !== STABILIZER.definitionId || cmp(decode(gear!.remaining), ZERO) === 0) break
          sent = gear
          return { ...ship.state, stores: { ...ship.state.stores, [id]: { ...ship.state.stores[id]!, equipment: equipment! } } }
        }
        throw new OperationRejected('No working stabilizer is stored aboard')
      })
      const fitted = [...mounted, { gear: sent!, mount, originId: live.shipId }]
      return { live: next, revision, stored: [...contentsOf(ship), ...await target.keep(fitted)], hull: liveStabilizers(fitted) }
    },

    /** Take one unit off a hull into the acting character's own ship. A wreck has no owner, so what someone left there is anybody's. */
    async take({ regionId, actorId }: Pilot, live: LiveMachines, { hullId, wreck, gearId, shipRevision }:
      { readonly hullId: string; readonly wreck: boolean; readonly gearId: string; readonly shipRevision: number }, hull: readonly LiveStabilizer[],
      tick: LiveTick, session: ClientSession): Promise<Moved> {
      const own = hullId === live.shipId, target = await read(regionId, hullId, wreck, session), mounted = worn(target, hull)
      const taken = mounted.find(({ gear }) => gear.id === gearId), left = mounted.filter(unit => unit !== taken)
      if (!taken || !own && !wreck && taken.originId !== live.shipId) throw Error('No such stabilizer is within reach')
      const { ship, revision, live: next } = await machinery.commit(regionId, live, shipRevision, tick, session, power => power, ship => {
        for (const id of grantedContainers(ship, actorId)) {
          const stored = storedCargo(ship, id), inventory = depositGear(stored.inventory, [taken.gear])
          try { validateCountedCargo(inventory) } catch { continue }
          const state = { ...ship.state, stores: { ...ship.state.stores, [id]: { ...ship.state.stores[id]!, equipment: inventory.equipment! } } }
          return own ? withHull(state, left) : state
        }
        throw new OperationRejected('There is no room for it in the storage')
      })
      if (own) return { live: next, revision, stored: contentsOf(ship), hull: liveStabilizers(left) }
      return { live: next, revision, stored: [...contentsOf(ship), ...await target.keep(left)], hull: liveStabilizers(left) }
    },
  }
}
