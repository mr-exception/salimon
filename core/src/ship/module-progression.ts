import { countedRepairIngredients, ingredientGrams, takeIngredients, type CountedRepairRecipe, type Ingredients } from '../crafting/counted-maintenance.ts'
import * as q from '../crafting/exact.ts'
import type { CountItemCatalog, ResourceCatalog, ResourceInventory } from '../crafting/resourceInventory.ts'

const properties = {
  core: ['capacity', 'generation', 'durability'],
  thruster: ['aheadPower', 'reversePower', 'durability'],
  jumpDrive: ['n', 'durability'],
  fabricator: ['speed', 'energyEfficiency', 'durability'],
  container: ['capacity'],
  scanner: ['range', 'resolution', 'durability'],
  stasisPod: ['efficiency', 'durability'],
} as const

type ModuleKind = keyof typeof properties
export type ModuleProperty = typeof properties[ModuleKind][number]
type Levels = Readonly<Partial<Record<ModuleProperty, number>>>
interface UpgradeTier {
  readonly blueprint: string
  readonly multiplier: string
  readonly ingredients: Ingredients
  readonly commissioningQ: number
}

/** The composing authority supplies installed identity, approved recipes and rates. */
export interface ModuleDefinition {
  readonly id: string
  readonly kind: ModuleKind
  readonly baseDurability?: string
  readonly wearPerUnit?: string
  readonly upgrades?: Readonly<Partial<Record<ModuleProperty, readonly UpgradeTier[]>>>
  readonly repair?: CountedRepairRecipe
}

interface Commissioning {
  readonly property: ModuleProperty
  readonly remainingQ: number
}

export interface ModuleState {
  readonly id: string
  readonly levels: Levels
  readonly durability: string | null
  readonly commissioning: Commissioning | null
}

export interface ModuleMaintenanceState {
  readonly revision: number
  readonly module: ModuleState
  readonly inventory: ResourceInventory
}

interface MaintenanceAccess {
  // Resolved from the trusted actor, physical module interaction and program state.
  readonly permitted: boolean
  readonly safetyLocked: boolean
  readonly inactive: boolean
  readonly blueprints: ReadonlySet<string>
}

const unsigned = (value: number): boolean => Number.isSafeInteger(value) && value >= 0
const energyKinds = new Set<ModuleKind>(['core', 'thruster', 'jumpDrive'])
const supported = (definition: ModuleDefinition, property: ModuleProperty) =>
  (properties[definition.kind] as readonly ModuleProperty[]).includes(property)

function tiers(definition: ModuleDefinition, property: ModuleProperty) {
  if (!supported(definition, property)) throw Error('Unsupported module property')
  return definition.upgrades?.[property] ?? []
}

export function moduleFactor(definition: ModuleDefinition, state: ModuleState, property: ModuleProperty): q.Exact {
  return tiers(definition, property).slice(0, state.levels[property] ?? 0)
    .reduce((factor, tier) => q.mul(factor, q.decode(tier.multiplier)), q.ONE)
}

function maxDurability(definition: ModuleDefinition, state: ModuleState): q.Exact {
  return q.mul(q.decode(definition.baseDurability), moduleFactor(definition, state, 'durability'))
}

export function restoreModule(definition: ModuleDefinition, state: ModuleState): ModuleState {
  if (state.id !== definition.id || !state.levels || typeof state.levels !== 'object' || Array.isArray(state.levels)) throw Error('Invalid module identity or levels')
  for (const [property, level] of Object.entries(state.levels)) {
    if (!unsigned(level) || level > tiers(definition, property as ModuleProperty).length) throw Error('Invalid module level')
  }
  if (definition.kind === 'container') {
    if (state.durability !== null || definition.baseDurability !== undefined || definition.wearPerUnit !== undefined || definition.repair) throw Error('Passive container has no wear')
  } else {
    const remaining = q.decode(state.durability), max = maxDurability(definition, state)
    if (q.cmp(q.decode(definition.baseDurability), q.ZERO) <= 0 || q.cmp(q.decode(definition.wearPerUnit), q.ZERO) <= 0 ||
        q.cmp(remaining, q.ZERO) < 0 || q.cmp(remaining, max) > 0) throw Error('Invalid module durability')
  }
  if (state.commissioning !== null) {
    const { property, remainingQ } = state.commissioning
    const tier = nextTier(definition, state, property)
    if (definition.kind === 'core' || !unsigned(remainingQ) || remainingQ > tier.commissioningQ) throw Error('Invalid module commissioning')
  }
  return state
}

export function freshModule(definition: ModuleDefinition): ModuleState {
  return restoreModule(definition, { id: definition.id, levels: {}, durability: definition.baseDurability ?? null, commissioning: null })
}

export function moduleCondition(definition: ModuleDefinition, state: ModuleState) {
  restoreModule(definition, state)
  const remaining = state.durability === null ? null : q.decode(state.durability)
  const fraction = remaining === null ? q.ONE : q.div(remaining, maxDurability(definition, state))
  const warning = q.cmp(fraction, q.ZERO) === 0 ? 'broken'
    : definition.kind === 'thruster' && q.cmp(fraction, q.ratio(1n, 10n)) <= 0 ? 'critical'
    : definition.kind === 'thruster' && q.cmp(fraction, q.ratio(1n, 4n)) <= 0 ? 'warning' : 'normal'
  return { warning, operational: state.commissioning === null && warning !== 'broken' } as const
}

export function moduleUseLimit(definition: ModuleDefinition, state: ModuleState): q.Exact {
  return moduleCondition(definition, state).operational && state.durability !== null
    ? q.div(q.decode(state.durability), q.decode(definition.wearPerUnit)) : q.ZERO
}

