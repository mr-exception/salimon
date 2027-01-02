import type { AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MongoClient, type Db } from 'mongodb'
import { openAccountRepository } from './accounts/repository'
import { createRuntimeApp } from './app'
import { applyLifecycleIndexes } from './characters/run-persistence'
import { errorCategory } from './diagnostics'
import type { Finding } from './launch-check'
import { describeError } from './log'
import { openOnlineGameplay } from './online/gameplay'
import { physicalCheckpointStore } from './simulation/checkpoints'
import { migrateCriticalOperations } from './simulation/critical-operations'
import { openCheckpointedSimulation } from './simulation/runtime'
import type { worldEpochAfterTicks } from './world/epoch'
import { databaseWorlds } from './world/planet-migration'
import { databaseDocuments } from './world/stored-worlds'
import { worldReference } from './world/registry'

/** Check a backup that `scripts/restore-check.sh` restored into its own disposable MongoDB: the records, their indexes and
 * whether Core opens the world from them. It changes that database, so it takes no address and only connects to a server that the script made.
 * Usage: node dist/backup-check.js salimon-restore-<name> <database> */

const targetName = /^salimon-restore-[a-z0-9-]{1,40}$/
/** Without one of these a backup is not one of a running Core. */
const required = ['accounts', 'auth_identities', 'username_reservations', 'characters', 'character_ship_ownership', 'spawn_bindings', 'stasis_pods', 'simulation_metadata',
  'simulation_checkpoint_heads', 'simulation_checkpoint_manifests', 'simulation_checkpoint_chunks', 'simulation_critical_sequences']
const ioTimeoutMs = 5000

/** Only words that Core wrote itself. */
const reason = (error: unknown) => describeError(error).message ?? errorCategory(error)

async function indexesOf(db: Db) {
  const names = (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray()).map(({ name }) => name).filter(name => !name.startsWith('system.'))
  return new Map(await Promise.all(names.map(async name =>
    [name, new Map((await db.collection(name).listIndexes().toArray()).map(({ name, ...index }) => [name as string, index]))] as const)))
}

