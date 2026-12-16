import { createHash } from 'node:crypto'
import type { Collection, Db, MongoClient } from 'mongodb'
import type { QualificationRegion } from '../../src/checkpoint-qualification/region.ts'
import { createFlightKernel, type FlightState, type Source, type SourceRef } from '../../../client/src/flightPhysics/kernel.ts'
import { freshModule, type ModuleDefinition } from '../../../client/src/moduleProgression.ts'
import { dt } from './rotation.mts'
import { FlightProgramAuthority, type AuthorityState, type Program } from './authority.mts'

const owner = 'fixture-owner'
const fabricator = 'fixture-fabricator'
const maxTick = 1200

interface FuelUnit {
  readonly id: string
  readonly yieldQ: number
  readonly remainingQ: number
}

export interface OfflinePublication {
  readonly source: Source
  readonly expected: SourceRef
  readonly lethalBodyId?: string
  readonly offlineAuthorized: boolean
  readonly thruster?: ModuleDefinition
}

interface Event {
  readonly id: string
  readonly kind: 'started' | 'completed' | 'interrupted' | 'fabricated' | 'destroyed'
  readonly tick: number
}

interface ShipState {
  readonly tick: number
  readonly authority: AuthorityState
  readonly fuel: readonly FuelUnit[]
  readonly activeFuel?: string
  readonly fabrication: number
  readonly tray: number
  readonly spentQ: number
  readonly generatedQ: number
  readonly events: readonly Event[]
  readonly requiresAuthorization: boolean
  readonly terminal?: { readonly flight: FlightState; readonly bodyId: string }
}

interface ShipRecord {
  readonly _id: string
  readonly schema: 1
  readonly publication: string
  readonly state: ShipState
  readonly digest: string
}

type Result =
  | { readonly kind: 'committed' | 'current'; readonly state: ShipState }
  | { readonly kind: 'suspended'; readonly reason: 'clock' | 'unsafe' | 'storage' | 'fence' }

