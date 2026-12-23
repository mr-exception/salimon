import { sameGearLocation } from '../../core/src/crafting/gear-command.ts'
import type { EquipmentState, GearLocation } from './equipment.ts'
import { interactionInReach } from './topDownInteraction.ts'
import { PLAYER_ID, type TopDownState } from './topDownRuntime.ts'

export { applyGearCommand, type GearCommand } from '../../core/src/crafting/gear-command.ts'

/** Tier one is preinstalled. Upgrades are deliberately not exposed as commands. */
export const SUIT_DRAWER_CAPACITIES = Object.freeze([4, 8, 12] as const)
export const MODULE_STORAGE_CAPACITIES = Object.freeze([12, 16, 24] as const)
export const SCOUT_GEAR_STORAGE = Object.freeze({
  drawer: Object.freeze({ id: 'scout:suit-drawer', tier: 1, slots: SUIT_DRAWER_CAPACITIES[0], fixtureId: 'scout:storage' }),
  modules: Object.freeze({ id: 'scout:module-storage', tier: 1, slots: MODULE_STORAGE_CAPACITIES[0], fixtureId: 'scout:storage' }),
})
/** Check current physical frame and all affected compartment endpoints immediately before commit. */
export function gearCommandDenial(world: TopDownState, before: EquipmentState, after: EquipmentState): string | null {
  const player = world.entities.find(e => e.id === PLAYER_ID)
  if (!player || player.anchor.frame !== 'ship:scout' || world.cockpit.view !== 'world' || world.player.mode === 'seated' || world.scoutLocation.ship.mode === 'destroyed') return 'Equipment changes require standing inside Scout.'
  const changed = after.instances.filter(g => !sameGearLocation(g.location, before.instances.find(old => old.id === g.id)!.location))
  const storageOwner = (location: GearLocation, state: EquipmentState): boolean => location.kind === 'drawer' || location.kind === 'module-storage' || location.kind === 'installed' && storageOwner(state.instances.find(g => g.id === location.suitId)!.location, state)
  if (changed.some(g => storageOwner(g.location, after) || storageOwner(before.instances.find(old => old.id === g.id)!.location, before))) {
    const cabinet = world.entities.find(e => e.id === SCOUT_GEAR_STORAGE.drawer.fixtureId)
    if (!cabinet || cabinet.anchor.frame !== 'ship:scout' || !interactionInReach(player.anchor, cabinet, world.frames)) return 'Approach the Scout equipment storage cabinet.'
  }
  return null
}
