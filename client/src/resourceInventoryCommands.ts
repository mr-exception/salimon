import { LOCKER_CARGO_ID, LOCKER_MOUNT_ID, LOCKER_BUILD, lockerFunded } from './scoutConstructionPlaytest.ts'
import { applyGearCommand, gearCommandDenial, type GearCommand } from './scoutEquipment.ts'
import { freshEquipment } from './equipment.ts'
import { MARKER_KIT_ID } from './scoutFabricator.ts'
import { freshHazards, validateHazards, type ProtectionModule } from './hazards.ts'
import { freshSurvival, survivalPolicy } from './survival.ts'
import { resourceStoreMass, transferResource, type ResourceStoreCatalog, type ResourceTransfer } from './resourceLedger.ts'
import { addCountItem, removeCountItem, increaseResourceInventoryCapacity, resourceInventoryUsage } from './resourceInventory.ts'
import { PLAYER_ID } from './topDownRuntime.ts'
import { interactionInReach } from './topDownInteraction.ts'
import { RESOURCE_CATALOG, type ResourceSave } from './resourceCatalog.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from './scoutResourceContainer.ts'
import { sourceDefinitions } from './resourceSaveLocation.ts'
import type { ResourceSession } from './resourceSession.ts'
type SessionState = Pick<ResourceSession, 'equipped' | 'error' | 'feedback' | 'hazards' | 'itemCatalog' | 'maintenance' | 'snapshot' | 'survival' | 'wholeCargo' | 'world'>
type CommitResourceSave = (next: ResourceSave) => boolean

export function changeEquipment(session: SessionState, commit: CommitResourceSave, command: GearCommand, revision: number): boolean {
  if (session.error || !survivalPolicy(session.survival).canWork) return false
  try {
    if (!Number.isSafeInteger(revision) || revision !== session.snapshot.revision) throw Error('Stale equipment revision')
    const before = session.snapshot.inventory.equipment!
    const equipment = applyGearCommand(before, command)
    const denial = gearCommandDenial(session.world, before, equipment)
    if (denial) throw Error(denial)
    const inventory = { ...session.snapshot.inventory, equipment }
    resourceInventoryUsage(inventory, RESOURCE_CATALOG, session.itemCatalog)
    if (equipment.sharedStorage) {
      resourceStoreMass(session.snapshot.stores[SCOUT_RESOURCE_CONTAINER_ID]!, RESOURCE_CATALOG, session.itemCatalog, equipment)
    }
    return commit({ ...session.snapshot, inventory, survival: session.survival, hazards: session.hazards })
  } catch (error) { session.feedback = (error as Error).message; return false }
}

export function addProtection(session: SessionState, commit: CommitResourceSave, module: Omit<ProtectionModule, 'remaining'>): boolean {
  if (session.error || session.survival.health === 0 || session.hazards.modules.some(m => m.id === module.id)) return false
  const hazards = validateHazards({ ...session.hazards, modules: [...session.hazards.modules, { ...module, remaining: '1000/1' }] })
  return commit({ ...session.snapshot, survival: session.survival, hazards })
}