// Stable field representation across BSON readback. Digests validate fixture
// integrity, not hostile writes from an administrator with database access.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return '{' + Object.keys(record).sort().filter(key => record[key] !== undefined)
      .map(key => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')

const collection = (db: Db) => db.collection<ShipRecord>('qualification_offline_ship', {
  readConcern: { level: 'majority' }, writeConcern: { w: 'majority', journal: true },
  readPreference: 'primary', ignoreUndefined: true,
})

function envelop(id: string, publication: string, state: ShipState): ShipRecord {
  const contents = { _id: id, schema: 1 as const, publication, state }
  return { ...contents, digest: digest(contents) }
}

function verified(record: ShipRecord | null, publication: string): record is ShipRecord {
  if (!record || record.schema !== 1 || record.publication !== publication ||
      !Number.isSafeInteger(record.state?.tick) || record.state.tick < 0 || record.state.tick > maxTick) return false
  return envelop(record._id, publication, record.state).digest === record.digest
}

export async function seedOfflineShip(db: Db, id: string, publication: OfflinePublication, options: {
  readonly velocityMps: FlightState['velocityMps']
  readonly reserveQ: number
  readonly fuel: readonly FuelUnit[]
  readonly program?: { readonly value: Program; readonly budgetQ: number; readonly startTick: number }
}) {
  if (options.fuel.length > 5 || new Set(options.fuel.map(item => item.id)).size !== options.fuel.length ||
      options.fuel.some(item => !Number.isSafeInteger(item.yieldQ) || item.yieldQ <= 0 || item.remainingQ !== item.yieldQ)) {
    throw new RangeError('Invalid whole fuel unit fixture')
  }
  const kernel = createFlightKernel(publication.source, publication.expected)
  const authority = new FlightProgramAuthority(owner, kernel, { tick: 0,
    flight: { frameId: publication.expected.frameId, epochS: 0, positionM: [0, 0, 0], velocityMps: options.velocityMps, massKg: 100 },
    power: { version: 1, revision: 0, capacityQ: 8000, safetyTargetQ: 0, safetyQ: 0, freeQ: options.reserveQ, reservations: [] },
    ...(publication.thruster ? { thruster: freshModule(publication.thruster) } : {}),
  }, undefined, publication.thruster)
  const program = options.program
  if (program && authority.dispatch({ actor: owner, requestId: 'program-1', expectedRevision: 0,
    intent: { kind: 'enqueue', program: program.value, budgetQ: program.budgetQ, startTick: program.startTick },
  }).kind !== 'accepted') throw new Error('Fixture program not admitted')
  const state: ShipState = { tick: 0, authority: authority.snapshot(), fuel: structuredClone(options.fuel), fabrication: 0,
    tray: 0, events: [], spentQ: 0, generatedQ: 0, requiresAuthorization: false }
  await collection(db).insertOne(envelop(id, digest(publication), state))
}

function fuelUnit(state: ShipState) {
  if (state.activeFuel) return state.fuel.find(item => item.id === state.activeFuel)
  return [...state.fuel].sort((a, b) => b.yieldQ - a.yieldQ || (a.id < b.id ? -1 : 1))[0]
}

function event(events: readonly Event[], tick: number, kind: Event['kind'], key: string): readonly Event[] {
  const id = key + ':' + kind
  return events.some(existing => existing.id === id) ? events : [...events, { id, kind, tick }]
}

class UnsafeStep extends Error {}
class LostFence extends Error {}

export class OfflineFlightFixture {
  private readonly dbClient: MongoClient
  private readonly records: Collection<ShipRecord>
  private readonly kernel: ReturnType<typeof createFlightKernel>
  private readonly key: string
  private readonly clock: QualificationRegion
  private readonly region: string
  private readonly publication: OfflinePublication

  constructor(db: Db, region: string, clock: QualificationRegion, publication: OfflinePublication) {
    this.records = collection(db)
    this.dbClient = db.client
    this.kernel = createFlightKernel(publication.source, publication.expected)
    this.key = digest(publication)
    this.region = region
    this.clock = clock
    this.publication = structuredClone(publication)
  }

  async reconnect(): Promise<Result> {
    try {
      const stored = await this.records.findOne({ _id: this.region })
      return verified(stored, this.key) ? { kind: 'current', state: stored.state } : { kind: 'suspended', reason: 'unsafe' }
    } catch {
      return { kind: 'suspended', reason: 'storage' }
    }
  }

  async pulse(connected: boolean): Promise<Result> {
    const sample = await this.clock.pulse()
    if (sample.kind !== 'active') return { kind: 'suspended', reason: 'clock' }

    try {
      return await this.dbClient.withSession(session => session.withTransaction(async (): Promise<Result> => {
        const stored = await this.records.findOne({ _id: this.region }, { session })
        if (!verified(stored, this.key)) return { kind: 'suspended', reason: 'unsafe' }
        const old = stored.state
        const nowTick = Number(sample.tick)
        if (!Number.isSafeInteger(nowTick) || nowTick > maxTick || nowTick > old.tick + 1 && !old.terminal) {
          return { kind: 'suspended', reason: 'clock' }
        }
        // An older qualifying clock checkpoint can catch up to the already
        // committed ship state. It cannot replay its ticks or its events.
        if (old.terminal || nowTick <= old.tick) return { kind: 'current', state: old }
        const state = this.transition(old, connected)
        if (!await this.clock.guardFixtureWrite(this.region, sample, session)) throw new LostFence()
        const next = envelop(this.region, this.key, state)
        const result = await this.records.replaceOne({ _id: this.region, digest: stored.digest }, next, { session })
        if (result.modifiedCount !== 1) throw new LostFence()
        return { kind: 'committed', state }
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } }))
    } catch (error) {
      if (error instanceof UnsafeStep) return { kind: 'suspended', reason: 'unsafe' }
      if (error instanceof LostFence) return { kind: 'suspended', reason: 'fence' }
      // An unresolved commit is never acknowledged; reconnect reads majority
      // state and an already committed tick is not charged again.
      return { kind: 'suspended', reason: 'storage' }
    }
  }

  private transition(old: ShipState, connected: boolean): ShipState {
    const tick = old.tick + 1
    const allowProgram = this.publication.offlineAuthorized || connected && !old.requiresAuthorization
    const requiresAuthorization = old.requiresAuthorization || !allowProgram && old.authority.queue.length > 0
    const fuel = fuelUnit(old)
    const authority = FlightProgramAuthority.resumeVerified(owner, this.kernel, old.authority, this.publication.thruster)
    let receipt
    try {
      receipt = authority.advance({ kind: 'active', tick: String(tick) }, {
        allowProgram, generation: { maxWatts: 300, availableQ: fuel?.remainingQ ?? 0 },
        auxiliary: old.tray ? [] : [{ consumerId: fabricator, eligibility: 'ordinary', priority: 0, watts: 200, shortage: 'pause' }],
      })
    } catch { throw new UnsafeStep() }
    if (!receipt) {
      // Only coast contact qualifies for this synthetic lethal hazard. A
      // powered contact cannot settle fractional grants in this harness.
      if (allowProgram && old.authority.queue.length > 0) throw new UnsafeStep()
      let coast
      try { coast = this.kernel.step(old.authority.flight, dt) } catch { throw new UnsafeStep() }
      if (coast.kind !== 'contact' || !coast.contact || coast.contact.bodyId !== this.publication.lethalBodyId) throw new UnsafeStep()
      return { ...old, tick, terminal: { flight: coast.state, bodyId: coast.contact.bodyId },
        events: event(old.events, tick, 'destroyed', 'ship') }
    }
    const generatedQ = receipt.generatedQ
    const remainingQ = (fuel?.remainingQ ?? 0) - generatedQ
    const progressed = receipt.auxiliary.find(grant => grant.consumerId === fabricator)?.fundedQ ?? 0
    const fabrication = old.fabrication + Number(progressed > 0)
    const tray = Number(fabrication === 3)
    let events = old.events
    if (receipt.programId && allowProgram && receipt.status !== 'waiting') {
      events = event(events, tick, 'started', receipt.programId)
      if (receipt.status === 'completed' || receipt.status === 'interrupted') {
        events = event(events, tick, receipt.status, receipt.programId)
      }
    }
    if (tray > old.tray) events = event(events, tick, 'fabricated', fabricator)
    return {
      ...old, tick, authority: authority.snapshot(), requiresAuthorization, events, fabrication, tray,
      fuel: !fuel || !generatedQ ? old.fuel : old.fuel.flatMap(unit => unit.id !== fuel.id ? [unit] :
        remainingQ ? [{ ...unit, remainingQ }] : []),
      activeFuel: fuel && remainingQ > 0 && (generatedQ > 0 || old.activeFuel) ? fuel.id : undefined,
      spentQ: old.spentQ + receipt.linearQ + receipt.angularQ + progressed,
      generatedQ: old.generatedQ + generatedQ,
    }
  }
}
