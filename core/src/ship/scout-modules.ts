import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog.ts'
import * as q from '../crafting/exact.ts'
import type { ResourceInventory } from '../crafting/resourceInventory.ts'
import { advanceModuleUpgrade, beginModuleUpgrade, freshModule, moduleCondition, moduleFactor, moduleUseLimit, repairModule, restoreModule, settleModuleUse, type ModuleDefinition,
  type ModuleState } from './module-progression.ts'

/** The module numbers approved on 2026-12-23. */
export const SCOUT_MODULE_BALANCE = {
  /** Full starter condition. */
  points: 1000,
  /** Joules that take a starter module from full condition to broken. */
  thrusterLifeJ: 200e9,
  coreLifeJ: 600e9,
  /** Occupied days that a starter pod lasts. */
  podLifeDays: 60,
  podWatts: 2,
  /** One mineral restores up to this much, and a part still costs a whole mineral. */
  pointsPerMineral: 100,
  /** Every upgrade reaches 1.5, 2 and 3 times the starter value at these prices. */
  levels: [
    { multiplier: '3/2', mineral: 4, biomass: 2, seconds: 60 },
    { multiplier: '4/3', mineral: 6, biomass: 4, seconds: 120 },
    { multiplier: '3/2', mineral: 8, biomass: 4, seconds: 180 },
  ],
  upgradeWatts: 5000,
} as const

const { points, thrusterLifeJ, coreLifeJ, podLifeDays, pointsPerMineral, levels, upgradeWatts } = SCOUT_MODULE_BALANCE
/** Every level is known from the start until blueprints can be discovered. */
export const SCOUT_BLUEPRINT_ID = 'scout-modules:v1'

const ladder = (instant = false) => levels.map(({ multiplier, mineral, biomass, seconds }) => ({ blueprint: SCOUT_BLUEPRINT_ID, multiplier,
  ingredients: { mineral, biomass }, commissioningQ: instant ? 0 : seconds * 60 * upgradeWatts }))
const wearing = (id: string, life: number) => ({ id, baseDurability: `${points}/1`, wearPerUnit: q.encode(q.ratio(BigInt(points), BigInt(life))),
  repair: { id: 'scout-module-repair:v1', itemId: 'mineral', hpPerItem: `${pointsPerMineral}/1` } })

export const SCOUT_MODULES = {
  core: { ...wearing('core', coreLifeJ * 60), kind: 'core', upgrades: { capacity: ladder(true), generation: ladder(true), durability: ladder(true) } },
  thruster: { ...wearing('thruster', thrusterLifeJ * 60), kind: 'thruster', upgrades: { durability: ladder() } },
  storage: { id: 'storage', kind: 'container', upgrades: { capacity: ladder() } },
  /** A pod keeps its own durability in ticks. This gives its prices and life in points. */
  pod: { ...wearing('pod', podLifeDays * 86_400 * 60), kind: 'stasisPod', upgrades: { durability: ladder() } },
} as const satisfies Record<string, ModuleDefinition>

/** Installed modules whose condition and levels belong to the ship itself. */
export type ScoutModules = Readonly<Record<'core' | 'thruster' | 'storage', ModuleState>>

export const freshScoutModules = (): ScoutModules => ({ core: freshModule(SCOUT_MODULES.core),
  thruster: freshModule(SCOUT_MODULES.thruster), storage: freshModule(SCOUT_MODULES.storage) })

export function validateScoutModules(modules: ScoutModules): ScoutModules {
  if (!modules || Object.keys(modules).sort().join() !== 'core,storage,thruster') throw Error('Invalid ship modules')
  for (const id of ['core', 'thruster', 'storage'] as const) restoreModule(SCOUT_MODULES[id], modules[id])
  return modules
}

export type WornByEnergy = 'core' | 'thruster'

/** How much energy, in 1/60 J, a module can still handle. */
export function energyLeft(modules: ScoutModules, id: WornByEnergy): number {
  const [n, d] = moduleUseLimit(SCOUT_MODULES[id], modules[id])
  return Number(n / d)
}

/** Wear a module by the energy, in 1/60 J, that it really handled. */
export function wearByEnergy(modules: ScoutModules, id: WornByEnergy, quanta: number): ScoutModules {
  return quanta ? { ...modules, [id]: settleModuleUse(SCOUT_MODULES[id], modules[id], { kind: 'energyQ', amount: q.ratio(BigInt(quanta)) }) } : modules
}

type WearingDefinition = ModuleDefinition & { readonly baseDurability: string }
const fullDurability = (definition: WearingDefinition, state: ModuleState) =>
  q.mul(q.decode(definition.baseDurability), moduleFactor(definition, state, 'durability'))

