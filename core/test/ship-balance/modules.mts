import { readFileSync } from 'node:fs'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../src/crafting/catalog.ts'
import * as q from '../../src/crafting/exact.ts'
import { TOOL_UPGRADES } from '../../src/crafting/gear-recipes.ts'
import { BASE_MINING_WORK, extractionWork } from '../../src/crafting/resourceGathering.ts'
import { addCountItem, type ResourceInventory } from '../../src/crafting/resourceInventory.ts'
import { WALK_SPEED_MPS } from '../../src/movement/walking.ts'
import { advanceModuleUpgrade, beginModuleUpgrade, freshModule, moduleFactor, repairModule, settleModuleUse,
  type ModuleDefinition, type ModuleProperty, type ModuleState } from '../../src/ship/module-progression.ts'
import { candidate } from './simulation.mts'
import { crossing, forecastJ } from './study.mts'

/** Draft module numbers. The owner has not approved them and no game code reads them. */
export const draft = {
  /** Full condition of every module, on the scale of suits and suit modules. */
  fullHp: 1000,
  /** Work that takes a module from full condition to broken. */
  thrusterLifeJ: 200e9, coreLifeJ: 600e9, podLifeDays: 60,
  /** One mineral repairs up to this much. */
  hpPerMineral: 100,
  /** The three upgrades of a property. They give 1.5, 2 and 3 times the starter value. */
  levels: [
    { multiplier: '3/2', mineral: 4, biomass: 2, seconds: 60 },
    { multiplier: '4/3', mineral: 6, biomass: 4, seconds: 120 },
    { multiplier: '3/2', mineral: 8, biomass: 4, seconds: 180 },
  ],
  upgradeW: 5_000,
} as const

const DAY_TICKS = 86_400 * 60
const ladder = (instant: boolean) => draft.levels.map(({ multiplier, mineral, biomass, seconds }) =>
  ({ blueprint: 'draft', multiplier, ingredients: { mineral, biomass }, commissioningQ: instant ? 0 : seconds * 60 * draft.upgradeW }))
const wear = (units: number) => ({ baseDurability: `${draft.fullHp}/1`, wearPerUnit: q.encode(q.ratio(BigInt(draft.fullHp), BigInt(units))),
  repair: { id: 'draft', itemId: 'mineral', hpPerItem: `${draft.hpPerMineral}/1` } })

export const modules = {
  core: { id: 'core', kind: 'core', ...wear(draft.coreLifeJ * 60), upgrades: { capacity: ladder(true), generation: ladder(true), durability: ladder(true) } },
  thruster: { id: 'thruster', kind: 'thruster', ...wear(draft.thrusterLifeJ * 60), upgrades: { durability: ladder(false) } },
  stasisPod: { id: 'pod', kind: 'stasisPod', ...wear(draft.podLifeDays * DAY_TICKS), upgrades: { durability: ladder(false) } },
  container: { id: 'storage', kind: 'container', upgrades: { capacity: ladder(false) } },
} as const satisfies Record<string, ModuleDefinition>

const access = { permitted: true, safetyLocked: false, inactive: true, blueprints: new Set(['draft']) }

/** A fresh character's load, holding exactly these items. Throws when they do not fit 12 slots and 10 kg. */
export const carrying = (items: Readonly<Record<string, number>>): ResourceInventory => Object.entries(items).reduce<ResourceInventory>(
  (load, [id, count]) => addCountItem(load, id, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG),
  { capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items: {} })

/** Pay for the next level from one carried load and finish its work. */
export function upgrade(definition: ModuleDefinition, module: ModuleState, property: ModuleProperty): ModuleState {
  const { ingredients } = definition.upgrades![property]![module.levels[property] ?? 0]!
  const begun = beginModuleUpgrade(definition, { revision: 0, module, inventory: carrying(ingredients) },
    { revision: 0, property }, access, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).state.module
  return begun.commissioning ? advanceModuleUpgrade(definition, begun, begun.commissioning.remainingQ, { safeToWork: true, commissioned: true }) : begun
}

export function atLevel(definition: ModuleDefinition, property: ModuleProperty, level: number): ModuleState {
  let state = freshModule(definition)
  while ((state.levels[property] ?? 0) < level) state = upgrade(definition, state, property)
  return state
}

export function use(definition: ModuleDefinition, state: ModuleState, joules: number): ModuleState {
  return settleModuleUse(definition, state, { kind: 'energyQ', amount: q.decimal(Math.round(joules * 60)) })
}

/** Restore `hp` with minerals from one carried load. */
export function repair(definition: ModuleDefinition, state: ModuleState, hp: number): ModuleState {
  return repairModule(definition, { revision: 0, module: state, inventory: carrying({ mineral: Math.ceil(hp / draft.hpPerMineral) }) },
    { revision: 0, amount: `${hp}/1` }, access, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).state.module
}

const number = (value: q.Exact) => Number(value[0]) / Number(value[1])
export const hp = (state: ModuleState) => number(q.decode(state.durability))
export const factor = (definition: ModuleDefinition, property: ModuleProperty, level: number) =>
  number(moduleFactor(definition, atLevel(definition, property, level), property))

/** What the live starting zone publishes, in whole items, and how far each Scout stands from its own outcrops. */
export function zone() {
  const { resources, starter } = JSON.parse(readFileSync(new URL('../../src/world/publications/starter-zone-s000007-v3.json', import.meta.url), 'utf8'))
  const outcrops = resources.outcrops as { id: string; material: 'mineral' | 'biomass'; initial_mass_kg: number; tangent_xz_meters: [number, number] }[]
  const items = (material: string) => outcrops.filter(entry => entry.material === material)
    .map(entry => Math.floor(entry.initial_mass_kg * 1000 / WHOLE_ITEM_CATALOG[material]!.gramsPerItem))
  const walkM = starter.sites.flatMap((site: { scout: [number, number]; resources: string[] }) => site.resources.map(id => {
    const [x, z] = outcrops.find(entry => entry.id === id)!.tangent_xz_meters
    return Math.hypot(x - site.scout[0], z - site.scout[1])
  })) as number[]
  return { sites: starter.sites.length as number, mineral: items('mineral'), biomass: items('biomass'), farthestM: Math.max(...walkM) }
}

/** Seconds to gather items at one outcrop and walk each 10 kg load back, straight there and back. */
export function gatherS(itemId: 'mineral' | 'biomass', count: number, oneWayM: number, tool: boolean) {
  const work = tool ? TOOL_UPGRADES[0]!.workUnitsPerTick : BASE_MINING_WORK
  const ticks = Math.ceil(extractionWork({ id: 'study', resourceId: itemId, remainingCount: count }) / work)
  const trips = Math.ceil(count * WHOLE_ITEM_CATALOG[itemId]!.gramsPerItem / 10_000)
  return count * ticks / 60 + trips * 2 * oneWayM / WALK_SPEED_MPS
}

export const tank = (level: number) => ({ ...candidate, capacityJ: candidate.capacityJ * factor(modules.core, 'capacity', level),
  generationW: candidate.generationW * factor(modules.core, 'generation', level) })

/** Nearest approach of the next planet, on the largest budget a full tank can commit. */
export function nextPlanet(level: number, distanceM = 3.0e11) {
  const ship = tank(level), budgetJ = forecastJ(ship) - 1e9, trip = crossing(ship, distanceM, budgetJ)!
  return { days: trip.days, thrustJ: 2 * ship.dryMassKg * trip.cruiseMps }
}

export const total = (item: 'mineral' | 'biomass', levels = 3) => draft.levels.slice(0, levels).reduce((sum, level) => sum + level[item], 0)
