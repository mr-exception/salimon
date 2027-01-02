import { canonicalDigest } from '../canonical'
import { aliasKey, noDetails, type Alias, type Basis, type CatalogRecord, type Quantity, type QuantityName } from '../records'
import type { Adapter, Issue } from './adapter'
import { MalformedSource, optionalNumber, readCsv } from './csv'

const source = 'nasa-exoplanets-ps', degree = Math.PI / 180
// Nominal values of IAU 2015 resolution B3 with G = 6.6743e-11, as the archive uses them.
const JUPITER_KG = 1.2668653e17 / 6.6743e-11, JUPITER_M = 7.1492e7, SUN_KG = 1.3271244e20 / 6.6743e-11, SUN_M = 6.957e8, AU = 149_597_870_700

/** Columns of one published solution, the name and unit here, and how the value is known.
 * A mass, a size or an axis needs a model of the star, so it is inferred from what was measured. */
const values: readonly (readonly [column: string, name: QuantityName, unit: number, basis: Basis])[] = [
  ['pl_massj', 'massKg', JUPITER_KG, 'inferred'], ['pl_msinij', 'minimumMassKg', JUPITER_KG, 'inferred'], ['pl_radj', 'radiusM', JUPITER_M, 'inferred'],
  ['pl_orbper', 'orbitalPeriodS', 86_400, 'observed'], ['pl_orbsmax', 'semiMajorAxisM', AU, 'inferred'], ['pl_orbeccen', 'eccentricity', 1, 'observed'], ['pl_orbincl', 'inclinationRad', degree, 'observed'],
  ['pl_orblper', 'periapsisArgumentRad', degree, 'observed'], ['pl_orbtper', 'periapsisTimeJd', 1, 'observed'], ['st_mass', 'hostMassKg', SUN_KG, 'inferred'], ['st_rad', 'hostRadiusM', SUN_M, 'inferred'],
]
const text = ['pl_name', 'hostname', 'default_flag', 'gaia_dr3_id', 'pl_refname', 'sy_snum', 'sy_dist'] as const
/** Whether a planet goes around both stars of a pair. The archived answers that tests use were asked without it. */
const circumbinary = 'cb_flag'
const columns = [...text, ...values.flatMap(([column]) => [column, column + 'err1', column + 'err2', column + 'lim'])]

/** Planets of stars within this distance. */
export interface ExoplanetParameters { readonly maximumDistancePc: number }
type Row = Readonly<Record<string, string>>

