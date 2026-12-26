import { createHash } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import type { Loot, LootAnchor, LootOutcome } from '../characters/loot-custody'
import { openPodBinding } from '../characters/pod-binding'
import { validateCarriedStock } from '../characters/provisioning'
import { RunPersistence, requireLifecycleIds, type LifecycleAuthority, type LifecycleCommand, type LifecycleFrame,
  type PodModule } from '../characters/run-persistence'
import { WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { validateGearBench } from '../crafting/gear-bench'
import { validateFabricator } from '../crafting/scoutFabricator'
import { exactLoot } from '../loot/physical-recovery'
import { lootSubjects, type LootRetention, type Valuation } from '../loot/valuation'
import { decodeCoreFuelQueue } from '../power/coreFuelQueue'
import { scoutFuelCatalog } from '../power/scoutFuelCatalog'
import type { FabricatorCustody } from '../ship/fabricator-boundary'
import type { MountedStabilizer } from '../ship/stabilizer-custody'
import { lockerFunded, validateLocker } from '../ship/utility-locker'
import { nextShipOperationSequence, nonnegative, shipKey, shipTransaction, verifyShipTick, type LiveTick, type Ship } from '../ship/ship-custody'

type Vector = readonly [number, number, number]
type Motion = LifecycleFrame & { readonly velocity: Vector; readonly angularVelocity: Vector;
  readonly orientation: readonly [number, number, number, number]; readonly gravityModelId: string }
type Status = 'intact' | 'damaged' | 'destroyed-salvageable' | 'lost'

interface Part {
  readonly id: string
  readonly definitionId: string
  readonly kind: 'structure' | 'module'
  readonly materials: Readonly<Record<string, number>>
  readonly conditionPermille: number
  readonly upgradeRank: number
}
interface PartOutcome {
  readonly id: string
  readonly status: Status
  readonly conditionPermille: number
}
type ResultPart = Part & { readonly status: Status }
interface StorageOutcome {
  readonly id: string
  readonly partId: string
  readonly fate: 'retained' | 'released' | 'lost'
  readonly anchor?: LootAnchor
}

interface Manifest {
  readonly eventId: string
  readonly kind: 'terminal-ship-damage'
  readonly tick: LiveTick
  readonly shipRevision: number
  readonly sourceHistoryRef: string
  readonly pose: Motion
  readonly parts: readonly Part[]
  readonly outcomes: readonly PartOutcome[]
  readonly storage: readonly StorageOutcome[]
  readonly supplementalStorage?: readonly { readonly id: string; readonly contents: Loot }[]
  readonly coreModuleId?: string
  readonly fabricatorModuleId?: string
  readonly benchModuleId?: string
}

type PodPorts = Parameters<typeof openPodBinding>[1]
type Context = Omit<LifecycleCommand<never>, 'intent'>
interface Request {
  readonly shipId: string
  readonly eventId: string
  readonly shipRevision: number
}

export interface TerminalWreckPorts extends LifecycleAuthority {
  /** Fence the actual ship-wide terminal damage event and source assembly at this tick. */
  resolveDamage(ship: Ship<FabricatorCustody>, eventId: string, tick: LiveTick,
    session: ClientSession): Promise<Manifest | null>
  readonly pods: PodPorts
  /** Read-only proof of current authenticated physical access to this wreck. */
  mayInspect(context: Context, wreck: Wreck, session: ClientSession): Promise<boolean>
}

export interface Wreck {
  readonly _id: string
  readonly version: 1
  readonly regionId: string
  readonly shipId: string
  readonly sourceHistoryRef: string
  readonly eventId: string
  readonly pose: Motion
  readonly navigation: 'permanently-disabled'
  readonly tick: LiveTick
  readonly parts: readonly ResultPart[]
  readonly retainedProcessGrams: number
  /** What others clamped to its hull. */
  readonly stabilizers?: readonly MountedStabilizer[]
  /** Present once its lifetime ended. It is gone from the world then. */
  readonly expiry?: { readonly tick: LiveTick; readonly operationId: string; readonly valuation: Valuation }
}

interface Terminal {
  readonly _id: string
  readonly version: 1
  readonly wreckId: string
  readonly regionId: string
  readonly eventId: string
  readonly shipRevision: number
  readonly operationId: string
  readonly tick: LiveTick
  readonly podOutcomes: readonly { readonly podId: string; readonly terminalRunId: string | null }[]
  readonly materialGrams: { readonly opening: number; readonly retained: number; readonly released: number; readonly lost: number }
  readonly lostStorage: Readonly<Record<string, Loot>>
  readonly partOutcomes: readonly ResultPart[]
  readonly process: readonly { readonly partId: string; readonly grams: number; readonly retained: boolean }[]
  readonly sequence: number
  readonly source: Ship<FabricatorCustody>
}

const stableId = (kind: string, ...components: string[]) =>
  kind + ':' + createHash('sha256').update(shipKey(...components)).digest('hex')
/** What a surviving part adds to the grade of its wreck. */
export const gradePart = (part: Pick<ResultPart, 'id' | 'definitionId' | 'conditionPermille' | 'upgradeRank'>) => ({ definitionId: part.definitionId, instanceId: part.id,
  count: 1, conditionPermille: part.conditionPermille, upgradeRank: part.upgradeRank })

function exactSum(values: readonly number[]) {
  const sum = values.reduce((total, value) => total + value, 0)
  if (values.some(value => !nonnegative(value)) || !nonnegative(sum)) throw Error('Invalid wreck material mass')
  return sum
}

function partMass(part: Part) {
  for (const id of Object.keys(part.materials)) requireLifecycleIds(id)
  const grams = exactSum(Object.values(part.materials))
  if (!grams) throw Error('Empty wreck part material ledger')
  return grams
}

function classifyParts(parts: readonly Part[], outcomes: readonly PartOutcome[]) {
  const byId = new Map(outcomes.map(outcome => [outcome.id, outcome]))
  if (!parts.length || parts.length !== outcomes.length || byId.size !== outcomes.length) {
    throw Error('Incomplete or duplicate damage outcome')
  }
  return parts.map(part => {
    requireLifecycleIds(part.id, part.definitionId)
    partMass(part)
    const result = byId.get(part.id)
    byId.delete(part.id)
    if (!result || !['structure', 'module'].includes(part.kind) || !nonnegative(part.upgradeRank) ||
        !nonnegative(part.conditionPermille) || part.conditionPermille > 1000 || !nonnegative(result.conditionPermille) ||
        result.conditionPermille > part.conditionPermille ||
        !['intact', 'damaged', 'destroyed-salvageable', 'lost'].includes(result.status) ||
        (result.status === 'intact' && result.conditionPermille !== part.conditionPermille) ||
        (result.status === 'damaged' && result.conditionPermille === 0) ||
        (['destroyed-salvageable', 'lost'].includes(result.status) && result.conditionPermille !== 0)) {
      throw Error('Invalid wreck part classification')
    }
    return { ...part, status: result.status, conditionPermille: result.conditionPermille }
  })
}

/** Stock that wreck conversion takes out of machines. No other container may use these names. */
const machineStock = ['wreck-core-waiting', 'wreck-fabricator-tray', 'wreck-gear-bench', 'wreck-utility-locker']

function stockFromShip(ship: Ship<FabricatorCustody>, extra: Manifest['supplementalStorage'] = []) {
  const stock = new Map<string, Loot>()
  const identities = new Set<string>()
  const claim = (gear: Loot['equipment']) => {
    for (const { id } of gear) {
      if (identities.has(id)) throw Error('Duplicate wreck equipment custody')
      identities.add(id)
    }
  }
  for (const [id, store] of Object.entries(ship.state.stores)) {
    requireLifecycleIds(id)
    if (store.id !== id || store.shipId !== ship.shipId || Object.keys(store.quantities).length || !store.items ||
        machineStock.includes(id)) throw Error('Invalid wreck store custody')
    const gear = [...store.equipment?.instances ?? []]
    claim(gear)
    if (Object.keys(store.items).length || gear.length) stock.set(id, exactLoot(store.items, gear))
  }
  const fabrication = validateFabricator(ship.state.fabricator)
  if (fabrication.tray) stock.set('wreck-fabricator-tray', exactLoot({ [fabrication.tray.itemId]: fabrication.tray.count }, []))
  const fuel = ship.state.funding?.fuel
  const queue = fuel ? decodeCoreFuelQueue(scoutFuelCatalog(fuel.catalogVersion), fuel.queue) : []
  const waiting: Record<string, number> = {}
  let activeFuelGrams = 0
  for (const slot of queue) {
    if (!slot) continue
    if (slot.generatedJ60 === 0n) waiting[slot.itemId] = (waiting[slot.itemId] ?? 0) + 1
    else activeFuelGrams += WHOLE_ITEM_CATALOG[slot.itemId]!.gramsPerItem
  }
  if (Object.keys(waiting).length) stock.set('wreck-core-waiting', exactLoot(waiting, []))
  const bench = ship.state.bench && validateGearBench(ship.state.bench)
  // A suit under repair is still whole. Only the repair material is lost to the process.
  const benched = [...bench?.tray?.gear ?? bench?.job?.repair?.gear ?? []]
  claim(benched)
  if (benched.length) stock.set('wreck-gear-bench', exactLoot({}, benched))
  // Supplies of an unfinished plan are still whole items. A fully supplied locker is a part of the ship.
  const locker = ship.state.locker && validateLocker(ship.state.locker)
  if (locker && !lockerFunded(locker) && Object.keys(locker.items).length) stock.set('wreck-utility-locker', exactLoot(locker.items, []))
  for (const { id, contents } of extra) {
    requireLifecycleIds(id)
    if (stock.has(id) || Object.hasOwn(ship.state.stores, id) || machineStock.includes(id)) {
      throw Error('Duplicate wreck storage custody')
    }
    const canonical = exactLoot(contents.items, contents.equipment)
    if (!canonical.grams || canonical.grams !== contents.grams) throw Error('Invalid supplemental wreck custody')
    claim(canonical.equipment)
    stock.set(id, canonical)
  }
  return { identities, stock, activeFuelGrams, fabricationGrams: fabrication.job?.reservedGrams ?? 0,
    benchGrams: bench?.job?.reservedGrams ?? 0 }
}

/** Every stock of a ship that a damage manifest has to place. */
export const wreckStockIds = (ship: Ship<FabricatorCustody>) => [...stockFromShip(ship).stock.keys()]

function ensureMotion(pose: Motion, regionId: string) {
  if (pose.regionId !== regionId || pose.kind === 'ship-local' || pose.kind === 'station-local' || pose.kind === 'wreck-local' ||
      !Array.isArray(pose.velocity) || pose.velocity.length !== 3 ||
      !Array.isArray(pose.angularVelocity) || pose.angularVelocity.length !== 3 ||
      !Array.isArray(pose.orientation) || pose.orientation.length !== 4 ||
      ![...pose.velocity, ...pose.angularVelocity, ...pose.orientation].every(Number.isFinite) ||
      Math.abs(Math.hypot(...pose.orientation) - 1) > 1e-10) throw Error('Invalid terminal wreck motion')
  requireLifecycleIds(pose.gravityModelId)
}

export function openTerminalWrecks(db: Db, ports: TerminalWreckPorts, recoveryPolicy?: LootRetention) {
  const runs = new RunPersistence(db, ports, validateCarriedStock)
  const pods = openPodBinding(db, ports.pods)
  const terminal = db.collection<Terminal>('ship_terminal_outcomes')
  const wrecks = db.collection<Wreck>('wreck_custody')
  const active = db.collection<Ship<FabricatorCustody>>('ship_custody')
  const caches = db.collection<LootOutcome>('character_loot_outcomes')

  return {
    convert(context: Context, request: Request) {
      requireLifecycleIds(request.eventId, request.shipId)
      if (!nonnegative(request.shipRevision)) throw Error('Invalid source ship revision')
      return runs.execute({ ...context, intent: { kind: 'convert-terminal-wreck', ...request } }, async (records, command) => {
        const { session } = records
        const { shipId, eventId, shipRevision } = command.intent
        const prior = await terminal.findOne({ _id: shipId, version: 1 }, { session })
        if (prior) {
          if (prior.regionId !== command.regionId || prior.eventId !== eventId || prior.shipRevision !== shipRevision) {
            throw Error('Ship is already terminal')
          }
          return { wreckId: prior.wreckId, eventId, podOutcomes: prior.podOutcomes, materialGrams: prior.materialGrams }
        }
        const ship = await active.findOne({ _id: shipKey(command.regionId, shipId), regionId: command.regionId,
          shipId, revision: shipRevision }, { session })
        if (!ship || ship.state.shipId !== shipId) throw Error('Active ship revision unavailable')
        const manifest = await ports.resolveDamage(ship, eventId, command.tick, session)
        if (!manifest || manifest.kind !== 'terminal-ship-damage' || manifest.eventId !== eventId ||
            manifest.shipRevision !== shipRevision || manifest.tick?.tick !== command.tick.tick ||
            manifest.tick.fence !== command.tick.fence) throw Error('Verified terminal ship damage unavailable')
        requireLifecycleIds(manifest.sourceHistoryRef)
        ensureMotion(manifest.pose, command.regionId)
        await records.verifyFrame(manifest.pose)
        const parts = classifyParts(manifest.parts, manifest.outcomes)
        const byPart = new Map(parts.map(part => [part.id, part]))
        const { stock, identities, activeFuelGrams, fabricationGrams, benchGrams } = stockFromShip(ship, manifest.supplementalStorage)
        const allocations = new Map(manifest.storage.map(outcome => [outcome.id, outcome]))
        if (stock.size !== allocations.size || allocations.size !== manifest.storage.length) throw Error('Incomplete storage damage outcome')
        const priorParts = exactSum(parts.map(partMass))
        const keptParts = parts.filter(part => part.status !== 'lost')
        const keptMass = exactSum(keptParts.map(partMass))
        let retained = keptMass, lost = priorParts - keptMass, released = 0, stockGrams = 0
        let retainedProcessGrams = 0
        const process: Terminal['process'][number][] = []
        const reservations = [[manifest.coreModuleId, activeFuelGrams], [manifest.fabricatorModuleId, fabricationGrams],
          [manifest.benchModuleId, benchGrams]] as const
        for (const [id, grams] of reservations) {
          if (!grams) continue
          const part = id && byPart.get(id)
          if (!part) throw Error('Missing terminal process support')
          process.push({ partId: part.id, grams, retained: part.status !== 'lost' })
          if (part.status === 'lost') lost += grams
          else { retained += grams; retainedProcessGrams += grams }
        }
        const wreckId = stableId('wreck', shipId, eventId)
        await wrecks.insertOne({ _id: wreckId, version: 1, regionId: command.regionId, shipId, eventId,
          sourceHistoryRef: manifest.sourceHistoryRef, pose: manifest.pose, tick: command.tick,
          navigation: 'permanently-disabled', parts: keptParts, retainedProcessGrams }, { session })

        const lostStorage: Record<string, Loot> = Object.create(null)
        for (const [id, contents] of stock) {
          const outcome = allocations.get(id)
          const support = outcome && byPart.get(outcome.partId)
          if (!outcome || !support) throw Error('Missing storage support in damage outcome')
          // Destroyed storage may still hold its contents. Only a part that is gone cannot.
          const survives = outcome.fate === 'retained'
          if ((survives ? support.status === 'lost' : support.status === 'intact' || support.status === 'damaged') ||
              !['retained', 'released', 'lost'].includes(outcome.fate)) {
            throw Error('Storage fate contradicts support damage')
          }
          stockGrams += contents.grams
          if (outcome.fate === 'lost') {
            if (outcome.anchor) throw Error('Lost items cannot carry a recovery anchor')
            lostStorage[id] = contents
            lost += contents.grams
            continue
          }
          const anchor = outcome.anchor
          if (!anchor || (survives ? anchor.frame.kind !== 'ship-local' || anchor.frame.supportId !== shipId :
            anchor.frame.kind !== 'open-space' && anchor.frame.kind !== 'planet-fixed')) throw Error('Unverified wreck storage placement')
          requireLifecycleIds(anchor.proofId)
          await records.verifyFrame(anchor.frame)
          const frame = survives ? { ...anchor.frame, kind: 'wreck-local' as const, supportId: wreckId } : anchor.frame
          if (survives) retained += contents.grams
          else released += contents.grams
          await caches.insertOne({ _id: stableId('wreck-stock', wreckId, id), version: 1, reason: 'wreck-storage',
            wreckId, sourceStoreId: id, operationId: command.operationId, tick: command.tick,
            frame, proofId: anchor.proofId, ...contents }, { session })
        }

        const affected = await db.collection<PodModule>('stasis_pods').find({ shipId, version: 1,
          status: { $ne: 'destroyed' } }, { session, sort: { _id: 1 } }).toArray()
        const podOutcomes = []
        for (const pod of affected) {
          if (pod.frame.kind !== 'ship-local' || pod.frame.supportId !== shipId ||
              pod.frame.regionId !== command.regionId) throw Error('Pod is outside terminal ship support')
          const outcome = await pods.stageDestruction(records, { podId: pod._id, expectedPodRevision: pod.revision })
          podOutcomes.push({ podId: pod._id, terminalRunId: outcome.terminalRunId })
        }

        const oldCaches = caches.find({ version: 1, 'frame.regionId': command.regionId, 'frame.kind': 'ship-local',
          'frame.supportId': shipId, $or: [{ recovery: { $exists: false } }, { 'recovery.status': 'public' }] }, { session })
        for await (const row of oldCaches) {
          const stock = row.recovery?.remaining ?? row
          const remaining = exactLoot(stock.items, stock.equipment)
          const revision = (row.recovery?.revision ?? 0) + 1
          if (remaining.grams !== stock.grams || !remaining.grams || !nonnegative(revision)) throw Error('Invalid attached loot custody')
          for (const gear of remaining.equipment) {
            if (identities.has(gear.id)) throw Error('Duplicate attached loot equipment custody')
            identities.add(gear.id)
          }
          const frame: LifecycleFrame = { ...row.frame, kind: 'wreck-local', supportId: wreckId }
          const migrated = await caches.updateOne({ _id: row._id, 'frame.kind': 'ship-local', 'frame.supportId': shipId,
            ...(row.recovery ? { 'recovery.revision': row.recovery.revision } : { recovery: { $exists: false } }) },
          { $set: { frame, departureFrame: row.frame, wreckId,
            recovery: { ...row.recovery, revision, remaining, status: 'public' } } }, { session })
          if (migrated.modifiedCount !== 1) throw Error('Attached loot custody changed')
        }

        const opening = exactSum([priorParts, stockGrams, fabricationGrams, benchGrams, activeFuelGrams])
        if (exactSum([retained, lost, released]) !== opening) throw Error('Terminal custody mass failed conservation')
        const materialGrams = { opening, retained, released, lost }
        const sequence = await nextShipOperationSequence(db, ship, session)
        const removed = await active.deleteOne({ _id: ship._id, revision: ship.revision, watermark: ship.watermark }, { session })
        if (removed.deletedCount !== 1) throw Error('Active ship custody changed')
        await terminal.insertOne({ _id: shipId, version: 1, wreckId, regionId: command.regionId, eventId, shipRevision,
          tick: command.tick, operationId: command.operationId, materialGrams, podOutcomes, lostStorage, source: ship, process, partOutcomes: parts, sequence }, { session })
        return { wreckId, eventId, podOutcomes, materialGrams }
      })
    },

    /** Checkpoint reconciliation reads the durable terminal outcome before publishing physical state. */
    terminalOutcome(shipId: string) {
      requireLifecycleIds(shipId)
      return terminal.findOne({ _id: shipId, version: 1 }, { readConcern: { level: 'majority' },
        projection: { source: 0, lostStorage: 0 } })
    },

    inspect(context: Context, wreckId: string) {
      requireLifecycleIds(context.accountId, context.actorId, context.regionId, wreckId)
      verifyShipTick(context.tick)
      return db.client.withSession(session => session.withTransaction(async () => {
        const wreck = await wrecks.findOne({ _id: wreckId, regionId: context.regionId, version: 1, expiry: { $exists: false } },
          { session, projection: { boardingLock: 0 } })
        if (!wreck || !await ports.mayInspect(context, wreck, session)) throw Error('Wreck inaccessible')
        const subjects: Parameters<LootRetention['evaluate']>[0][number][] = wreck.parts.map(gradePart)
        const inventory = []
        const rows = caches.find({ wreckId, version: 1, 'frame.kind': 'wreck-local', 'frame.supportId': wreckId,
          $or: [{ recovery: { $exists: false } }, { 'recovery.status': 'public' }] }, { session })
        for await (const row of rows) {
          const stock = row.recovery?.remaining ?? row
          const contents = exactLoot(stock.items, stock.equipment)
          if (stock.grams !== contents.grams) throw Error('Wreck stock mismatch')
          subjects.push(...lootSubjects(contents).map(item => ({ ...item, instanceId: item.instanceId ?? row._id })))
          inventory.push({ lootId: row._id, revision: row.recovery?.revision ?? 0, grams: contents.grams })
        }
        const valuation = recoveryPolicy?.evaluate(subjects, wreck.tick.tick)
        return { ...wreck, inventory, ...(valuation && { valuation }) }
      }, shipTransaction))
    },
  }
}
