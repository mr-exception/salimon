import { canonicalDigest } from '../canonical'
import { frame } from '../coordinates'
import { distanceFromParallax, epochOfJulianDay, julianDayTtFromTcb, placeStar } from '../astrometry'
import { REFERENCE_EPOCH, noDetails, quantity, type Basis, type CatalogRecord, type Quantity } from '../records'
import { importSources, type Adapter, type Issue, type Page } from './adapter'
import { MalformedSource, optionalNumber, readCsv } from './csv'

const source = 'gaia-dr3', distanceModel = 'parallax-distance-v1'
const columns = ['source_id', 'ref_epoch', 'ra', 'ra_error', 'dec', 'dec_error', 'parallax', 'parallax_error', 'pmra', 'pmra_error', 'pmdec', 'pmdec_error',
  'radial_velocity', 'radial_velocity_error', 'ruwe', 'duplicated_source', 'phot_g_mean_mag'] as const
const extra = ['teff_gspphot'] as const
const rowsPerPage = 1000
/** What a star needs to get a place. Anything less stays a direction on the sky, and no distance is made up for it. */
export const gaiaQuality = { parallaxOverError: 10, ruwe: 1.4 } as const

/** All sources with at least this parallax, so within a distance of the Sun. */
export interface GaiaParameters { readonly minimumParallaxMas: number }

const where = ({ minimumParallaxMas }: GaiaParameters) => `parallax >= ${minimumParallaxMas}`

/** One permanent name for a star, made from the first source that named it. A later release adds an alias and keeps the name. */
export const realSystemId = (alias: { readonly source: string; readonly release: string; readonly id: string }) =>
  'salimon-real:s' + canonicalDigest('record', ['identity', alias.source, alias.release, alias.id]).slice(0, 20)

/** What one row tells, or why it cannot be used. */
export function gaiaStar(row: Readonly<Record<string, string>>): { readonly system: CatalogRecord; readonly star: CatalogRecord } | Issue {
  const id = row.source_id ?? ''
  if (!/^[1-9]\d{0,18}$/.test(id)) throw new MalformedSource('Invalid source name')
  const refuse = (outcome: Issue['outcome'], reason: string): Issue => ({ id, outcome, reason })
  let values: Record<string, number | null>
  try { values = Object.fromEntries([...columns, ...extra].filter(name => name !== 'source_id' && name !== 'duplicated_source').map(name => [name, optionalNumber(row[name])])) } catch { return refuse('quarantined', 'not_a_number') }
  const { ref_epoch: year, ra, dec, parallax, parallax_error: parallaxError, pmra, pmdec, radial_velocity: radial, ruwe } = values as Record<string, number | null>
  if (!['true', 'false'].includes((row.duplicated_source ?? '').toLowerCase())) return refuse('quarantined', 'invalid_flag')
  if (Object.entries(values).some(([name, value]) => name.endsWith('_error') && value !== null && value < 0)) return refuse('quarantined', 'negative_error')
  if (year == null || ra == null || dec == null || ra < 0 || ra >= 360 || dec < -90 || dec > 90 || year !== 2016) return refuse('quarantined', 'invalid_direction')
  if ((pmra === null) !== (pmdec === null)) return refuse('quarantined', 'incomplete_motion')
  if (row.duplicated_source!.toLowerCase() === 'true') return refuse('quarantined', 'duplicated_source')
  if (parallax == null || parallaxError == null) return refuse('unplaced', 'no_parallax')
  if (parallax <= 0) return refuse('unplaced', 'parallax_not_positive')
  if (!(parallaxError > 0) || parallax / parallaxError < gaiaQuality.parallaxOverError) return refuse('unplaced', 'parallax_uncertain')
  if (ruwe == null || ruwe > gaiaQuality.ruwe) return refuse('unplaced', 'poor_astrometry')

  const observed = (name: string, scale = 1): Quantity | undefined => {
    const value = values[name], error = values[name + '_error'] ?? null
    if (value == null) return undefined
    return quantity(value * scale, 'observed', source, error === null ? null : [(value - error) * scale, (value + error) * scale])
  }
  const errorDeg = (name: 'ra' | 'dec') => {
    const error = values[name + '_error'], value = values[name]!
    return quantity(value, 'observed', source, error == null ? null : [value - error / 3_600_000, value + error / 3_600_000])
  }
  const distanceM = distanceFromParallax(parallax), nearest = distanceFromParallax(parallax + parallaxError), farthest = distanceFromParallax(parallax - parallaxError)
  const epoch = epochOfJulianDay(julianDayTtFromTcb(2_451_545 + (year - 2000) * 365.25))
  const { position, velocityMps } = placeStar({ raDeg: ra, decDeg: dec, distanceM, pmRaMasPerYr: pmra ?? null, pmDecMasPerYr: pmdec ?? null, radialVelocityMps: radial == null ? null : radial * 1000, epoch })
  const alias = { source: 'gaia', release: 'dr3', id }, systemId = realSystemId(alias)
  const quantities = Object.fromEntries(Object.entries({
    distanceM: quantity(distanceM, 'inferred', distanceModel, [nearest, farthest]),
    rightAscensionDeg: errorDeg('ra'), declinationDeg: errorDeg('dec'), parallaxMas: observed('parallax'), properMotionRaMasPerYr: observed('pmra'), properMotionDecMasPerYr: observed('pmdec'),
    radialVelocityMps: observed('radial_velocity', 1000), apparentMagnitudeG: observed('phot_g_mean_mag'),
    // Gaia fits this one with models of atmospheres.
    temperatureK: values.teff_gspphot == null ? undefined : quantity(values.teff_gspphot, 'inferred', source),
  }).filter(([, value]) => value !== undefined)) as CatalogRecord['quantities']
  const inferred: Basis = 'inferred'
  return {
    // The system is a conclusion from one star. Companions are not resolved here.
    system: { schema: 1, ...noDetails, id: systemId, kind: 'system', systemId, parentId: null, basis: inferred, aliases: [{ source: 'gaia-system', release: 'dr3', id }],
      state: { frame, epoch: REFERENCE_EPOCH, position, velocityMps, basis: inferred, from: distanceModel, errorM: farthest - distanceM } },
    star: { schema: 1, ...noDetails, id: systemId + '.a', kind: 'star', systemId, parentId: systemId, basis: 'observed', aliases: [alias], quantities },
  }
}

