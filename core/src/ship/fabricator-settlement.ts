import type { ClientSession, Db } from 'mongodb'
import { FABRICATOR_WATTS, fabricatorSpentJ60, stepFabricator, validateFabricator } from '../crafting/scoutFabricator'
import { coreFuelMass, decodeCoreFuelQueue, encodeCoreFuelQueue, generateCoreFuel, type StoredCoreFuelQueue } from '../power/coreFuelQueue'
import { SCOUT_FUEL_CATALOG_VERSION, scoutCountedFuelCatalog } from '../power/scoutFuelCatalog'
import { allocatePowerTick, validatePowerLedger, type PowerLedger, type PowerRequest } from '../power/powerLedger'
import type { FabricatorCustody } from './fabricator-boundary'
import { commitShipCustody, nonnegative, shipKey, shipTransaction, verifyShipTick, type LiveTick, type Ship } from './ship-custody'

interface FabricatorTickReceipt extends LiveTick {
  readonly previousRevision: number
  readonly revision: number
  readonly fundedQ: number
  readonly spentQ: number
  readonly powerRevision: number
  readonly generatedQ?: number
  readonly retiredFuelGrams?: number
}

interface CountedFuelCustody {
  readonly catalogVersion: typeof SCOUT_FUEL_CATALOG_VERSION
  readonly maxWatts: number
  readonly queue: StoredCoreFuelQueue
  readonly converted: Readonly<Record<string, number>>
}

export interface FabricatorFunding {
  readonly power: PowerLedger
  readonly fuel?: CountedFuelCustody
  /** Null only on an explicitly provisioned ship awaiting its first verified anchor. */
  readonly clock: (LiveTick & { readonly last?: FabricatorTickReceipt }) | null
}

interface SettlementPorts<Tick extends LiveTick> {
  /** Locks the verified current region owner/tick in the caller's transaction. */
  readonly guardLive: (regionId: string, tick: Tick, session: ClientSession) => Promise<boolean>
  /** Locks a freshly recovered, verified checkpoint anchor. Ordinary pulses must fail this check. */
  readonly guardRecovery: (regionId: string, tick: Tick, session: ClientSession) => Promise<boolean>
  /** Read-only disclosure of competing loads. This boundary accepts only an empty list. */
  readonly otherRequests: (shipId: string, tick: Tick, session: ClientSession) => Promise<readonly PowerRequest[]>
}

