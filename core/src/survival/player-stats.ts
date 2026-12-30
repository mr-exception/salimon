import { functioningEquipment, GEAR_DEFINITIONS, gearName, type EquipmentState } from '../crafting/equipment.ts'
import { gatheringWork } from '../crafting/gear-recipes.ts'
import { BASE_MINING_WORK } from '../crafting/resourceGathering.ts'
import { WALK_SPEED_MPS } from '../movement/walking.ts'
import { HAZARD_TYPES, type HazardType } from './hazards.ts'
import { MAX_HEALTH, METER, needFactors, STARVATION_TICKS, survivalPolicy } from './survival.ts'

/** What can be read or changed about a character. `better` says which direction helps. A stat without a reading only names what an effect changes. */
export const STATS = {
  health: { label: 'Health', unit: 'HP', better: 'higher' },
  hunger: { label: 'Hunger', unit: 'points', better: 'higher' },
  fatigue: { label: 'Fatigue', unit: 'points', better: 'higher' },
  'health-rate': { label: 'Health change', unit: 'HP/min', better: 'higher' },
  'hunger-drain': { label: 'Hunger drain rate', unit: 'points/h', better: 'lower' },
  'rest-rate': { label: 'Rest recovery', unit: 'points/h', better: 'higher' },
  'movement-speed': { label: 'Movement speed', unit: 'm/s', better: 'higher' },
  'gathering-speed': { label: 'Gathering speed', unit: '×', better: 'higher' },
  'temperature-protection': { label: 'Temperature protection', unit: 'HP/s', better: 'higher' },
  'radiation-protection': { label: 'Radiation protection', unit: 'HP/s', better: 'higher' },
  'poison-protection': { label: 'Poison protection', unit: 'HP/s', better: 'higher' },
  'radiation-exposure': { label: 'Radiation exposure', unit: 'points', better: 'lower' },
  'poison-exposure': { label: 'Poison exposure', unit: 'points', better: 'lower' },
} as const
export type StatId = keyof typeof STATS
export const STAT_IDS = Object.keys(STATS) as readonly StatId[]

/** One value as it is now, with every effect already in it. */
export interface StatReading {
  readonly current: number
  readonly min?: number
  readonly max?: number
  /** The same without what hunger and tiredness take. */
  readonly base?: number
}
export type StatReadings = Readonly<Partial<Record<StatId, StatReading>>>

const SOURCES = ['gear', 'learned', 'condition', 'food', 'medicine', 'potion'] as const
/** One thing that changes one stat now. It explains a reading and is never added to one. */
export interface StatEffect {
  readonly id: string
  readonly stat: StatId
  readonly source: { readonly category: typeof SOURCES[number]; readonly name: string; /** The one piece of gear it comes from. */ readonly instanceId?: string }
  /** Signed. `%` changes the value in proportion, `points` and every other unit by so much. */
  readonly amount: number
  readonly unit: string
  /** The tick of Core's clock at which it ends. Absent when it lasts as long as its source. */
  readonly expiresAtTick?: string
  /** How many of the same are in the amount, where a rule for stacking exists. */
  readonly stacks?: number
}

const MAX_EFFECTS = 64
const text = (value: unknown, most: number) => typeof value === 'string' && value.length > 0 && value.length <= most
const only = (value: object, required: readonly string[], optional: readonly string[]) =>
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key))
function validEffect(value: unknown): value is StatEffect {
  if (!value || typeof value !== 'object' || !only(value, ['id', 'stat', 'source', 'amount', 'unit'], ['expiresAtTick', 'stacks'])) return false
  const { id, stat, source, amount, unit, expiresAtTick, stacks } = value as StatEffect
  return text(id, 128) && typeof stat === 'string' && Object.hasOwn(STATS, stat) && (unit === '%' || unit === STATS[stat].unit) &&
    typeof amount === 'number' && Number.isFinite(amount) && amount !== 0 && Math.abs(amount) <= 1e6 && !(unit === '%' && amount < -100) &&
    source !== null && typeof source === 'object' && only(source, ['category', 'name'], ['instanceId']) && SOURCES.includes(source.category) && text(source.name, 100) &&
    (source.instanceId === undefined || text(source.instanceId, 128)) &&
    (expiresAtTick === undefined || typeof expiresAtTick === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(expiresAtTick)) &&
    (stacks === undefined || Number.isSafeInteger(stacks) && stacks > 0)
}
/** Read effects from outside these rules. One wrong entry refuses them all, because a partial list would hide something. */
export function readStatEffects(value: unknown): readonly StatEffect[] {
  if (!Array.isArray(value) || value.length > MAX_EFFECTS || !value.every(validEffect) || new Set(value.map(({ id }) => id)).size !== value.length) throw Error('Invalid stat effects')
  return value
}