/** The database has to be a disposable copy that nobody else uses. */
export async function checkRestored(mongodbUri: string, mongodbDatabase: string): Promise<Finding[]> {
  const findings: Finding[] = []
  const expect = (passed: boolean, good: string, bad: string) => { findings.push({ level: passed ? 'ok' : 'failed', text: passed ? good : bad }) }
  /** A step that throws is one finding and stops only itself. */
  async function step(good: string, bad: string, action: () => Promise<void>) {
    try {
      await action()
      findings.push({ level: 'ok', text: good })
    } catch (error) { findings.push({ level: 'failed', text: `${bad}: ${reason(error)}` }) }
  }
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: ioTimeoutMs })
  try {
    const db = client.db(mongodbDatabase)
    const before = await indexesOf(db)
    const counts = new Map(await Promise.all(required.map(async name => [name, await db.collection(name).countDocuments()] as const)))
    // A new game has no accounts yet, but every opened world has these.
    const missing = required.filter(name => !before.has(name) || (name.startsWith('simulation_') && !counts.get(name)))
    expect(!missing.length, `All required collections are there: ${counts.get('accounts')} accounts, ${counts.get('characters')} characters`,
      `Not a complete backup of this database. Missing or empty: ${missing.join(', ')}`)
    if (missing.length) return findings

    await step('All indexes of this version of Core are there', 'The indexes are not those of this version of Core', async () => {
      const repository = await openAccountRepository({ mongodbUri, mongodbDatabase })
      try { await repository.applyIndexes() } finally { await repository.close() }
      await applyLifecycleIndexes(db)
      await migrateCriticalOperations(db)
      // The migrations only add, so anything new was not in the backup.
      const after = await indexesOf(db)
      const added = [...after].filter(([name, indexes]) => !isDeepStrictEqual(indexes, before.get(name))).map(([name]) => name)
      if (added.length) throw Error('Missing in ' + added.slice(0, 5).join(', '))
    })

    /** How many records of one collection point at nothing in another. */
    async function orphans(from: string, field: string, to: string, match: object) {
      const [found] = await db.collection(from).aggregate<{ count: number }>([{ $match: match },
        { $lookup: { from: to, localField: field, foreignField: '_id', as: 'found', pipeline: [{ $project: { _id: 1 } }] } },
        { $match: { found: { $size: 0 } } }, { $count: 'count' }]).toArray()
      return found?.count ?? 0
    }
    for (const [text, from, field, to, match] of [
      ['sign-in identities without their account', 'auth_identities', 'accountId', 'accounts', {}],
      ['accounts without their reserved name', 'accounts', 'usernameKey', 'username_reservations', {}],
      ['ships without their character', 'character_ship_ownership', 'runId', 'characters', {}],
      ['characters without their pod', 'spawn_bindings', 'podId', 'stasis_pods', { active: true }],
      ['receipts without their operation', 'simulation_critical_receipts', '_id', 'simulation_critical_operations', { expiresAt: { $gt: new Date() } }],
      ['operations without their receipt', 'simulation_critical_operations', '_id', 'simulation_critical_receipts', { expiresAt: { $gt: new Date() } }],
    ] as const) {
      const count = await orphans(from, field, to, match)
      expect(!count, `No ${text}`, `${count} ${text}`)
    }

    const metadata = (await db.collection<{ _id: string; timeline: string }>('simulation_metadata').findOne({ _id: 'universe' }))!
    let epoch: ReturnType<typeof worldEpochAfterTicks> | undefined
    let latest = 0n
    const later = (tick: unknown) => { if (typeof tick === 'string' && BigInt(tick) > latest) latest = BigInt(tick) }
    await step('The newest checkpoint of the world is complete', 'The newest checkpoint of the world is damaged', async () => {
      epoch = (JSON.parse(metadata.timeline) as [unknown, NonNullable<typeof epoch>])[1]
      const worlds = new Map((await databaseWorlds(db)).bundles.map(bundle => [bundle.regionId, worldReference(bundle)]))
      const store = (regionId: string) => physicalCheckpointStore(db, worlds.get(regionId)!, epoch!,
        (_fence, action) => client.withSession(session => session.withTransaction(() => action(session))), ioTimeoutMs)
      const saved = await db.collection<{ _id: string }>('simulation_checkpoint_heads').distinct('_id')
      if (saved.some(regionId => !worlds.has(regionId))) throw Error('It belongs to a planet that this database does not have')
      for (const { _id: regionId, entries } of await db.collection<{ _id: string; entries: { digest: string }[] }>('simulation_checkpoint_heads').find().toArray()) {
        const newest = (await store(regionId).retained(regionId, Number.MAX_SAFE_INTEGER).next()).value
        if (newest?.manifest._id !== entries[0]?.digest) throw Error('Its parts do not match their checksums')
        const sequence = (await db.collection<{ _id: string; sequence: string }>('simulation_critical_sequences').findOne({ _id: regionId }))?.sequence
        if (sequence === undefined || BigInt(sequence) < BigInt(newest!.manifest.watermark)) throw Error('It is newer than the operations beside it')
        later(newest!.manifest.tick)
        later((await db.collection('simulation_critical_events').find({ regionId }).sort({ sequenceKey: -1 }).limit(1).next())?.tick)
        later((await db.collection<{ _id: string; tick: string }>('simulation_publication_heads').findOne({ _id: regionId }))?.tick)
      }
    })
    if (!epoch || findings.some(({ level }) => level === 'failed')) return findings

    await step('Core opens the world from this backup, is ready and saves it again', 'Core cannot open the world from this backup', () => openWorld(epoch!, latest))

    /** Core as in production, but without sign-in, mail, a public address or the clock daemon. The world goes on one second after the backup. */
    async function openWorld(epoch: NonNullable<ReturnType<typeof worldEpochAfterTicks>>, latest: bigint) {
      // The Core that made the backup held the world. It cannot be on this server.
      await db.collection<{ _id: string }>('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { owner: null, expiresAt: new Date(0) } })
      const registry = await databaseWorlds(db)
      const limits = { pulseMs: 10, leaseMs: 60_000, heartbeatMs: 10_000, ioTimeoutMs, clockGapMs: 40_000, regions: registry.bundles.length, catchUpSteps: 600, tickDebt: 100_000,
        queuedCommands: 8, pendingEffects: 64, snapshotEveryTicks: 2 }
      const { simulation } = await openOnlineGameplay(db, { transferKey: randomBytes(32), visibility: { distanceM: 100 }, worlds: { registry, root: databaseDocuments(db) },
        limits: { connections: 1, handshakeMs: 1000, revalidateMs: 1000, ownerRequestMs: 1000, inboundBytes: 1024, queuedCommands: 1, commandsPerSecond: 1, outboundBytes: 65_536 } },
      (regions, universe) => openCheckpointedSimulation(db, universe, { epoch, liveTick: String(latest + 60n), monotonicNs: process.hrtime.bigint() }, limits, regions))
      const local = 'http://127.0.0.1'
      const app = await createRuntimeApp({ mode: 'test', host: '127.0.0.1', port: 0, apiPublicUrl: local, clientPublicUrl: local, corsOrigins: [local],
        mongodbUri, mongodbDatabase, openApi: false, healthLogSeconds: 0, autoMigrateIndexes: false }, {}, simulation)
      try {
        await app.listen(0, '127.0.0.1')
        const { port } = app.getHttpServer().address() as AddressInfo
        let body = ''
        for (const until = performance.now() + 20_000; !body.startsWith('{"status":"ready"');) {
          if (performance.now() > until) throw Error('Core did not become ready')
          await new Promise(resolve => setTimeout(resolve, 100))
          body = await (await fetch(`${local}:${port}/api/v1/health/ready`, { signal: AbortSignal.timeout(5000) })).text()
        }
      } finally {
        // This saves a last checkpoint and fails if Core cannot verify it.
        await app.close()
      }
    }
    return findings
  } finally { await client.close() }
}

async function main([target = '', database = '']: string[]) {
  if (!targetName.test(target) || !/^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(database)) throw Error('Usage: node dist/backup-check.js salimon-restore-<name> <database>. Run it through scripts/restore-check.sh')
  const uri = `mongodb://${target}:27017/?replicaSet=${target}`
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: ioTimeoutMs })
  try {
    // Only the disposable server has a replica set of this name.
    if ((await client.db('admin').command({ hello: 1 })).setName !== target) throw Error('This is not the disposable server')
  } finally { await client.close() }
  const findings = await checkRestored(uri, database)
  process.stdout.write(findings.map(({ level, text }) => `${level.padEnd(7)} ${text}\n`).join(''))
  if (findings.some(({ level }) => level === 'failed')) process.exitCode = 1
}

if (require.main === module) void main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`failed  The check could not run: ${reason(error)}\n`)
  process.exitCode = 1
})
