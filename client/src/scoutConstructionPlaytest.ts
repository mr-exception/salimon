import type { CountedMaintenance } from './countedMaintenance.ts'
import type { ResourceStore, ResourceStoreCatalog } from './resourceLedger.ts'
import { point2, relativeAnchor, rotate2 } from './topDownFrames.ts'
import { PLAYER_RADIUS_M } from './topDownInteraction.ts'
import { PLAYER_ID, type Entity2D, type TopDownState } from './topDownRuntime.ts'

export const LOCKER_MOUNT_ID = 'scout:utility-locker:mount'
export const LOCKER_CARGO_ID = 'scout:utility-locker:cargo'
export const LOCKER_BUILD = {
  name: 'Utility locker',
  ticks: 5 * 60,
  ingredients: { mineral: 2, biomass: 1 },
} as const

export const PLAYTEST_CONSTRUCTION_STORES = {
  [LOCKER_MOUNT_ID]: { shipId: 'ship:scout', capacityGrams: 2500, capacitySlots: 2, constructionRequirements: LOCKER_BUILD.ingredients },
  [LOCKER_CARGO_ID]: { shipId: 'ship:scout', capacityGrams: 5000, capacitySlots: 2 },
} as const satisfies ResourceStoreCatalog

export const PLAYTEST_MAINTENANCE: CountedMaintenance = {
  repair: { id: 'r1-playtest-mineral-repair-v1', itemId: 'mineral', hpPerItem: '1000/1' },
  toolUpgrades: [{ id: 'r1-playtest-gathering-tool-v1', ingredients: { mineral: 2 }, workUnitsPerTick: 24 }],
}

export interface LockerBuild { readonly placed: boolean; readonly completedTicks: number }
export const freshLockerBuild: LockerBuild = Object.freeze({ placed: false, completedTicks: 0 })
export const lockerFunded = (store: ResourceStore) =>
  Object.entries(LOCKER_BUILD.ingredients).every(([id, count]) => store.items?.[id] === count)

const mount: Entity2D = {
  id: LOCKER_MOUNT_ID, layer: 'props', appearance: 'crate',
  anchor: { frame: 'ship:scout', point: point2(-2.18, -1.51) },
  footprint: { halfWidth: .29, halfHeight: .31 },
  interaction: { label: 'Utility locker mount', action: 'Build', reachM: 1.8 },
}

export function lockerClear(world: TopDownState): boolean {
  const footprint = mount.footprint!
  return world.entities.every(entity => {
    if (entity.id === LOCKER_MOUNT_ID || entity.id === LOCKER_CARGO_ID) return true
    if (entity.id !== PLAYER_ID && (entity.anchor.frame !== 'ship:scout' || !entity.footprint)) return true
    const [x, y] = rotate2(relativeAnchor(entity.anchor, mount.anchor, world.frames), -world.frames.ship.angle)
    return Math.abs(x) >= footprint.halfWidth + (entity.footprint?.halfWidth ?? PLAYER_RADIUS_M) ||
      Math.abs(y) >= footprint.halfHeight + (entity.footprint?.halfHeight ?? PLAYER_RADIUS_M)
  })
}

export function constructionWorld(world: TopDownState, build: LockerBuild): TopDownState {
  const completed = build.completedTicks === LOCKER_BUILD.ticks
  const entity: Entity2D = completed
    ? { ...mount, id: LOCKER_CARGO_ID, appearance: 'storage', interaction: { ...mount.interaction!, label: LOCKER_BUILD.name, action: 'Transfer' } }
    : { ...mount, nonSolid: true, interaction: { ...mount.interaction!, label: build.placed ? 'Utility locker placeholder' : 'Utility locker mount', action: build.placed ? 'Contribute' : 'Build' } }
  const previous = world.entities.find(item => item.id === LOCKER_MOUNT_ID || item.id === LOCKER_CARGO_ID)
  if (previous?.id === entity.id && previous.interaction?.label === entity.interaction?.label) return world
  const entities = [...world.entities.filter(item => item.id !== LOCKER_MOUNT_ID && item.id !== LOCKER_CARGO_ID), entity]
  return { ...world, entities }
}

export function validateLockerBuild(value: unknown, stores: Readonly<Record<string, ResourceStore>>): LockerBuild {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'completedTicks,placed') throw Error('Invalid locker build')
  const build = value as LockerBuild
  const inputs = stores[LOCKER_MOUNT_ID]?.items, cargo = stores[LOCKER_CARGO_ID]?.items
  if (!inputs || !cargo || typeof build.placed !== 'boolean' || !Number.isSafeInteger(build.completedTicks) ||
    build.completedTicks < 0 || build.completedTicks > LOCKER_BUILD.ticks ||
    !build.placed && (build.completedTicks !== 0 || Object.keys(inputs).length > 0) ||
    build.completedTicks > 0 && !lockerFunded(stores[LOCKER_MOUNT_ID]!) ||
    build.completedTicks < LOCKER_BUILD.ticks && Object.keys(cargo).length > 0) throw Error('Invalid locker construction ledger')
  return build
}