export const helps = ({ stat, amount }: Pick<StatEffect, 'stat' | 'amount'>) => amount > 0 === (STATS[stat].better === 'higher')
/** Effects that still act at a tick of Core's clock, by the stat that they change. Nothing is added up across them. */
export function effectsByStat(effects: readonly StatEffect[], tick: number): readonly (readonly [StatId, readonly StatEffect[]])[] {
  const active = effects.filter(({ expiresAtTick }) => expiresAtTick === undefined || Number(expiresAtTick) > tick)
  return STAT_IDS.map(id => [id, active.filter(({ stat }) => stat === id)] as const).filter(([, list]) => list.length > 0)
}

/** What Core knows about one character. A part that is missing is unknown and gets no reading. */
export interface CharacterCondition {
  /** Health in HP, and the food and the rest left from 0 to 1. */
  readonly vitals?: { readonly health: number; readonly hunger: number; readonly fatigue: number } | undefined
  readonly equipment?: EquipmentState | undefined
  /** How many upgrades of the gathering tool the character learned. */
  readonly toolUpgrades?: number | undefined
  /** Buildup from 0 to 100. */
  readonly exposure?: { readonly radiation: number; readonly poison: number } | undefined
}

const lossOf = (factor: number) => Math.round((factor - 1) * 100)

/** Values and their causes by the rules that Core itself applies at every tick. */
export function characterStats({ vitals, equipment, toolUpgrades, exposure }: CharacterCondition): { readonly readings: StatReadings; readonly effects: readonly StatEffect[] } {
  const readings: Partial<Record<StatId, StatReading>> = {}, effects: StatEffect[] = []
  if (vitals) {
    const needs = { health: vitals.health, hunger: Math.round(vitals.hunger * METER), fatigue: Math.round(vitals.fatigue * METER) }
    const { movement, miningUnits } = survivalPolicy(needs), factors = needFactors(needs)
    readings.health = { current: vitals.health, min: 0, max: MAX_HEALTH }
    for (const need of ['hunger', 'fatigue'] as const) readings[need] = { current: vitals[need] * 100, min: 0, max: 100 }
    readings['movement-speed'] = { current: WALK_SPEED_MPS * movement, base: WALK_SPEED_MPS }
    if (toolUpgrades !== undefined) readings['gathering-speed'] = { current: gatheringWork(toolUpgrades, miningUnits) / BASE_MINING_WORK, base: gatheringWork(toolUpgrades) / BASE_MINING_WORK }
    // Nothing helps or slows the dead.
    if (needs.health > 0) for (const need of ['hunger', 'fatigue'] as const) {
      const source = { category: 'condition', name: STATS[need].label } as const
      const slows = [['movement-speed', lossOf(factors[need].movement)], ['gathering-speed', lossOf(factors[need].workQuarters / 4)]] as const
      for (const [stat, amount] of slows) if (amount) effects.push({ id: `${need}:${stat}`, stat, source, amount, unit: '%' })
    }
    if (needs.health > 0 && needs.hunger === 0) effects.push({ id: 'hunger:health-rate', stat: 'health-rate', source: { category: 'condition', name: 'Starvation' }, amount: -3600 / STARVATION_TICKS, unit: 'HP/min' })
  }
  if (toolUpgrades) effects.push({ id: 'learned:gathering-speed', stat: 'gathering-speed', source: { category: 'learned', name: 'Gathering tool upgrade' },
    amount: lossOf(gatheringWork(toolUpgrades) / BASE_MINING_WORK), unit: '%' })
  if (equipment) {
    const total: Record<HazardType, number> = { temperature: 0, radiation: 0, poison: 0 }
    for (const { id, definitionId } of functioningEquipment(equipment)) {
      const { hazard, protection } = GEAR_DEFINITIONS[definitionId]!
      total[hazard!] += protection
      effects.push({ id: `gear:${id}`, stat: `${hazard!}-protection`, source: { category: 'gear', name: gearName(definitionId), instanceId: id }, amount: protection, unit: 'HP/s' })
    }
    for (const hazard of HAZARD_TYPES) readings[`${hazard}-protection`] = { current: total[hazard], min: 0 }
  }
  if (exposure) for (const type of ['radiation', 'poison'] as const) readings[`${type}-exposure`] = { current: exposure[type], min: 0, max: 100 }
  return { readings, effects }
}
