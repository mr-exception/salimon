import { GEAR_DEFINITIONS } from '../crafting/equipment'
import { COUNTED_GEAR_INGREDIENTS } from '../crafting/gear-recipes'
import { GATHERING_TOOL_ID, MARKER_KIT_ID, RATION_ID } from '../crafting/scoutFabricator'
import { UTILITY_LOCKER } from '../ship/utility-locker'
import { compileLootRetention } from './valuation'

/** The undivided structure of a destroyed Scout. */
export const SCOUT_STRUCTURE = 'scout:v1'
const dayTicks = 86_400 * 60
const grade = (id: string, minimumScore: number, days: number | null) =>
  ({ id, minimumScore: String(minimumScore), lifetimeTicks: days === null ? null : days * dayTicks, allowExpiry: days !== null })

/** One gathered item is worth 10 points, and made things are worth what went into them. */
const gathered = 10
const gear = Object.entries(GEAR_DEFINITIONS).map(([id, { tier = 1 }]) => {
  const { mineral = 0, biomass = 0 } = COUNTED_GEAR_INGREDIENTS[id]!
  return [id, { base: (mineral + biomass) * gathered, rarity: (['uncommon', 'rare', 'epic'] as const)[tier - 1]!, upgradeRank: 0, specialWeight: 1 }] as const
})
const { mineral, biomass } = UTILITY_LOCKER.ingredients
const common = { rarity: 'common', upgradeRank: 0, specialWeight: 1 }

/** Grades of the live world (#1282), with the lifetimes that the owner approved on 2026-12-21. */
export const LIVE_LOOT_POLICY = {
  version: 'live-loot:v3',
  items: { mineral: { base: gathered, ...common }, biomass: { base: gathered, ...common }, [RATION_ID]: { base: gathered, ...common },
    [MARKER_KIT_ID]: { base: gathered, ...common }, [GATHERING_TOOL_ID]: { base: gathered, ...common }, ...Object.fromEntries(gear),
    // Destroyed parts count half, by the condition floor below.
    [SCOUT_STRUCTURE]: { base: 200, ...common }, [UTILITY_LOCKER.definitionId]: { base: (mineral + biomass) * gathered, ...common } },
  rarityWeights: { common: 1, uncommon: 2, rare: 5, epic: 20, legendary: 5_000 },
  upgradeWeight: 500,
  conditionFloorPermille: 500,
  grades: [grade('common', 0, 1), grade('uncommon', 100, 7), grade('rare', 500, 30), grade('epic', 2_500, 90), grade('legendary', 50_000, 365)],
  // Only measured. Crowding never removes anything.
  pressure: { records: 10_000, grams: 1_000_000_000 },
} as const

export const liveLootRetention = () => compileLootRetention(LIVE_LOOT_POLICY, [SCOUT_STRUCTURE, UTILITY_LOCKER.definitionId])

/** Nothing disappears while someone is this close to it. */
export const LOOT_WATCHED_M = 100
