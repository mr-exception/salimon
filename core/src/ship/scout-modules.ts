import * as q from '../crafting/exact.ts'
import { freshModule, moduleCondition, moduleFactor, moduleUseLimit, restoreModule, settleModuleUse, type ModuleDefinition,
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

type WornByEnergy = 'core' | 'thruster'

/** How much energy, in 1/60 J, a module can still handle. */
export function energyLeft(modules: ScoutModules, id: WornByEnergy): number {
  const [n, d] = moduleUseLimit(SCOUT_MODULES[id], modules[id])
  return Number(n / d)
}

/** Wear a module by the energy, in 1/60 J, that it really handled. */
export function wearByEnergy(modules: ScoutModules, id: WornByEnergy, quanta: number): ScoutModules {
  return quanta ? { ...modules, [id]: settleModuleUse(SCOUT_MODULES[id], modules[id], { kind: 'energyQ', amount: q.ratio(BigInt(quanta)) }) } : modules
}

/** What a panel shows. Points are rounded down, so a module that shows full condition has all of it. */
export function moduleView(modules: ScoutModules, id: WornByEnergy) {
  const definition = SCOUT_MODULES[id], state = modules[id]
  const [n, d] = q.decode(state.durability)
  const full = q.mul(q.decode(definition.baseDurability), moduleFactor(definition, state, 'durability'))
  return { condition: Number(n / d), maximum: Number(full[0] / full[1]), status: moduleCondition(definition, state).warning }
}
