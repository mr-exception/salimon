// The universe as `migrate:universe` leaves it, with real bodies, and made-up imports, starts and planets around it.
const { migrateUniverse } = require('../../../core/dist/universe/baseline')

exports.starts = () => ({ begun: 12, withoutPlace: 1, recent: 12, p50Ms: 71, p95Ms: 100, p99Ms: 1230 })

exports.seedUniverse = async ({ db, config: { mongodbUri, mongodbDatabase }, repository }) => {
  await migrateUniverse({ mongodbUri, mongodbDatabase })
  await repository.applyIndexes()
  const now = Date.now(), at = hours => new Date(now - hours * 3_600_000)
  const job = (_id, adapter, provider, values) => ({ _id, adapter, provider, query: { text: 'must-never-show' }, cursor: 'must-never-show', base: { release: 'universe-v1', digest: 'd' }, rows: 2000, bytes: 1_000_000, attempts: 0, nextAttemptAt: at(1), lastFailure: null, lease: null, result: null, createdAt: at(9), updatedAt: at(3), ...values })
  await db.collection('universe_import_jobs').insertMany([
    job('gaia-first', 'gaia-dr3-stars-v1', 'esa-gaia', { status: 'staged', expected: 2000, result: { layer: 'gaia-layer', digest: 'd', records: 1990, kept: 2, proposals: 1, unplaced: 6, quarantined: 1 }, updatedAt: at(8) }),
    job('gaia-second', 'gaia-dr3-stars-v1', 'esa-gaia', { status: 'waiting', rows: 400, attempts: 3, lastFailure: 'rate_limited', nextAttemptAt: at(-1) }),
    job('planets-first', 'nasa-exoplanets-ps-v1', 'nasa-exoplanet-archive', { status: 'failed', attempts: 8, lastFailure: 'malformed' }),
  ])
  await db.collection('universe_quarantine').insertMany(Array.from({ length: 30 }, (_, number) => ({ _id: 'set-aside-' + String(number).padStart(2, '0'), job: 'gaia-first', id: 'salimon-real:gaia-dr3.' + number, outcome: number < 24 ? 'unplaced' : number < 29 ? 'quarantined' : 'proposal', reason: number < 24 ? 'no_distance' : 'duplicate', record: 'must-never-show' })))
  const place = (number, values) => ({ _id: 'start-' + number, bodyId: 'body', siteId: 'must-never-show', regionId: 'starter-s000007', place: 'open', state: 'ready', revision: 1, ...values })
  await db.collection('universe_starter_places').insertMany([...Array.from({ length: 8 }, (_, number) => place(number)), ...Array.from({ length: 3 }, (_, number) => place(10 + number, { state: 'claimed', claim: { runId: 'must-never-show' } })), place(20, { state: 'invalid' }),
    place(30, { regionId: 'starter-new', place: 'prepared' })])
  await db.collection('universe_starter_targets').insertOne({ _id: 'open', target: 10, regions: ['starter-s000007'], updatedAt: at(0) })
  const preparation = (_id, state, values) => ({ _id, state, attempts: 1, nextAttemptAt: at(2), reason: null, startedAt: at(2), finishedAt: at(2), durationMs: 2900, fence: 1, ...values })
  await db.collection('universe_starter_preparations').insertMany([preparation('planet-ready', 'ready'), preparation('planet-failed', 'failed', { reason: 'not_enough_bodies' }), preparation('planet-now', 'preparing', { finishedAt: null, durationMs: null })])
  const counts = { hits: 90, misses: 10, evictions: 0, weight: 50, entries: 10 }
  // Its lease is over, so nobody prepares, whatever it says.
  await db.collection('universe_starter_preparer').insertOne({ _id: 'preparer', owner: 'must-never-show', fence: 2, expiresAt: at(1), status: 'preparing', target: 2, releaseDigest: 'd', search: 1, lastReadyAt: at(2), lastFailure: { category: 'not_enough_bodies', at: at(2) }, cache: { sectors: counts, systems: counts }, updatedAt: at(1) })
  await db.collection('universe_neighborhoods').insertOne({ _id: 'around-new', neighborhood: { radiusM: 20 * 9_460_730_472_580_800, systems: 800, bodies: [], kinds: { system: 800, star: 900, planet: 3300 }, bases: { observed: 60, fictional: 4940 } } })
  await db.collection('universe_starting_worlds').insertOne({ _id: 'starter-new', bodyId: 'planet-ready', release: 'universe-v1', neighborhood: 'around-new', preparedAt: at(2), evidence: { sites: 16, gravityMps2: 5.1, flightShare: 0.4, podDays: 30, earthDistanceLy: 55.5 } })
}
