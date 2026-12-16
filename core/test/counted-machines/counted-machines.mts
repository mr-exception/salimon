import { createHash } from 'node:crypto'
import type { Db } from 'mongodb'
import type { QualificationRegion, RegionResult } from '../../src/checkpoint-qualification/region.ts'
import { decodeCoreFuelQueue } from '../../../client/src/coreFuelQueue.ts'
import { settleCountedMachineTick, type CountedMachineSnapshot } from '../../../client/src/countedMachineSettlement.ts'
import { claimBenchOutput } from '../../../client/src/gearBench.ts'
import { RESOURCE_CATALOG } from '../../../client/src/resourceCatalog.ts'
import { scoutFuelCatalog } from '../../../client/src/scoutCountedFuel.ts'
import { claimFabricatorOutput } from '../../../client/src/scoutFabricator.ts'
import type { PowerRequest } from '../../../client/src/flightPhysics/powerLedger.ts'
import { validateResourceLedger } from '../../../client/src/resourceLedger.ts'

type ClockSample = Extract<RegionResult, { kind: 'active' }>
type TickResult = ReturnType<typeof settleCountedMachineTick>
type TickReceipt = Omit<TickResult, 'snapshot'> & { readonly tick: number }
type Claim = { readonly operationId: string; readonly machine: 'fabricator' | 'bench'; readonly jobId: number; readonly expectedRevision: number }

interface ClaimReceipt {
  readonly _id: string
  readonly intent: string
  readonly tick: number
  readonly fence: ClockSample['fence']
  readonly committedRevision: number
}

interface FixtureProfile {
  readonly config: Parameters<typeof settleCountedMachineTick>[2]
  readonly requestsByTick: Readonly<Record<number, readonly PowerRequest[]>>
}
interface RecordState {
  readonly snapshot: CountedMachineSnapshot
  readonly receipts: readonly TickReceipt[]
}
interface StoredRecord {
  readonly _id: string
  readonly profile: string
  readonly fence: ClockSample['fence'] | null
  readonly clockOffsetTicks: number
  readonly payload: string
  readonly digest: string
}

const encode = (value: unknown) => JSON.stringify(value, (_, field) => typeof field === 'bigint' ? field.toString() : field)
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const records = (db: Db) => db.collection<StoredRecord>('qualification_counted_machines', {
  readConcern: { level: 'majority' }, writeConcern: { w: 'majority', journal: true },
})
const envelope = (id: string, profile: string, fence: StoredRecord['fence'], clockOffsetTicks: number, state: RecordState) => {
  const payload = encode(state)
  return { _id: id, profile, fence, clockOffsetTicks, payload, digest: digest(encode([id, profile, fence, clockOffsetTicks, payload])) }
}
const batchLimit = 60 // At most a second of verified ticks in one fixture transaction.

export async function seedCountedMachineFixture(db: Db, region: string, profile: FixtureProfile, snapshot: CountedMachineSnapshot) {
  await records(db).insertOne(envelope(region, digest(encode(profile)), null, 0, { snapshot, receipts: [] }))
}

/** Exercises real machine transitions under the existing disposable clock fence. */
export class CountedMachineFixture {
  private readonly profile: FixtureProfile
  private readonly profileDigest: string
  private readonly db: Db
  private readonly region: string
  private readonly clock: QualificationRegion
  private readonly beforeCommit?: () => void

  constructor(db: Db, region: string, clock: QualificationRegion, profile: FixtureProfile, beforeCommit?: () => void) {
    this.db = db
    this.region = region
    this.clock = clock
    this.beforeCommit = beforeCommit
    this.profile = structuredClone(profile)
    this.profileDigest = digest(encode(this.profile))
  }

  private decode(record: StoredRecord): RecordState {
    const { fence, clockOffsetTicks } = record
    if ((fence !== null && (!Number.isSafeInteger(fence) || fence < 1)) || !Number.isSafeInteger(clockOffsetTicks) || (fence === null && clockOffsetTicks !== 0) ||
        record.profile !== this.profileDigest ||
        record.digest !== digest(encode([this.region, record.profile, fence, clockOffsetTicks, record.payload]))) {
      throw Error('Unverified counted machine snapshot')
    }
    const state = JSON.parse(record.payload) as RecordState
    const { items, sources, stores, maintenance } = this.profile.config
    const ledger = { ...state.snapshot.ledger,
      coreFuel: decodeCoreFuelQueue(scoutFuelCatalog(items), state.snapshot.ledger.coreFuel) }
    validateResourceLedger(ledger, sources, stores, RESOURCE_CATALOG, items, maintenance)
    return { ...state, snapshot: { ...state.snapshot, ledger } }
  }

  async read(): Promise<RecordState> {
    const record = await records(this.db).findOne({ _id: this.region })
    if (!record) throw Error('Missing counted machine snapshot')
    return this.decode(record)
  }

