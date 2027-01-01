// Made-up game records for the browser tests, in the shape that Core stores.
const { freshEquipment } = require('../../../core/dist/crafting/equipment')
const { starterSiteKeys } = require('../../../core/dist/characters/canonical-starter-allocation')
const { openCelestialCatalog } = require('../../../core/dist/world/catalog')
const { insertRecords, planetFrame, starterRecords } = require('../../../core/test/admin/records.cjs')

const id = (kind, number) => `0000000${kind}-0000-4000-8000-` + String(number).padStart(12, '0')
const day = 86_400_000

exports.seed = async db => {
  const start = Date.now() - 40 * day
  const account = (number, username, values = {}) => {
    const createdAt = new Date(start + number * 3_600_000)
    return { _id: id(1, number), username, usernameKey: username.toLowerCase(), emailKey: username.toLowerCase() + '@example.test', createdAt, verificationDeadline: new Date(+createdAt + 7 * day),
      emailVerifiedAt: createdAt, passwordHash: 'must-never-show', termsVersion: '1', privacyVersion: '1', status: 'active', ...values }
  }
  const soon = new Date(Date.now() + 3 * day)
  await db.collection('accounts').insertMany([
    ...Array.from({ length: 40 }, (_, number) => account(number, 'Pilot_' + String(number).padStart(2, '0'))),
    account(100, 'Morgan'), account(101, 'Fresh', { emailVerifiedAt: undefined, verificationDeadline: soon }), account(102, 'Blocked', { status: 'suspended' }),
    account(103, 'Leaving', { status: 'deleted', deletionDeadline: soon }),
  ])
  await db.collection('auth_identities').insertOne({ _id: id(2, 1), accountId: id(1, 100), issuer: 'https://accounts.google.com', subject: 'must-never-show', createdAt: new Date() })
  const session = (number, values) => ({ _id: id(3, number), accountId: id(1, 100), familyId: 'must-never-show', refreshHash: 'must-never-show' + number, createdAt: new Date(start + number * 1000), expiresAt: soon, ...values })
  await db.collection('sessions').insertMany([session(1, { revokedAt: new Date(start + 5000) }), session(2, { lastRefreshedAt: new Date() })])
  const vitals = { hunger: 1_944_000, fatigue: 3_888_000, health: 150, activeTicks: 0, starvationTicks: 0, recoveryTicks: 0, offlineAtMs: 0 }
  const run = (name, values, owner = 100) => starterRecords({ runId: 'run:' + name, shipId: 'ship:run:' + name, podId: 'pod-of-' + name, accountId: id(1, owner), run: values })
  const first = await run('first', { status: 'dead' }), second = await run('second', { vitals })
  Object.assign(first, { ship_custody: undefined, spawn_bindings: undefined, stasis_pods: { ...first.stasis_pods, status: 'destroyed' } })
  Object.assign(second.characters.carried.inventory, { items: { mineral: 7, 'gathering-tool': 1 }, equipment: freshEquipment() })
  await insertRecords(db, [first, second, ...await Promise.all(Array.from({ length: 30 }, (_, number) => run('third-' + String(number).padStart(2, '0'), {}, number)))])
  await db.collection('ship_terminal_outcomes').insertOne({ _id: 'ship:run:first', version: 1, regionId: 'starter-region', wreckId: 'wreck:first' })
  await db.collection('wreck_custody').insertOne({ _id: 'wreck:first', version: 1, shipId: 'ship:run:first', regionId: 'starter-region', pose: planetFrame([10.5, 6371000.25, -3]), parts: [] })
  await db.collection('character_terminal_outcomes').insertOne({ _id: 'run:first', version: 1, cause: 'starvation', tick: { tick: '1' }, revision: 1 })
  const [{ id: planet, regionId, siteIds }] = (await openCelestialCatalog()).startingPlanets
  await db.collection('starter_site_reservations').insertMany(siteIds.slice(0, 3).map(site => ({ _id: starterSiteKeys(planet, regionId, site)[0], shipId: 'must-never-show' })))
  const mail = (number, values) => ({ _id: id(4, number), accountId: id(1, 100), kind: 'verification', status: 'sent', outcome: 'accepted', attempts: 1, createdAt: new Date(start + number * 1000), nextAttemptAt: new Date(start),
    providerMessageId: 'must-never-show', ...values })
  await db.collection('mail_outbox').insertMany([...Array.from({ length: 30 }, (_, number) => mail(number)), mail(40, { kind: 'reset', status: 'pending', outcome: 'retry', nextAttemptAt: soon, payload: 'must-never-show' }),
    mail(41, { kind: 'suspicious-login', status: 'failed', outcome: 'suppressed' })])
}

/** What a Core with the game and one mail role knows about itself. */
exports.health = {
  database: async () => true, mail: () => ({ worker: 'degraded' }),
  simulation: { ready: () => true, metrics: () => ({ 'starter-region': { tick: '9876543', ready: true, lagTicks: '0', queuedCommands: 2, reason: null, checkpointAgeMs: 2400, checkpointWriteMs: 31, checkpointFailedAttempts: 0 } }) },
}

/** The answers of a world in which the second character is walking in its ship, in orbit. */
exports.liveWorld = () => ({
  observedAt: new Date(), connected: 1,
  character: run => run === 'run:second' ? { connected: true, place: { kind: 'ship-local', regionId: 'starter-region', supportId: 'ship:run:second', position: [0.9, 0, -3.6] },
    condition: { health: 120, hunger: .25, fatigue: .75, radiation: 12.5, poison: 0 } } : undefined,
  ship: ship => ship === 'ship:run:second' ? { place: { kind: 'planet-fixed', regionId: 'starter-region', supportId: 'planet-1', position: [6471000.123456789, -0.0000001, 42] },
    motion: { status: 'orbit', velocityMps: [3000, 4000, 0] }, door: 'closed' } : undefined,
})
