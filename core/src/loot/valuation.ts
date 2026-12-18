import { createHash } from 'node:crypto'
import { requireLifecycleIds } from '../characters/run-persistence'
import { WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { GEAR_DEFINITIONS } from '../crafting/equipment'
import { decode } from '../crafting/exact'
import { nonnegative } from '../ship/ship-custody'

interface ItemValue {
  readonly base: number
  readonly rarity: string
  readonly upgradeRank: number
  readonly specialWeight: number
}

interface Grade {
  readonly id: string
  readonly minimumScore: string
  readonly lifetimeTicks: number | null
  readonly allowExpiry: boolean
}

export interface RetentionConfig {
  readonly version: string
  readonly items: Readonly<Record<string, ItemValue>>
  readonly rarityWeights: Readonly<Record<string, number>>
  readonly upgradeWeight: number
  readonly conditionFloorPermille: number
  readonly grades: readonly Grade[]
  readonly pressure: { readonly records: number; readonly grams: number }
}

interface Subject {
  readonly definitionId: string
  readonly count: number
  readonly instanceId?: string
  readonly conditionPermille?: number
  readonly upgradeRank?: number
}

export interface Valuation {
  readonly policyVersion: string
  readonly policyDigest: string
  readonly score: string
  readonly grade: string | null
  readonly expiresAtTick: string | null
  readonly canExpire: boolean
  readonly unknownDefinitions: readonly string[]
  readonly inputs: readonly (Subject & Partial<ItemValue> & { readonly contribution?: string; readonly rarityWeight?: number })[]
}

const decimal = (value: string) => typeof value === 'string' && /^(0|[1-9][0-9]{0,63})$/.test(value)
const positive = (n: unknown) => typeof n === 'number' && nonnegative(n) && n > 0
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const known = (key: string) => Object.hasOwn(WHOLE_ITEM_CATALOG, key) || Object.hasOwn(GEAR_DEFINITIONS, key)

function fields(value: object, ...expected: string[]) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== expected.sort().join(',')) throw Error('Invalid retention configuration fields')
}

