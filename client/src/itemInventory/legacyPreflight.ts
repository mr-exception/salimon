import { integer, type ItemCatalog } from './ledger.ts'

interface FixtureBalance { itemId: string; grams: number }
interface LegacyFixture {
  format: 'r1-preflight-fixture'
  balances: FixtureBalance[]
  activeConversion: boolean
}

/** Diagnostic only, for an explicit synthetic format. No save writer or
 * migration output. Whole-count quotients do not authorize allocation. */
export function inspectLegacyFixture(bytes: Uint8Array, catalog: ItemCatalog) {
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as LegacyFixture
  if (data?.format !== 'r1-preflight-fixture' || !Array.isArray(data.balances) || typeof data.activeConversion !== 'boolean') {
    throw new Error('Unsupported preflight fixture')
  }
  const seen = new Set<string>()
  const balances = data.balances.map(({ itemId, grams }) => {
    integer(grams, 0)
    const item = catalog.get(itemId)
    if (item.unique || seen.has(itemId)) throw new Error('Unsupported legacy balance')
    seen.add(itemId)
    const unitMass = BigInt(item.unitGrams)
    return { itemId, originalGrams: BigInt(grams), quotient: BigInt(grams) / unitMass, residualGrams: BigInt(grams) % unitMass }
  })
  return {
    balances,
    activeConversionUnresolved: data.activeConversion,
    unresolved: data.activeConversion || balances.some(balance => balance.residualGrams !== 0n),
  }
}