export const isIssue = (value: object): value is Issue => 'outcome' in value

/** Stars near the Sun from the Gaia archive of ESA. Pages go by source name, so a repeated or interrupted import reads the same rows. */
export const gaiaAdapter: Adapter<GaiaParameters> = {
  ...importSources.gaia, hosts: ['gea.esac.esa.int'], minimumIntervalMs: 2000,
  source: { id: source, release: 'dr3', attribution: 'ESA Gaia mission, Gaia DPAC. Gaia Collaboration, Vallenari et al. (2023), A&A 674, A1. https://www.cosmos.esa.int/web/gaia/credits', use: 'unreviewed' },
  models: [distanceModel],
  check(value) {
    const { minimumParallaxMas, ...rest } = value as GaiaParameters
    // Farther out the rows are more than one job may read.
    if (Object.keys(rest).length || !Number.isFinite(minimumParallaxMas) || minimumParallaxMas < 20 || minimumParallaxMas > 1000) throw Error('Gaia import needs a minimum parallax from 20 to 1000 mas')
    return { minimumParallaxMas }
  },
  /** The first request counts the rows, so that an answer that ends early does not pass for a complete one. */
  first: 'count',
  request(parameters, cursor) {
    const query = cursor === 'count' ? `SELECT COUNT(*) AS n FROM gaiadr3.gaia_source WHERE ${where(parameters)}`
      : `SELECT TOP ${rowsPerPage} ${[...columns, ...extra].join(',')} FROM gaiadr3.gaia_source WHERE ${where(parameters)} AND source_id > ${cursor} ORDER BY source_id`
    return { url: 'https://gea.esac.esa.int/tap-server/tap/sync', body: new URLSearchParams({ REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'csv', QUERY: query }).toString() }
  },
  read(text, cursor) {
    if (cursor === 'count') {
      const { rows: [row, ...more] } = readCsv(text, ['n'])
      if (!row || more.length || !/^\d{1,9}$/.test(row.n!)) throw new MalformedSource('Invalid count')
      return { rows: 0, next: Number(row.n) ? '0' : null, expected: Number(row.n) }
    }
    const { rows } = readCsv(text, columns)
    let last = BigInt(cursor)
    for (const { source_id: id } of rows) {
      if (!/^[1-9]\d{0,18}$/.test(id!) || BigInt(id!) <= last) throw new MalformedSource('Rows out of order')
      last = BigInt(id!)
    }
    if (rows.length > rowsPerPage) throw new MalformedSource('More rows than asked for')
    return { rows: rows.length, next: rows.length === rowsPerPage ? String(last) : null }
  },
  async assemble(pages: readonly Page[]) {
    return gaiaRecords(pages.filter(({ cursor }) => cursor !== 'count').flatMap(({ text }) => readCsv(text, columns).rows))
  },
}

/** The stars of these rows. The result does not depend on their order, and a name with two different rows is used for neither. */
export function gaiaRecords(rows: readonly Readonly<Record<string, string>>[]) {
  const seen = new Map<string, { readonly text: string; readonly found: ReturnType<typeof gaiaStar> }>(), issues: Issue[] = []
  for (const row of rows) {
    const text = JSON.stringify([...columns, ...extra].map(name => row[name] ?? '')), id = row.source_id!, before = seen.get(id)
    if (!before) seen.set(id, { text, found: gaiaStar(row) })
    else if (before.text !== text) seen.set(id, { text: '', found: { id, outcome: 'quarantined', reason: 'conflicting_rows' } })
  }
  const records: CatalogRecord[] = []
  for (const { found } of [...seen].sort(([a], [b]) => a < b ? -1 : 1).map(([, value]) => value)) {
    if (isIssue(found)) issues.push(found)
    else records.push(found.system, found.star)
  }
  return { records, issues }
}