export function compileLootRetention(input: RetentionConfig, additionalDefinitions: readonly string[] = []) {
  const config = structuredClone(input)
  fields(config, 'version', 'items', 'rarityWeights', 'upgradeWeight', 'conditionFloorPermille', 'grades', 'pressure')
  requireLifecycleIds(config.version)
  fields(config.pressure, 'records', 'grams')
  if (!config.items || !config.rarityWeights || Object.getPrototypeOf(config.items) !== Object.prototype ||
      Object.getPrototypeOf(config.rarityWeights) !== Object.prototype || !nonnegative(config.upgradeWeight) ||
      !nonnegative(config.conditionFloorPermille) || config.conditionFloorPermille > 1000 ||
      !positive(config.pressure.records) || !positive(config.pressure.grams)) throw Error('Invalid retention configuration')

  const rarities = Object.entries(config.rarityWeights).sort(([a], [b]) => order(a, b))
  for (const [id, weight] of rarities) {
    requireLifecycleIds(id)
    if (!positive(weight)) throw Error('Invalid rarity weight')
  }
  const extra = new Set(additionalDefinitions)
  requireLifecycleIds(...extra)
  const definitions = Object.entries(config.items).sort(([a], [b]) => order(a, b))
  for (const [id, value] of definitions) {
    fields(value, 'base', 'rarity', 'upgradeRank', 'specialWeight')
    if ((!known(id) && !extra.has(id)) || !nonnegative(value.base) || !Object.hasOwn(config.rarityWeights, value.rarity) ||
        !nonnegative(value.upgradeRank) || !positive(value.specialWeight)) throw Error('Invalid loot valuation definition')
  }
  if (!Array.isArray(config.grades) || !config.grades.length || config.grades[0]?.minimumScore !== '0') {
    throw Error('Retention grades require a zero threshold')
  }
  let previousScore = -1n
  let previousLifetime = 0
  let protectedGrade = false
  const gradeIds = new Set<string>()
  for (const grade of config.grades) {
    fields(grade, 'id', 'minimumScore', 'lifetimeTicks', 'allowExpiry')
    requireLifecycleIds(grade.id)
    if (!decimal(grade.minimumScore) || BigInt(grade.minimumScore) <= previousScore || gradeIds.has(grade.id) ||
        typeof grade.allowExpiry !== 'boolean' || (grade.lifetimeTicks === null ? grade.allowExpiry :
          !positive(grade.lifetimeTicks) || grade.lifetimeTicks < previousLifetime) ||
        (protectedGrade && grade.allowExpiry)) throw Error('Invalid retention grade order or expiry')
    gradeIds.add(grade.id)
    previousScore = BigInt(grade.minimumScore)
    previousLifetime = grade.lifetimeTicks ?? Infinity
    protectedGrade ||= !grade.allowExpiry
  }
  const descendingGrades = [...config.grades].reverse()
  const digest = createHash('sha256').update(JSON.stringify([
    config.version, config.upgradeWeight, config.conditionFloorPermille, config.pressure.records, config.pressure.grams,
    rarities, definitions.map(([id, value]) => [id, value.base, value.rarity, value.upgradeRank, value.specialWeight]),
    config.grades.map(grade => [grade.id, grade.minimumScore, grade.lifetimeTicks, grade.allowExpiry]),
  ])).digest('hex')

  return Object.freeze({
    version: config.version,
    digest,
    pressure: Object.freeze({ ...config.pressure }),
    evaluate(subjects: readonly Subject[], createdTick: string): Valuation {
      if (!decimal(createdTick)) throw Error('Invalid loot creation tick')
      let score = 0n
      const unknown = new Set<string>()
      const inputs = [...subjects].sort((a, b) => order(a.definitionId, b.definitionId) ||
        order(a.instanceId ?? '', b.instanceId ?? '')).map(subject => {
        const { definitionId, count, conditionPermille = 1000 } = subject
        if (!positive(count) || !nonnegative(conditionPermille) || conditionPermille > 1000) throw Error('Invalid valuation input')
        const value = Object.hasOwn(config.items, definitionId) && config.items[definitionId]
        if (!value) {
          unknown.add(definitionId)
          return { ...subject }
        }
        const rarityWeight = config.rarityWeights[value.rarity]!
        const floor = BigInt(config.conditionFloorPermille)
        const condition = floor * 1000n + (1000n - floor) * BigInt(conditionPermille)
        const upgradeRank = subject.upgradeRank ?? value.upgradeRank
        if (!nonnegative(upgradeRank)) throw Error('Invalid valuation upgrade rank')
        const upgrade = 1000n + BigInt(config.upgradeWeight) * BigInt(upgradeRank)
        const contribution = BigInt(value.base) * BigInt(rarityWeight) * BigInt(count) *
          condition * upgrade * BigInt(value.specialWeight) / 1_000_000_000n
        score += contribution
        return { ...subject, ...value, upgradeRank, rarityWeight, contribution: String(contribution) }
      })
      const grade = subjects.length && !unknown.size ?
        descendingGrades.find(candidate => score >= BigInt(candidate.minimumScore)) : undefined
      const expiresAtTick = grade?.lifetimeTicks == null ? null : String(BigInt(createdTick) + BigInt(grade.lifetimeTicks))
      return { policyVersion: config.version, policyDigest: digest, score: String(score), grade: grade?.id ?? null,
        expiresAtTick, canExpire: !!grade?.allowExpiry, unknownDefinitions: [...unknown], inputs }
    },
  })
}

export type LootRetention = ReturnType<typeof compileLootRetention>

export function checkPolicyVersion(policy: LootRetention, previous: Valuation | undefined) {
  if (previous?.policyVersion === policy.version && previous.policyDigest !== policy.digest) {
    throw Error('Retention configuration changed without a new version')
  }
}

export function lootSubjects(loot: { readonly items: Readonly<Record<string, number>>;
  readonly equipment: readonly { readonly definitionId: string; readonly id: string; readonly remaining: string }[] }): Subject[] {
  return [
    ...Object.entries(loot.items).map(([definitionId, count]) => ({ definitionId, count })),
    ...loot.equipment.map(({ definitionId, id, remaining }) => {
      const [numerator, denominator] = decode(remaining)
      if (numerator < 0n || numerator > 1000n * denominator) throw Error('Invalid equipment condition')
      return { definitionId, count: 1, instanceId: id, conditionPermille: Number(numerator / denominator) }
    }),
  ]
}