const marks: Readonly<Record<string, string>> = { acute: '\u0301', grave: '\u0300', uml: '\u0308', tilde: '\u0303', circ: '\u0302', cedil: '\u0327', caron: '\u030c', ring: '\u030a' }
/** The name and the address of the paper that a solution comes from. */
export function reference(refname: string) {
  const title = refname.replace(/<[^>]*>/g, '').replace(/&([A-Za-z])(acute|grave|uml|tilde|circ|cedil|caron|ring);/g, (_, letter: string, mark: string) => letter + marks[mark]!).replaceAll('&amp;', '&').normalize('NFC').trim(), link = /href=["']?(https?:\/\/[^\s"'>]+)/.exec(refname)?.[1]
  if (!title) return null
  const slug = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
  return { id: `nasa-ps.${slug || 'paper'}.${canonicalDigest('record', ['reference', refname]).slice(0, 8)}`, attribution: `${title}${link ? ', ' + link : ''}, through the NASA Exoplanet Archive` }
}

/** The values of one paper, or the reason why they cannot be one solution. */
function solution(row: Row, from: string): CatalogRecord['quantities'] | string {
  const result: Partial<Record<QuantityName, Quantity>> = {}
  for (const [column, name, unit, basis] of values) {
    let numbers: (number | null)[]
    try { numbers = [column, column + 'err1', column + 'err2', column + 'lim'].map(key => optionalNumber(row[key])) } catch { return 'not_a_number' }
    const [value, up, down, limit] = numbers as [number | null, number | null, number | null, number | null]
    if (value === null) continue
    if (up !== null && up < 0 || down !== null && down > 0) return 'invalid_error:' + name
    if (limit !== null && ![-1, 0, 1].includes(limit)) return 'invalid_limit:' + name
    if (name === 'eccentricity' ? value < 0 || value >= 1 : name === 'inclinationRad' ? value < 0 || value > 180 : name !== 'periapsisArgumentRad' && value <= 0) return 'invalid_value:' + name
    // The archive writes an unknown error also as zero.
    const known = up !== null && down !== null && (up > 0 || down < 0)
    result[name] = { value: value * unit, basis, from, interval: known ? [(value + down) * unit, (value + up) * unit] : null, ...(limit && { limit: limit > 0 ? 'upper' : 'lower' }) }
  }
  return result
}

/** Planets of other stars from the table of published solutions. Each planet has the one solution that the archive recommends, so no value is mixed from several papers. */
export const exoplanetAdapter: Adapter<ExoplanetParameters> = {
  id: 'nasa-exoplanets-ps-v1', provider: 'nasa-exoplanet-archive', hosts: ['exoplanetarchive.ipac.caltech.edu'], minimumIntervalMs: 2000,
  source: { id: source, release: 'ps', use: 'unreviewed',
    attribution: 'NASA Exoplanet Archive, operated by Caltech under contract with NASA under the Exoplanet Exploration Program. Table PS. https://exoplanetarchive.ipac.caltech.edu/docs/acknowledge.html' },
  models: [],
  check(value) {
    const { maximumDistancePc, ...rest } = value as ExoplanetParameters
    if (Object.keys(rest).length || !Number.isFinite(maximumDistancePc) || maximumDistancePc < 1 || maximumDistancePc > 200) throw Error('Exoplanet import needs a maximum distance from 1 to 200 pc')
    return { maximumDistancePc }
  },
  first: 'count',
  request({ maximumDistancePc }, cursor) {
    const query = `select ${cursor === 'count' ? 'count(*) as n' : [...columns, circumbinary].join(',')} from ps where default_flag=1 and sy_dist<=${maximumDistancePc}${cursor === 'count' ? '' : ' order by pl_name'}`
    return { url: 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync?' + new URLSearchParams({ query, format: 'csv' }).toString() }
  },
  read(body, cursor) {
    if (cursor === 'count') {
      const { columns: [name], rows: [row, ...more] } = readCsv(body, [])
      if (!row || more.length || !/^\d{1,6}$/.test(row[name!]!)) throw new MalformedSource('Invalid count')
      const expected = Number(row[name!])
      return { rows: 0, next: expected ? 'all' : null, expected }
    }
    const { rows } = readCsv(body, columns)
    if (rows.some(row => row.default_flag !== '1' || !row.pl_name || !row.hostname)) throw new MalformedSource('Row that was not asked for')
    return { rows: rows.length, next: null }
  },
  async assemble(pages, _parameters, published) {
    const issues: Issue[] = [], planets = new Map<string, Row>(), names = new Map<string, Set<string>>(), hosts = new Map<string, Set<string>>()
    const refuse = (id: string, outcome: Issue['outcome'], reason: string) => { issues.push({ id, outcome, reason }) }
    const broken = new Set<string>(), key = (row: Row) => JSON.stringify(columns.map(name => row[name]))
    for (const row of pages.filter(({ cursor }) => cursor !== 'count').flatMap(({ text }) => readCsv(text, columns).rows)) {
      const before = planets.get(row.pl_name!)
      if (before && key(before) !== key(row)) broken.add(row.pl_name!)
      planets.set(row.pl_name!, row)
      const gaia = row.gaia_dr3_id!.trim()
      names.set(row.hostname!, (names.get(row.hostname!) ?? new Set()).add(gaia))
      if (gaia) hosts.set(gaia, (hosts.get(gaia) ?? new Set()).add(row.hostname!))
    }
    const aliasOf = (gaia: string): Alias | null => { const id = /^Gaia DR3 ([1-9]\d{0,18})$/.exec(gaia)?.[1]; return id ? { source: 'gaia', release: 'dr3', id } : null }
    const stars = await published([...hosts.keys()].map(aliasOf).filter(alias => alias !== null))
    const records: CatalogRecord[] = [], references = new Map<string, { id: string; attribution: string }>()
    for (const [name, row] of [...planets].sort(([a], [b]) => a < b ? -1 : 1)) {
      const gaia = row.gaia_dr3_id!.trim(), alias = aliasOf(gaia), paper = reference(row.pl_refname!)
      if (broken.has(name)) { refuse(name, 'quarantined', 'conflicting_rows'); continue }
      if (names.get(row.hostname!)!.size > 1 || (hosts.get(gaia)?.size ?? 0) > 1) { refuse(name, 'quarantined', 'ambiguous_host'); continue }
      if (gaia && !alias) { refuse(name, 'quarantined', 'invalid_host_name'); continue }
      if (!alias) { refuse(name, 'unplaced', 'host_without_gaia_name'); continue }
      if (!paper) { refuse(name, 'quarantined', 'no_reference'); continue }
      const star = stars.get(aliasKey(alias))
      if (star?.kind !== 'star') { refuse(name, 'unplaced', 'host_not_in_catalog'); continue }
      const quantities = solution(row, paper.id)
      if (typeof quantities === 'string') { refuse(name, 'quarantined', quantities); continue }
      references.set(paper.id, paper)
      records.push({ schema: 1, ...noDetails, id: `${star.systemId}.p${canonicalDigest('record', ['identity', 'nasa-exoplanets', name]).slice(0, 12)}`, kind: 'planet', systemId: star.systemId, parentId: row[circumbinary] === '1' ? star.systemId : star.id,
        name, basis: 'observed', aliases: [{ source: 'nasa-exoplanets', release: 'ps', id: name }], quantities })
    }
    return { records, issues, references: [...references.values()] }
  },
}
