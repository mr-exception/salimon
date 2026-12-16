import { createHash, randomUUID } from 'node:crypto'
import type { ClientSession, Collection, Db, MongoClient } from 'mongodb'

const tickHz = 60n
const checkpointTicks = 5n * tickHz
const freshnessMs = 30_000
const leaseMs = 2_000
const maxPulseGapMs = 1_000
const catalog = 'qualification:linear-track:v1'

interface Snapshot {
  readonly schemaVersion: 1
  readonly region: string
  readonly fence: number
  readonly capturedMs: number
  readonly catalog: string
  readonly tick: string
  readonly offsetMm: string
}

interface Checkpoint extends Snapshot {
  readonly _id: string
  readonly digest: string
  readonly published?: true
}

interface RegionHead {
  readonly _id: string
  readonly owner: string | null
  readonly fence: number
  readonly leaseUntilMs: number
  readonly head: string
  readonly headDigest: string
  readonly fixtureWrite?: string
  readonly previous: string[]
}

const collections = (db: Db) => ({
  heads: db.collection<RegionHead>('qualification_heads', {
    writeConcern: { w: 'majority', journal: true }, readConcern: { level: 'majority' },
  }),
  checkpoints: db.collection<Checkpoint>('qualification_checkpoints', {
    writeConcern: { w: 'majority', journal: true }, readConcern: { level: 'majority' },
  }),
})

function digest(record: Snapshot): string {
  return createHash('sha256').update(JSON.stringify([
    record.schemaVersion, record.region, record.fence, record.capturedMs, record.catalog, record.tick, record.offsetMm,
  ])).digest('hex')
}

function snapshot(region: string, fence: number, capturedMs: number, tick: bigint): Checkpoint {
  const record: Snapshot = {
    schemaVersion: 1, region, fence, capturedMs, catalog,
    tick: tick.toString(), offsetMm: tick.toString(),
  }
  return { ...record, _id: randomUUID(), digest: digest(record) }
}

const nonnegative = (n: number) => Number.isSafeInteger(n) && n >= 0

function verified(record: Checkpoint | null, region: string, fence: number, now: number): record is Checkpoint {
  return record !== null && record.schemaVersion === 1 && record.region === region && record.catalog === catalog &&
    nonnegative(record.fence) && record.fence <= fence && nonnegative(record.capturedMs) && record.capturedMs <= now &&
    typeof record.tick === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(record.tick) &&
    record.offsetMm === record.tick && digest(record) === record.digest
}

// Explicit fixture bootstrap. Recovery never substitutes a new genesis.
export async function seedQualificationRegion(db: Db, region: string, now: number) {
  if (!nonnegative(now)) throw new RangeError('Invalid qualification clock')
  const { heads, checkpoints } = collections(db)
  const genesis = snapshot(region, 0, now, 0n)
  await checkpoints.insertOne({ ...genesis, published: true })
  await heads.insertOne({
    _id: region, owner: null, fence: 0, leaseUntilMs: 0, head: genesis._id, headDigest: genesis.digest, previous: [],
  })
}

interface ActiveRegion {
  readonly fence: number
  readonly anchorMs: number
  readonly anchorTick: bigint
  readonly lastMs: number
  readonly tick: bigint
  readonly attemptedTick: bigint
  readonly checkpoint: Checkpoint
}

export type RegionResult =
  | { readonly kind: 'suspended'; readonly reason: 'ownership' | 'clock' | 'checkpoint' | 'stale' | 'storage' | 'inactive' | 'busy' }
  | { readonly kind: 'active'; readonly tick: string; readonly offsetMm: string; readonly fence: number;
      readonly publication: 'verified' | 'failed' | 'not-due'; readonly verifiedAtMs: number }

type Publication =
  | { readonly kind: 'verified'; readonly checkpoint: Checkpoint }
  | { readonly kind: 'invalid' | 'ownership' }

class PublicationRejected extends Error {}

export class QualificationRegion {
  private readonly owner = randomUUID()
  private readonly client: MongoClient
  private readonly heads: Collection<RegionHead>
  private readonly checkpoints: Collection<Checkpoint>
  private active: ActiveRegion | undefined
  private busy = false

  constructor(db: Db, private readonly region: string, private readonly nowMs: () => number,
    private readonly beforeHeadSwap?: () => Promise<void>) {
    const { heads, checkpoints } = collections(db)
    this.client = db.client
    this.heads = heads
    this.checkpoints = checkpoints
  }