/** Settle actual generated/funded energy (1/60 J quanta), or paid active work.
 * The caller caps requests at the exact limit before allocation and publishes
 * this candidate with the corresponding power and work receipts.
 */
export function settleModuleUse(definition: ModuleDefinition, state: ModuleState,
  usage: { readonly kind: 'energyQ' | 'work'; readonly amount: q.Exact }): ModuleState {
  restoreModule(definition, state)
  const amount = q.decode(q.encode(usage.amount))
  if (q.cmp(amount, q.ZERO) < 0) throw Error('Invalid module use')
  if (q.cmp(amount, q.ZERO) === 0 || state.durability === null) return state
  if (usage.kind !== (energyKinds.has(definition.kind) ? 'energyQ' : 'work') ||
      q.cmp(amount, moduleUseLimit(definition, state)) > 0) throw Error('Operation exceeds module wear budget')
  return restoreModule(definition, { ...state, durability: q.encode(q.sub(q.decode(state.durability), q.mul(amount, q.decode(definition.wearPerUnit)))) })
}

function nextTier(definition: ModuleDefinition, state: ModuleState, property: ModuleProperty) {
  const tier = tiers(definition, property)[state.levels[property] ?? 0]
  if (!tier) throw Error('Module property is at its configured limit')
  const factor = q.decode(tier.multiplier)
  if (!tier.blueprint || !unsigned(tier.commissioningQ) || (definition.kind === 'core') !== (tier.commissioningQ === 0) ||
      (property === 'n' ? q.cmp(factor, q.ZERO) <= 0 || q.cmp(factor, q.ONE) >= 0 : q.cmp(factor, q.ONE) <= 0) ||
      !Object.keys(tier.ingredients).length) throw Error('Invalid module upgrade tier')
  return tier
}

function installedUpgrade(state: ModuleState, property: ModuleProperty): ModuleState {
  return { ...state, levels: { ...state.levels, [property]: (state.levels[property] ?? 0) + 1 }, commissioning: null }
}

function maintenanceRevision(definition: ModuleDefinition, state: ModuleMaintenanceState, revision: number, access: MaintenanceAccess) {
  restoreModule(definition, state.module)
  if (state.revision !== revision || !unsigned(revision) || !unsigned(revision + 1)) throw Error('Stale module maintenance revision')
  if (!access.permitted || access.safetyLocked || state.module.commissioning) throw Error('Module maintenance unavailable')
  return revision + 1
}

function debit(inventory: ResourceInventory, ingredients: Ingredients, resources: ResourceCatalog, items: CountItemCatalog) {
  let grams = 0
  for (const [id, count] of Object.entries(ingredients)) {
    grams += ingredientGrams(id, count, items)
    if (!unsigned(grams)) throw Error('Module material mass exceeds exact range')
  }
  return { inventory: takeIngredients(inventory, ingredients, resources, items), grams }
}

/** Commit the returned inventory, module and material receipt together or discard them all. */
export function beginModuleUpgrade(definition: ModuleDefinition, state: ModuleMaintenanceState,
  command: { readonly revision: number; readonly property: ModuleProperty }, access: MaintenanceAccess,
  resources: ResourceCatalog, items: CountItemCatalog) {
  const revision = maintenanceRevision(definition, state, command.revision, access)
  const tier = nextTier(definition, state.module, command.property)
  if (!access.blueprints.has(tier.blueprint)) throw Error('Module upgrade blueprint unavailable')
  const { inventory, grams } = debit(state.inventory, tier.ingredients, resources, items)
  const module = definition.kind === 'core' ? installedUpgrade(state.module, command.property)
    : { ...state.module, commissioning: { property: command.property, remainingQ: tier.commissioningQ } }
  return { state: { revision, module: restoreModule(definition, module), inventory }, materialGrams: grams }
}

/** Only authorized, funded work may advance. A failed final check keeps the
 * module disabled and allows the authority to retry without charging twice.
 */
export function advanceModuleUpgrade(definition: ModuleDefinition, state: ModuleState, fundedQ: number,
  admission: { readonly safeToWork: boolean; readonly commissioned: boolean }): ModuleState {
  restoreModule(definition, state)
  const project = state.commissioning
  if (!project || !unsigned(fundedQ) || fundedQ > project.remainingQ || (!admission.safeToWork && fundedQ !== 0)) throw Error('Invalid commissioning grant')
  if (!admission.safeToWork) return state
  const remainingQ = project.remainingQ - fundedQ
  if (remainingQ === 0 && admission.commissioned) return restoreModule(definition, installedUpgrade(state, project.property))
  return fundedQ === 0 ? state : { ...state, commissioning: { ...project, remainingQ } }
}

export function repairModule(definition: ModuleDefinition, state: ModuleMaintenanceState,
  command: { readonly revision: number; readonly amount: string }, access: MaintenanceAccess,
  resources: ResourceCatalog, items: CountItemCatalog) {
  const revision = maintenanceRevision(definition, state, command.revision, access)
  if (!access.inactive || !definition.repair || state.module.durability === null) throw Error('No compatible inactive module repair')
  const remaining = q.decode(state.module.durability), amount = q.decode(command.amount)
  const durability = q.add(remaining, amount)
  if (q.cmp(amount, q.ZERO) <= 0 || q.cmp(durability, maxDurability(definition, state.module)) > 0) throw Error('Repair exceeds missing durability')
  const { inventory, grams } = debit(state.inventory, countedRepairIngredients(definition.repair, command.amount), resources, items)
  const module = restoreModule(definition, { ...state.module, durability: q.encode(durability) })
  return { state: { revision, module, inventory }, materialGrams: grams }
}