  /** Anchor new live ticks at committed custody without applying any transition. */
  async resume(sample: ClockSample): Promise<RecordState> {
    return this.db.client.withSession(session => session.withTransaction(async () => {
      const collection = records(this.db)
      const record = await collection.findOne({ _id: this.region }, { session })
      if (!record) throw Error('Missing counted machine snapshot')
      const previous = this.decode(record)
      const clockTick = Number(sample.tick)
      if (!Number.isSafeInteger(clockTick) || clockTick < 0 ||
          !await this.clock.guardFixtureRecovery(this.region, sample, session)) {
        throw Error('Unverified counted machine recovery anchor')
      }
      const offset = previous.snapshot.tick - clockTick
      if (record.fence === sample.fence && record.clockOffsetTicks === offset) return previous
      if (record.fence !== null && record.fence >= sample.fence) throw Error('Counted machine recovery requires a new fence')
      const result = await collection.replaceOne({ _id: this.region, digest: record.digest },
        envelope(this.region, this.profileDigest, sample.fence, offset, previous), { session })
      if (result.modifiedCount !== 1) throw Error('Counted machine snapshot changed')
      this.beforeCommit?.()
      return previous
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } }))
  }

  async pulse(): Promise<RecordState>
  async pulse(claim: Claim): Promise<ClaimReceipt>
  async pulse(claim?: Claim) {
    const intent = claim && { ...claim }
    const sample = await this.clock.pulse()
    if (sample.kind !== 'active') throw Error(`Machine clock suspended: ${sample.reason}`)
    return intent ? this.publish(sample, intent) : this.publish(sample)
  }

  // Accepts only a live sample from this fixture's clock. The transaction checks it again before publication.
  async publish(sample: ClockSample): Promise<RecordState>
  async publish(sample: ClockSample, claim: Claim): Promise<ClaimReceipt>
  async publish(sample: ClockSample, request?: Claim): Promise<RecordState | ClaimReceipt> {
    const claim = request && { ...request }
    return this.db.client.withSession(session => session.withTransaction(async () => {
      if (!this.clock.matchesFixtureRegion(this.region)) throw Error('Counted machine clock region mismatch')
      const collection = records(this.db)
      const record = await collection.findOne({ _id: this.region }, { session })
      if (!record) throw Error('Missing counted machine snapshot')
      const previous = this.decode(record)
      let { snapshot } = previous
      const operations = this.db.collection<ClaimReceipt>('qualification_counted_claim_receipts')
      let receipt: ClaimReceipt | undefined
      if (claim) {
        if (typeof claim.operationId !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(claim.operationId)) {
          throw Error('Invalid claim operation ID')
        }
        if ((claim.machine !== 'bench' && claim.machine !== 'fabricator') ||
            !Number.isSafeInteger(claim.jobId) || claim.jobId < 1 ||
            !Number.isSafeInteger(claim.expectedRevision) || claim.expectedRevision < 0) {
          throw Error('Invalid tray claim intent')
        }
        const _id = encode([this.region, snapshot.shipId, claim.operationId])
        const intent = encode(['tray-claim', claim.machine, claim.jobId, claim.expectedRevision])
        const committed = await operations.findOne({ _id }, { session })
        if (committed) {
          if (committed.intent !== intent) throw Error('Claim operation ID conflicts with committed intent')
          // Reconciliation reads a committed result without publishing under an old owner.
          return committed
        }
        receipt = { _id, intent, tick: snapshot.tick, fence: sample.fence,
          committedRevision: snapshot.ledger.revision + 1 }
      }
      const offset = record.fence === sample.fence ? record.clockOffsetTicks : 0
      const target = Number(sample.tick) + offset
      if (!Number.isSafeInteger(target) || target < 0 || target - snapshot.tick > batchLimit) throw Error('Unqualified machine tick gap')
      if (claim && (target !== snapshot.tick || claim.expectedRevision !== snapshot.ledger.revision)) {
        throw Error('Stale or unsettled machine claim')
      }
      if (!await this.clock.guardFixtureWrite(this.region, sample, session)) throw Error('Counted machine fence lost')
      // A new owner must observe the exact committed machine tick before
      // advancing. Its recovered region head does not attest machine inputs
      // between that snapshot and the clock's new anchor.
      if (target > snapshot.tick && record.fence !== sample.fence) {
        throw Error(`Unverified machine ticks across authority recovery: ${snapshot.tick} to ${target}`)
      }
      if (!claim && (target < snapshot.tick || (target === snapshot.tick && record.fence === sample.fence))) return previous

      const receipts: TickReceipt[] = []
      while (snapshot.tick < target) {
        const tick = snapshot.tick + 1
        const settled = settleCountedMachineTick(snapshot, { shipId: snapshot.shipId, tick,
          expectedRevision: snapshot.ledger.revision, otherRequests: this.profile.requestsByTick[tick] ?? [] }, this.profile.config)
        const { snapshot: candidate, ...receipt } = settled
        snapshot = candidate
        receipts.push({ tick, ...receipt })
      }
      if (claim) {
        const { ledger } = snapshot
        const { items, sources, stores, maintenance } = this.profile.config
        const candidate = claim.machine === 'bench'
          ? claimBenchOutput(ledger.bench, ledger.inventory, claim.jobId, RESOURCE_CATALOG, items)
          : claimFabricatorOutput(ledger.fabricator, ledger.inventory, claim.jobId, RESOURCE_CATALOG, items)
        const revision = ledger.revision + 1
        if (!Number.isSafeInteger(revision)) throw Error('Machine revision exhausted')
        const updated = { ...ledger, ...candidate, revision }
        validateResourceLedger(updated, sources, stores, RESOURCE_CATALOG, items, maintenance)
        snapshot = { ...snapshot, ledger: updated }
      }

      const state = { snapshot, receipts: receipts.length ? receipts : previous.receipts }
      const result = await collection.replaceOne({ _id: this.region, digest: record.digest },
        envelope(this.region, this.profileDigest, sample.fence, offset, state), { session })
      if (result.modifiedCount !== 1) throw Error('Counted machine snapshot changed')
      if (receipt) await operations.insertOne(receipt, { session })
      this.beforeCommit?.()
      return receipt ?? state
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } }))
  }
}