  recover(): Promise<RegionResult> {
    return this.run(async () => {
      this.active = undefined
      const now = this.time()
      const acquired = await this.heads.findOneAndUpdate({
        _id: this.region, fence: { $gte: 0, $lt: Number.MAX_SAFE_INTEGER },
        $or: [{ owner: this.owner }, { leaseUntilMs: { $lte: now } }],
      }, { $inc: { fence: 1 }, $set: { owner: this.owner, leaseUntilMs: now + leaseMs } }, { returnDocument: 'after' })
      if (!acquired) return { kind: 'suspended', reason: 'ownership' }
      const saved = await this.checkpoints.findOne({ _id: acquired.head })
      if (!verified(saved, this.region, acquired.fence - 1, now) ||
          saved.published !== true || saved.digest !== acquired.headDigest) {
        return { kind: 'suspended', reason: 'checkpoint' }
      }

      const tick = BigInt(saved.tick)
      const candidate = await this.writeCandidate(acquired.fence, tick, now)
      const outcome = await this.swap(acquired.fence, saved, candidate)
      if (outcome.kind !== 'verified') {
        return { kind: 'suspended', reason: outcome.kind === 'invalid' ? 'checkpoint' : 'ownership' }
      }
      const publishedAt = this.time()
      if (publishedAt < now) return { kind: 'suspended', reason: 'clock' }
      if (publishedAt - now >= leaseMs) return { kind: 'suspended', reason: 'ownership' }
      // No unseen ticks during downtime: this fixture only reanchors its
      // known synthetic state. It cannot qualify real offline catch-up.
      this.active = { fence: acquired.fence, anchorMs: now, anchorTick: tick,
        lastMs: now, tick, attemptedTick: tick, checkpoint: outcome.checkpoint }
      return this.result(this.active, 'verified')
    })
  }

  pulse(): Promise<RegionResult> {
    return this.run(async () => {
      const before = this.active
      if (!before) return { kind: 'suspended', reason: 'inactive' }
      const now = this.time()
      // No exposure of stale or unfenced state after any suspension.
      this.active = undefined
      if (now < before.lastMs) return { kind: 'suspended', reason: 'clock' }
      if (now - before.checkpoint.capturedMs >= freshnessMs) return { kind: 'suspended', reason: 'stale' }
      if (now - before.lastMs > maxPulseGapMs) return { kind: 'suspended', reason: 'clock' }
      const guard = await this.heads.updateOne(this.owned(before.fence, now, before.checkpoint),
        { $max: { leaseUntilMs: now + leaseMs } })
      if (guard.matchedCount !== 1) return { kind: 'suspended', reason: 'ownership' }
      const guardedAt = this.time()
      if (guardedAt < now) return { kind: 'suspended', reason: 'clock' }
      if (guardedAt - before.checkpoint.capturedMs >= freshnessMs) return { kind: 'suspended', reason: 'stale' }
      if (guardedAt - now >= leaseMs) return { kind: 'suspended', reason: 'ownership' }

      const tick = before.anchorTick + BigInt(now - before.anchorMs) * tickHz / 1_000n
      let next = { ...before, tick, lastMs: now }
      let publication: 'verified' | 'failed' | 'not-due' = 'not-due'
      if (tick - before.attemptedTick >= checkpointTicks) {
        next = { ...next, attemptedTick: tick }
        const candidate = await this.writeCandidate(before.fence, tick, now).catch(() => null)
        const outcome = candidate
          ? await this.swap(before.fence, before.checkpoint, candidate, before.checkpoint.capturedMs)
          : { kind: 'invalid' } as const
        if (outcome.kind === 'ownership') {
          return { kind: 'suspended',
            reason: this.time() - before.checkpoint.capturedMs >= freshnessMs ? 'stale' : 'ownership' }
        }
        if (outcome.kind === 'verified') {
          next = { ...next, checkpoint: outcome.checkpoint }
          publication = 'verified'
        } else {
          // The candidate failed before touching the head. Confirm the
          // owner is still fenced and the last verified state is fresh.
          const checkTime = this.time()
          if (checkTime < now) return { kind: 'suspended', reason: 'clock' }
          if (checkTime - before.checkpoint.capturedMs >= freshnessMs) return { kind: 'suspended', reason: 'stale' }
          if (!await this.heads.findOne(this.owned(before.fence, checkTime, before.checkpoint))) {
            return { kind: 'suspended', reason: 'ownership' }
          }
          publication = 'failed'
        }
      }
      const admittedAt = this.time()
      if (admittedAt < guardedAt) return { kind: 'suspended', reason: 'clock' }
      if (admittedAt - next.checkpoint.capturedMs >= freshnessMs) return { kind: 'suspended', reason: 'stale' }
      if (admittedAt - now >= leaseMs) return { kind: 'suspended', reason: 'ownership' }
      this.active = next
      return this.result(next, publication)
    })
  }

  matchesFixtureRegion(region: string): boolean {
    return region === this.region
  }