/** Spend whole carried minerals on one module at once. The last mineral may restore less than its full worth, but
 * none may restore nothing. The caller has checked the actor, their reach and that the module is not in use. */
export function repairInstalled(definition: WearingDefinition, module: ModuleState, minerals: number, inventory: ResourceInventory) {
  const missing = q.sub(fullDurability(definition, module), q.decode(module.durability))
  const worth = (count: number) => q.ratio(BigInt(count) * BigInt(pointsPerMineral))
  if (!Number.isSafeInteger(minerals) || minerals < 1 || q.cmp(worth(minerals - 1), missing) >= 0) throw Error('Repair would waste material')
  const { state, materialGrams } = repairModule(definition, { revision: 0, module, inventory },
    { revision: 0, amount: q.encode(q.min(worth(minerals), missing)) },
    { permitted: true, safetyLocked: false, inactive: true, blueprints: new Set() }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  return { module: state.module, inventory: state.inventory, spentGrams: materialGrams }
}

export function repairScoutModule(modules: ScoutModules, id: WornByEnergy, minerals: number, inventory: ResourceInventory) {
  const { module, ...paid } = repairInstalled(SCOUT_MODULES[id], modules[id], minerals, inventory)
  return { modules: { ...modules, [id]: module }, ...paid }
}

export type UpgradedProperty = 'capacity' | 'generation' | 'durability'

/** Spend carried materials on the next level of one property, which must be the level that the player asked for. A Core
 * has it at once. Anything else waits until its commissioning is paid. The caller has checked everything physical. */
export function upgradeInstalled(definition: ModuleDefinition, module: ModuleState, property: UpgradedProperty, level: number, inventory: ResourceInventory) {
  if (level !== (module.levels[property] ?? 0) + 1) throw Error('Module level is unavailable')
  const { state, materialGrams } = beginModuleUpgrade(definition, { revision: 0, module, inventory }, { revision: 0, property },
    { permitted: true, safetyLocked: false, inactive: true, blueprints: new Set([SCOUT_BLUEPRINT_ID]) }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  return { module: state.module, inventory: state.inventory, spentGrams: materialGrams,
    multiplier: definition.upgrades![property]![level - 1]!.multiplier }
}

export function upgradeScoutModule(modules: ScoutModules, id: keyof ScoutModules, property: UpgradedProperty, level: number, inventory: ResourceInventory) {
  const { module, ...paid } = upgradeInstalled(SCOUT_MODULES[id], modules[id], property, level, inventory)
  return { modules: { ...modules, [id]: module }, ...paid }
}

const commissioned = ['thruster', 'storage'] as const

/** Modules being commissioned, with the energy that each still needs. */
export const commissioning = (modules: ScoutModules) => commissioned.flatMap(id => {
  const work = modules[id].commissioning
  return work ? [{ id, remainingQ: work.remainingQ }] : []
})

/** Advance commissioning by the energy that was really paid. The last payment puts the module back into use. */
export function commission(modules: ScoutModules, paid: (id: typeof commissioned[number]) => number): ScoutModules {
  return commissioning(modules).reduce<ScoutModules>((next, { id }) => {
    const quanta = paid(id)
    return quanta ? { ...next, [id]: advanceModuleUpgrade(SCOUT_MODULES[id], next[id], quanta, { safeToWork: true, commissioned: true }) } : next
  }, modules)
}

function upgrades(definition: ModuleDefinition, state: ModuleState) {
  const { commissioning: work } = state
  // The catalog has no other upgrades.
  const levels = state.levels as Readonly<Partial<Record<UpgradedProperty, number>>>
  if (!work) return { levels }
  const { remainingQ } = work, property = work.property as UpgradedProperty
  const { commissioningQ } = definition.upgrades![property]![levels[property] ?? 0]!
  return { levels, upgrading: { property, progress: 1 - remainingQ / commissioningQ } }
}

/** What a panel shows. Points are rounded down, so a module that shows full condition has all of it. */
export function installedView(definition: WearingDefinition, state: ModuleState) {
  const [n, d] = q.decode(state.durability)
  const full = fullDurability(definition, state)
  return { condition: Number(n / d), maximum: Number(full[0] / full[1]), status: moduleCondition(definition, state).warning, ...upgrades(definition, state) }
}

export const upgradeView = (modules: ScoutModules, id: keyof ScoutModules) => upgrades(SCOUT_MODULES[id], modules[id])
export const moduleView = (modules: ScoutModules, id: WornByEnergy) => installedView(SCOUT_MODULES[id], modules[id])