/** Settles one verified live tick, including conversion on ships provisioned with counted fuel. */
export function openFabricatorSettlement<Tick extends LiveTick>(
  db: Db, regionId: string, shipId: string, priority: number, ports: SettlementPorts<Tick>,
) {
  if (!nonnegative(priority)) throw Error('Invalid Fabricator power priority')
  async function read(session: ClientSession) {
    const ship = await db.collection<Ship<FabricatorCustody>>('ship_custody')
      .findOne({ _id: shipKey(regionId, shipId), regionId, shipId }, { session })
    const funding = ship?.state.funding
    if (!ship || ship.state.shipId !== shipId || !funding || !nonnegative(ship.revision) || !nonnegative(ship.watermark)) {
      throw Error('Unprovisioned Fabricator settlement custody')
    }
    validateFabricator(ship.state.fabricator)
    validatePowerLedger(funding.power)
    const fuel = funding.fuel
    if (fuel !== undefined && (!fuel || fuel.catalogVersion !== SCOUT_FUEL_CATALOG_VERSION || !nonnegative(fuel.maxWatts))) {
      throw Error('Invalid counted fuel custody')
    }
    const queue = fuel && decodeCoreFuelQueue(scoutCountedFuelCatalog, fuel.queue)
    if (fuel) {
      if (!fuel.converted || typeof fuel.converted !== 'object' || Array.isArray(fuel.converted)) {
        throw Error('Invalid counted fuel conversion ledger')
      }
      for (const [id, count] of Object.entries(fuel.converted)) {
        scoutCountedFuelCatalog.get(id)
        if (!nonnegative(count) || count === 0) throw Error('Invalid converted fuel item count')
      }
    }
    if (funding.clock !== null) {
      const { clock } = funding
      verifyShipTick(clock)
      const last = clock.last
      if (last && (last.fence !== clock.fence || last.tick !== clock.tick || !nonnegative(last.previousRevision) ||
          !nonnegative(last.revision) || last.revision !== last.previousRevision + 1 || last.revision > ship.revision ||
          !nonnegative(last.powerRevision) || last.powerRevision > funding.power.revision || !nonnegative(last.spentQ) ||
          ((last.generatedQ === undefined) !== (last.retiredFuelGrams === undefined)) ||
          (last.generatedQ !== undefined && (!fuel || !nonnegative(last.generatedQ) || last.generatedQ > funding.power.capacityQ)) ||
          (last.retiredFuelGrams !== undefined && (!nonnegative(last.retiredFuelGrams) ||
            (last.generatedQ === 0 && last.retiredFuelGrams !== 0))) ||
          (last.fundedQ !== 0 && last.fundedQ !== FABRICATOR_WATTS) || last.fundedQ !== last.spentQ)) {
        throw Error('Invalid committed Fabricator tick receipt')
      }
    }
    return { ship, funding, queue }
  }

  return {
    async resume(supplied: Tick) {
      const tick = structuredClone(supplied)
      verifyShipTick(tick)
      return db.client.withSession(session => session.withTransaction(async () => {
        if (!await ports.guardRecovery(regionId, tick, session)) throw Error('Unverified Fabricator recovery anchor')
        const { ship, funding } = await read(session)
        if (funding.clock?.fence === tick.fence && funding.clock.tick === tick.tick && !funding.clock.last) return
        if (funding.clock && funding.clock.fence >= tick.fence) throw Error('Fabricator recovery requires a newer fence')
        const state = { ...ship.state, funding: { ...funding, clock: { fence: tick.fence, tick: tick.tick } } }
        await commitShipCustody(db, ship, state, session)
      }, shipTransaction))
    },

    async settle(supplied: Tick, expectedRevision: number): Promise<FabricatorTickReceipt> {
      const tick = structuredClone(supplied)
      verifyShipTick(tick)
      if (!nonnegative(expectedRevision)) throw Error('Invalid Fabricator settlement revision')
      return db.client.withSession(session => session.withTransaction(async () => {
        const otherRequests = await ports.otherRequests(shipId, tick, session)
        if (!Array.isArray(otherRequests) || otherRequests.length !== 0) throw Error('Fabricator settlement does not support other power requests')
        if (!await ports.guardLive(regionId, tick, session)) throw Error('Unverified live Fabricator tick')
        const { ship, funding, queue } = await read(session)
        const { clock, power, fuel } = funding
        if (!clock || clock.fence !== tick.fence) throw Error('Fabricator recovery anchor required')
        if (clock.tick === tick.tick && clock.last) {
          if (clock.last.previousRevision !== expectedRevision) throw Error('Conflicting Fabricator tick retry')
          return clock.last
        }
        if (BigInt(tick.tick) !== BigInt(clock.tick) + 1n || ship.revision !== expectedRevision) {
          throw Error('Stale or nonconsecutive Fabricator tick')
        }
        const opening = ship.state.fabricator
        const requests: PowerRequest[] = []
        if (opening.job) requests.push({ consumerId: 'fabricator', eligibility: 'ordinary', priority, watts: FABRICATOR_WATTS, shortage: 'pause' })
        const maxWatts = fuel?.maxWatts ?? 0
        const offer = queue && generateCoreFuel(scoutCountedFuelCatalog, queue, maxWatts, BigInt(maxWatts))
        const allocation = allocatePowerTick(power, power.revision, requests, { maxWatts, availableQ: Number(offer?.generatedJ60 ?? 0n) })
        const accepted = offer && allocation.generatedQ === Number(offer.generatedJ60) ? offer
          : queue && generateCoreFuel(scoutCountedFuelCatalog, queue, maxWatts, BigInt(allocation.generatedQ))
        const fundedQ = allocation.grants.find(grant => grant.consumerId === 'fabricator')?.fundedQ ?? 0
        const fabricator = stepFabricator(opening, fundedQ)
        if (fabricatorSpentJ60(fabricator) - fabricatorSpentJ60(opening) !== fundedQ) throw Error('Fabricator spend mismatch')
        let fuelSettlement: Pick<FabricatorTickReceipt, 'generatedQ' | 'retiredFuelGrams'> = {}
        let nextFunding = funding
        if (fuel && queue && accepted) {
          const before = coreFuelMass(scoutCountedFuelCatalog, queue)
          const after = coreFuelMass(scoutCountedFuelCatalog, accepted.queue)
          const retired = accepted.completed.reduce((total, id) => total + BigInt(scoutCountedFuelCatalog.get(id).unitGrams), 0n)
          if (accepted.generatedJ60 !== BigInt(allocation.generatedQ) ||
              before.waitingGrams + before.activeInputGrams !== after.waitingGrams + after.activeInputGrams + retired) {
            throw Error('Counted fuel conservation mismatch')
          }
          const converted = { ...fuel.converted }
          for (const id of accepted.completed) {
            const count = (converted[id] ?? 0) + 1
            if (!nonnegative(count)) throw Error('Converted fuel item count overflow')
            converted[id] = count
          }
          fuelSettlement = { generatedQ: allocation.generatedQ, retiredFuelGrams: Number(retired) }
          nextFunding = { ...funding, fuel: { ...fuel, converted, queue: encodeCoreFuelQueue(accepted.queue) } }
        }
        const receipt = { ...fuelSettlement, fence: tick.fence, tick: tick.tick, previousRevision: ship.revision, revision: ship.revision + 1,
          fundedQ, spentQ: allocation.spentQ, powerRevision: allocation.state.revision }
        const state = { ...ship.state, fabricator, funding: { ...nextFunding, power: allocation.state, clock: { fence: tick.fence, tick: tick.tick, last: receipt } } }
        await commitShipCustody(db, ship, state, session)
        return receipt
      }, shipTransaction))
    },
  }
}