  // A dependent qualification fixture can lock the same authority record
  // in its transaction. A snapshot read alone would not fence a head swap.
  async guardFixtureWrite(region: string, sample: Extract<RegionResult, { kind: 'active' }>,
    session: ClientSession): Promise<boolean> {
    const filter = this.fixtureOwner(region, sample)
    if (!filter) return false
    const result = await this.heads.updateOne(filter, { $set: { fixtureWrite: randomUUID() } }, { session })
    return result.modifiedCount === 1
  }

  async verifyFixtureRead(region: string, sample: Extract<RegionResult, { kind: 'active' }>,
    session: ClientSession): Promise<boolean> {
    const filter = this.fixtureOwner(region, sample)
    return !!filter && !!await this.heads.findOne(filter, { session })
  }

  private fixtureOwner(region: string, sample: Extract<RegionResult, { kind: 'active' }>) {
    const active = this.active
    if (!this.matchesFixtureRegion(region) || !active || active.fence !== sample.fence || active.tick.toString() !== sample.tick ||
        active.checkpoint.capturedMs !== sample.verifiedAtMs) return undefined
    const now = this.time()
    if (now < active.lastMs || now - sample.verifiedAtMs >= freshnessMs) return undefined
    return this.owned(active.fence, now, active.checkpoint)
  }

  async guardFixtureRecovery(region: string, sample: Extract<RegionResult, { kind: 'active' }>,
    session: ClientSession): Promise<boolean> {
    const active = this.active
    if (sample.publication !== 'verified' || !active ||
        active.lastMs !== active.anchorMs || active.tick !== active.anchorTick) return false
    return this.guardFixtureWrite(region, sample, session)
  }

  private owned(fence: number, now: number, head: Checkpoint) {
    return { _id: this.region, owner: this.owner, fence, head: head._id, headDigest: head.digest,
      leaseUntilMs: { $gt: now } }
  }

  private async writeCandidate(fence: number, tick: bigint, now: number) {
    const candidate = snapshot(this.region, fence, now, tick)
    await this.checkpoints.insertOne(candidate)
    const reread = await this.checkpoints.findOne({ _id: candidate._id })
    if (!verified(reread, this.region, fence, now) || reread.digest !== candidate.digest) {
      throw new Error('Unverified qualification candidate')
    }
    return reread
  }

  private async swap(fence: number, head: Checkpoint, candidate: Checkpoint,
    priorVerifiedAt = candidate.capturedMs): Promise<Publication> {
    await this.beforeHeadSwap?.()
    try {
      return await this.client.withSession(session => session.withTransaction(async (): Promise<Publication> => {
        // A read alone would see a snapshot even if another write invalidated
        // the candidate. Match the exact verified fields and write a marker
        // so a concurrent mutation/deletion conflicts with this transaction.
        const { _id, schemaVersion, region, fence: candidateFence, capturedMs, catalog, tick, offsetMm, digest } = candidate
        const tagged = await this.checkpoints.updateOne({
          _id, schemaVersion, region, fence: candidateFence, capturedMs, catalog, tick, offsetMm, digest,
          published: { $exists: false },
        }, { $set: { published: true } }, { session })
        if (tagged.modifiedCount !== 1) return { kind: 'invalid' }

        const now = this.time()
        if (now < candidate.capturedMs || now - priorVerifiedAt >= freshnessMs) throw new PublicationRejected()
        const result = await this.heads.updateOne(this.owned(fence, now, head), {
          $set: { head: candidate._id, headDigest: candidate.digest },
          $push: { previous: { $each: [head._id], $position: 0, $slice: 2 } },
        }, { session })
        if (result.matchedCount !== 1) throw new PublicationRejected()
        return { kind: 'verified', checkpoint: { ...candidate, published: true } }
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } }))
    } catch (error) {
      if (error instanceof PublicationRejected) return { kind: 'ownership' }
      // The driver handles transient transaction errors and uncertain commit
      // retries. An unresolved outcome reaches run(), suspending admission.
      throw error
    }
  }

  private time(): number {
    const now = this.nowMs()
    if (!nonnegative(now) || !nonnegative(now + leaseMs)) throw new RangeError('Invalid qualification clock')
    return now
  }

  private result(active: ActiveRegion, publication: 'verified' | 'failed' | 'not-due'): RegionResult {
    return { kind: 'active', tick: active.tick.toString(), offsetMm: active.tick.toString(),
      fence: active.fence, verifiedAtMs: active.checkpoint.capturedMs, publication }
  }

  private async run(action: () => Promise<RegionResult>): Promise<RegionResult> {
    if (this.busy) return { kind: 'suspended', reason: 'busy' }
    this.busy = true
    try {
      return await action()
    } catch (error) {
      this.active = undefined
      if (error instanceof RangeError) return { kind: 'suspended', reason: 'clock' }
      return { kind: 'suspended', reason: 'storage' }
    } finally {
      this.busy = false
    }
  }
}
