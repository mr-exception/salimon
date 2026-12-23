import { GEAR_DEFINITIONS, validateEquipment, type EquipmentState, type GearLocation } from './equipment.ts'

export type GearCommand = {
  readonly kind: 'move'; readonly id: string; readonly from: GearLocation; readonly to: GearLocation
} | {
  readonly kind: 'switch'; readonly id: string; readonly from: GearLocation
  readonly equippedId: string; readonly unequipTo: { readonly kind: 'inventory' | 'drawer' }
}
export const sameGearLocation = (a: GearLocation, b: GearLocation) => a.kind === b?.kind && (a.kind !== 'installed' || b.kind === 'installed' && a.suitId === b.suitId && a.slot === b.slot)
function validDestination(location: GearLocation): void {
  if (!location || !['inventory', 'equipped', 'drawer', 'module-storage', 'installed'].includes(location.kind)) throw Error('Invalid equipment destination')
  const expected = location.kind === 'installed' ? ['kind', 'slot', 'suitId'] : ['kind']
  if (Object.keys(location).sort().join() !== expected.sort().join()) throw Error('Invalid equipment destination fields')
}
/** Explicit all-or-nothing ownership move. Suit switching names the old suit's destination. */
export function applyGearCommand(value: EquipmentState, command: GearCommand): EquipmentState {
  const state = validateEquipment(value)
  if (!command || !['move', 'switch'].includes(command.kind)) throw Error('Unknown equipment command')
  const expected = command.kind === 'move' ? ['kind', 'id', 'from', 'to'] : ['kind', 'id', 'from', 'equippedId', 'unequipTo']
  if (Object.keys(command).sort().join() !== expected.sort().join()) throw Error('Invalid equipment command fields')
  const item = state.instances.find(g => g.id === command.id)
  if (!item || item.location.kind === 'destroyed' || !sameGearLocation(item.location, command.from)) throw Error('Equipment source changed or unavailable')
  const reserved=(location:GearLocation)=>location.kind==='bench'||location.kind==='installed'&&state.instances.some(g=>g.id===location.suitId&&g.location.kind==='bench')
  if(reserved(item.location)||command.kind==='move'&&reserved(command.to))throw Error('Suit and attached modules are reserved by the bench')
  validDestination(command.from)
  if (command.kind === 'move') {
    validDestination(command.to)
    if (sameGearLocation(command.from, command.to)) throw Error('Equipment already at destination')
    return validateEquipment({ ...state, instances: state.instances.map(g => g.id === item.id ? { ...g, location: command.to } : g) })
  }
  validDestination(command.unequipTo)
  if (!['inventory', 'drawer'].includes(command.unequipTo.kind)) throw Error('Choose the removed suit destination')
  const old = state.instances.find(g => g.location.kind === 'equipped')
  if (!old || old.id !== command.equippedId || old.id === item.id || GEAR_DEFINITIONS[item.definitionId]!.kind !== 'suit' || !['inventory', 'drawer'].includes(item.location.kind)) throw Error('Invalid suit switch')
  return validateEquipment({ ...state, instances: state.instances.map(g => g.id === old.id ? { ...g, location: command.unequipTo } : g.id === item.id ? { ...g, location: { kind: 'equipped' } } : g) })
}