export function transfer(session: SessionState, commit: CommitResourceSave, storeDefinitions: ResourceStoreCatalog, request: ResourceTransfer): boolean {
  if (session.error || session.survival.health === 0) return false
  try {
    const sourceId = request.from.kind === 'source' ? request.from.id : null
    if (sourceId !== null && (!session.world.scoutLocation.binding || !session.world.entities.some(e => e.id === sourceId && e.source))) throw Error('Source is unavailable at this surface site.')
    const destinationId = request.to.kind === 'store' ? request.to.id : null
    const definition = destinationId ? storeDefinitions[destinationId] : undefined
    const sourceStoreId = request.from.kind === 'store' ? request.from.id : null
    const usingLocker = sourceStoreId === LOCKER_CARGO_ID || destinationId === LOCKER_CARGO_ID
    if (destinationId === LOCKER_MOUNT_ID && (!session.snapshot.lockerBuild?.placed || lockerFunded(session.snapshot.stores[LOCKER_MOUNT_ID]!))) {
      throw Error('This locker placeholder cannot accept materials')
    }
    if (usingLocker && (session.snapshot.lockerBuild?.completedTicks !== LOCKER_BUILD.ticks ||
      (sourceStoreId === LOCKER_CARGO_ID ? request.to.kind !== 'player' : request.from.kind !== 'player'))) {
      throw Error('The locker must be installed and accessed from carried inventory')
    }
    if (definition?.constructionRequirements || usingLocker) {
      const player = session.world.entities.find(entity => entity.id === PLAYER_ID)
      const site = session.world.entities.find(entity => entity.id === (usingLocker ? LOCKER_CARGO_ID : destinationId))
      const shipId = usingLocker ? storeDefinitions[LOCKER_CARGO_ID]!.shipId : definition!.shipId
      if (!session.wholeCargo || !survivalPolicy(session.survival).canWork || session.world.cockpit.view !== 'world' ||
        session.world.player.mode === 'seated' || !player || !site || player.anchor.frame !== shipId ||
        site.anchor.frame !== shipId || !interactionInReach(player.anchor, site, session.world.frames)) {
        throw Error(usingLocker ? 'Approach the utility locker to transfer items' : 'Approach the construction placeholder to contribute')
      }
    }
    const next = transferResource(session.snapshot, request, sourceDefinitions(session.snapshot.sources, session.wholeCargo ? session.itemCatalog : undefined), storeDefinitions, RESOURCE_CATALOG, session.itemCatalog, session.maintenance)
    return commit({ ...session.snapshot, ...next, hazards: session.hazards, survival: session.survival })
  } catch (error) {
    session.feedback = error instanceof Error ? error.message : 'Invalid transfer'
    return false
  }
}

export function changeItem(session: SessionState, commit: CommitResourceSave, action: 'add' | 'remove', id: string, count: number, revision: number): boolean {
  if (session.error || session.survival.health === 0) return false
  try {
    if (!Number.isSafeInteger(revision) || revision !== session.snapshot.revision) throw new RangeError('Stale item revision')
    if (id === MARKER_KIT_ID || Object.hasOwn(RESOURCE_CATALOG, id)) throw Error('Manufactured items require a Fabricator transaction')
    if (action !== 'add' && action !== 'remove') throw new RangeError('Unknown item action')
    const inventory = (action === 'add' ? addCountItem : removeCountItem)(session.snapshot.inventory, id, count, RESOURCE_CATALOG, session.itemCatalog)
    const saved = commit({ ...session.snapshot, hazards: session.hazards, survival: session.survival, inventory })
    if (saved) session.feedback = `Saved: ${action === 'add' ? 'added' : 'removed'} ${count} × ${session.itemCatalog[id]!.name ?? id}.`
    return saved
  } catch (error) {
    session.feedback = error instanceof Error ? error.message : 'Invalid item transaction'
    return false
  }
}

export function freshRun(session: SessionState, commit: CommitResourceSave, now: () => number): boolean {
  if (session.error || session.survival.health !== 0) return false
  const next = freshSurvival(now())
  const previous = session.snapshot.inventory.equipment!
  const starter = freshEquipment(previous.generation + 1)
  const keep = new Set(previous.instances.filter(g => g.location.kind === 'bench' ||
    previous.sharedStorage && (g.location.kind === 'drawer' || g.location.kind === 'module-storage')).map(g => g.id))
  const retained = previous.instances.filter(g => keep.has(g.id) || g.location.kind === 'installed' && keep.has(g.location.suitId))
  const equipment = { ...starter, ...(previous.sharedStorage ? { sharedStorage: true as const } : {}), instances: [...starter.instances, ...retained] }
  const inventory = { ...session.snapshot.inventory, equipment }
  if (!commit({ ...session.snapshot, inventory, hazards: { ...session.hazards, exposure: freshHazards().exposure }, survival: next })) return false
  session.survival = next
  session.equipped = false
  return true
}

export function upgrade(session: SessionState, commit: CommitResourceSave, capacityGrams: number, capacitySlots: number): boolean {
  if (session.error || session.survival.health === 0) return false
  return commit({ ...session.snapshot, hazards: session.hazards, survival: session.survival, inventory: increaseResourceInventoryCapacity(session.snapshot.inventory, capacityGrams, capacitySlots, RESOURCE_CATALOG, session.itemCatalog) })
}
