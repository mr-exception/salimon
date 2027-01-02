import { randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { lockGameplaySession } from '../accounts/gameplay-session'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { freshEquipment, type EquipmentState } from '../crafting/equipment'
import { freshGearBench, type GearBench } from '../crafting/gear-bench'
import { resourceInventoryUsage, startingResourceInventory, type ResourceInventory } from '../crafting/resourceInventory'
import { freshFabricator } from '../crafting/scoutFabricator'
import { emptyCoreFuelQueue, encodeCoreFuelQueue } from '../power/coreFuelQueue'
import { SCOUT_FUEL_CATALOG_VERSION } from '../power/scoutFuelCatalog'
import { allocatePowerTick, validatePowerLedger } from '../power/powerLedger'
import type { FabricatorCustody } from '../ship/fabricator-boundary'
import { freshScoutModules, type ScoutModules } from '../ship/scout-modules'
import { nonnegative, shipKey, type LiveTick, type Ship } from '../ship/ship-custody'
import type { StarterCore } from '../ship/starter-refit'
import { forecastPodSurvival, podPowerRequests, startPodPower, TEN_DAY_TICKS, type PodRating } from './pod-power'
import { requireLifecycleIds, requireLifecyclePlanetId, RunPersistence, type LifecycleAuthority,
  type LifecycleFrame } from './run-persistence'

interface StarterSupply {
  readonly id: string
  readonly characterItems: Readonly<Record<string, number>>
  readonly cargoItems: Readonly<Record<string, number>>
  readonly cargoCapacityGrams: number
  readonly cargoCapacitySlots: number
  readonly core: StarterCore
  readonly pod: PodRating
}

export type StarterManifest = StarterSupply & (
  { readonly version: 1; readonly startingPlanetId: string } |
  { readonly version: 2; readonly startingPlanetIds: readonly string[] }
)

export interface StarterAllocation {
  readonly version: 1
  /** One collision-free place in the canonical starting world, supplied by B3. */
  readonly siteId: string
  readonly proofId: string
  readonly landedScout: LifecycleFrame
  readonly exteriorAvatar: LifecycleFrame
  readonly supportedPod: LifecycleFrame
}

export interface ProvisioningAdmission {
  readonly accountId: string
  readonly sessionId: string
  readonly actorId: string
  readonly regionId: string
  readonly tick: LiveTick
}

export interface ProvisioningPorts extends LifecycleAuthority {
  /**
   * Resolve a verified B1 session and current owner context. The caller supplies only the operation ID
   * to the resulting service. B6 owns transport/admission and revalidation through authorize().
   */
  readonly allocate: (context: ProvisioningAdmission, shipId: string, session: ClientSession) => Promise<StarterAllocation | null>
  // Confirm the allocated hull support, exterior clearance and accessible pod mount together.
  readonly verifyAllocation: (site: StarterAllocation, context: ProvisioningAdmission, shipId: string,
    session: ClientSession) => Promise<boolean>
  /** Record in the same transaction that the run has this place for good. */
  readonly claimed?: (site: StarterAllocation, run: { readonly runId: string; readonly shipId: string }, session: ClientSession) => Promise<void>
}

interface StarterScoutState extends FabricatorCustody {
  readonly bench: GearBench
  readonly modules: ScoutModules
  readonly starter: { readonly version: 1; readonly manifestId: string; readonly siteId: string; readonly proofId: string;
    readonly runId: string; readonly podId: string; readonly landed: LifecycleFrame }
}

/** Why no run began: every site of the region is taken or cannot be used now. */
export const noStartingSite = 'Canonical starting site unavailable'

export const canonicalStarterSiteKey = (planetId: string, siteId: string) => shipKey('canonical', planetId, siteId)

export function validateCarriedStock(stock: Readonly<ResourceInventory>) {
  if (Object.keys(stock.quantities).length) throw Error('Run provisioning requires counted stock')
  return resourceInventoryUsage(stock, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
}

function validateItems(items: unknown): asserts items is StarterManifest['cargoItems'] {
  if (!items || typeof items !== 'object' || Array.isArray(items) ||
      Object.getPrototypeOf(items) !== Object.prototype) throw Error('Invalid starter inventory manifest')
}

function starterEquipment(runId: string): EquipmentState {
  const equipment = freshEquipment()
  const key = (id: string) => id + '-' + runId
  return { ...equipment, instances: equipment.instances.map(item => ({ ...item, id: key(item.id),
    location: item.location.kind === 'installed' ? { ...item.location, suitId: key(item.location.suitId) } : item.location })) }
}

export function openStarterProvisioning(db: Db, supplied: StarterManifest, ports: ProvisioningPorts, clock: Clock = utcClock) {
  const manifest = structuredClone(supplied)
  if ((manifest.version !== 1 && manifest.version !== 2) || !nonnegative(manifest.core.maxWatts) || !manifest.core.maxWatts ||
      !nonnegative(manifest.core.systemsWatts) ||
      manifest.core.power.revision !== 0 || manifest.core.power.reservations.length) throw Error('Invalid starter manifest')
  const planets = manifest.version === 1 ? [manifest.startingPlanetId] : manifest.startingPlanetIds
  if (!Array.isArray(planets) || !planets.length || new Set(planets).size !== planets.length) {
    throw Error('Invalid starter manifest planets')
  }
  requireLifecycleIds(manifest.id)
  for (const planet of planets) requireLifecyclePlanetId(planet)
  validateItems(manifest.characterItems)
  validateItems(manifest.cargoItems)
  validatePowerLedger(manifest.core.power)
  const cargo: ResourceInventory = { capacityGrams: manifest.cargoCapacityGrams, capacitySlots: manifest.cargoCapacitySlots,
    items: manifest.cargoItems, quantities: {} }
  validateCarriedStock({ ...startingResourceInventory(), items: manifest.characterItems })
  validateCarriedStock(cargo)
  const testPod = startPodPower('starter', manifest.pod)
  const requests = podPowerRequests([{ pod: testPod, occupant: { runId: 'qualification', presence: 'online' } }])
  const draw = allocatePowerTick(manifest.core.power, 0, requests, { maxWatts: 0, availableQ: 0 })
  if (draw.grants[0]?.fundedQ !== manifest.pod.watts || testPod.durability <= manifest.pod.wearPerTick) {
    throw Error('Starter pod cannot be funded by the starter manifest')
  }
  if (manifest.version === 2) {
    const power = manifest.core.power
    const fullPower = { ...power, freeQ: power.capacityQ - power.safetyTargetQ, safetyQ: power.safetyTargetQ }
    const forecast = forecastPodSurvival(fullPower, [{ pod: testPod, occupant: { runId: 'qualification', presence: 'offline' } }],
      testPod.podId, [{ ticks: TEN_DAY_TICKS, other: [] }], 0)
    if (forecast.survivedTicks !== TEN_DAY_TICKS) throw Error('Starter pod fails the ten-day endurance requirement')
  }

  return async function provision(admitted: ProvisioningAdmission, request: { readonly operationId: string }) {
    if (!request || Object.keys(request).join(',') !== 'operationId') throw Error('Invalid provisioning request')
    const context = structuredClone(admitted)
    requireLifecycleIds(context.sessionId)
    const { accountId, actorId, regionId, tick } = context
    const runs = new RunPersistence(db, {
      authorize: async (command, session) => await ports.authorize(command, session) &&
        await lockGameplaySession(db, session, accountId, context.sessionId, clock.now()),
      validateFrame: (frame, tick, session) => ports.validateFrame(frame, tick, session),
      transaction: ports.transaction?.bind(ports),
    }, validateCarriedStock)
    const id = randomUUID(), shipId = randomUUID(), podId = randomUUID()
    const command = { accountId, actorId, regionId, tick, operationId: request.operationId, intent: { kind: 'starter-provision' } }
    return runs.execute(command, async records => {
      if (await records.activeRun(accountId)) throw Error('Account already has a living run')
      const site = await ports.allocate(context, shipId, records.session)
      if (!site || site.version !== 1) throw Error(noStartingSite)
      const { siteId, proofId, landedScout, exteriorAvatar, supportedPod } = site
      requireLifecycleIds(siteId, proofId)
      if (!await ports.verifyAllocation(site, context, shipId, records.session)) throw Error('Unverified canonical starting site')
      for (const frame of [landedScout, exteriorAvatar, supportedPod]) await records.verifyFrame(frame)
      if (landedScout.kind !== 'planet-fixed' || exteriorAvatar.kind !== 'planet-fixed' ||
          !planets.includes(landedScout.supportId) || exteriorAvatar.supportId !== landedScout.supportId ||
          exteriorAvatar.position.every((coordinate, index) => coordinate === landedScout.position[index]) ||
          supportedPod.kind !== 'ship-local' || supportedPod.supportId !== shipId) throw Error('Invalid starter support')
      const { session } = records
      const reservations = db.collection<{ _id: string; shipId: string }>('starter_site_reservations')
      const canonicalKey = canonicalStarterSiteKey(landedScout.supportId, siteId)
      const regionalKey = shipKey(regionId, siteId)
      if (await reservations.findOne({ _id: manifest.version === 2 ? regionalKey : canonicalKey }, { session })) {
        throw Error(noStartingSite)
      }
      await reservations.insertOne({ _id: manifest.version === 2 ? canonicalKey : regionalKey, shipId }, { session })
      await ports.claimed?.(site, { runId: id, shipId }, session)
      const inventory = { ...startingResourceInventory(), items: manifest.characterItems, equipment: starterEquipment(id) }
      const run = await records.createRun({ id, ownedShipId: shipId, frame: exteriorAvatar, inventory })
      const pod = await records.createPod(podId, shipId, supportedPod, startPodPower(podId, manifest.pod))
      const cargoId = 'cargo:' + shipId
      const state: StarterScoutState = { shipId, starter: { version: 1, manifestId: manifest.id, siteId, proofId,
        runId: id, podId, landed: landedScout }, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules(),
        stores: { [cargoId]: { id: cargoId, shipId, ...cargo } },
        funding: { power: manifest.core.power, systemsWatts: manifest.core.systemsWatts, clock: null, fuel: { catalogVersion: SCOUT_FUEL_CATALOG_VERSION,
          queue: encodeCoreFuelQueue(emptyCoreFuelQueue()), converted: {}, maxWatts: manifest.core.maxWatts } } }
      await db.collection<Ship<StarterScoutState>>('ship_custody').insertOne({
        _id: shipKey(regionId, shipId), regionId, shipId, revision: 0, watermark: 0, state,
        containers: [{ id: cargoId, shipId }], craftingGrants: [{ actorId, containerIds: [cargoId] }],
      }, { session })
      await db.collection<{ _id: string; sequence: number }>('ship_operation_sequences').updateOne(
        { _id: regionId }, { $setOnInsert: { sequence: 0 } }, { session, upsert: true })
      const binding = await records.bind(run, pod)
      return { runId: id, shipId, podId, bindingId: binding._id }
    })
  }
}
