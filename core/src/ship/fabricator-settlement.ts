import type { ClientSession, Db } from 'mongodb'
import { FABRICATOR_WATTS, fabricatorSpentJ60, stepFabricator, validateFabricator } from '../crafting/scoutFabricator'
import { settleCoreTick, validateCountedFuel, type CountedFuelCustody } from '../power/countedCore'
import { validatePowerLedger, type PowerLedger, type PowerRequest } from '../power/powerLedger'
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

export interface FabricatorFunding {
  readonly power: PowerLedger
  readonly fuel?: CountedFuelCustody
  readonly systemsWatts?: number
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
    if (fuel !== undefined) validateCountedFuel(fuel)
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
    return { ship, funding }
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
        const { ship, funding } = await read(session)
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
        const { allocation, ...converted } = settleCoreTick(power, fuel, requests)
        const fundedQ = allocation.grants.find(grant => grant.consumerId === 'fabricator')?.fundedQ ?? 0
        const fabricator = stepFabricator(opening, fundedQ)
        if (fabricatorSpentJ60(fabricator) - fabricatorSpentJ60(opening) !== fundedQ) throw Error('Fabricator spend mismatch')
        const fuelSettlement: Pick<FabricatorTickReceipt, 'generatedQ' | 'retiredFuelGrams'> = converted.fuel
          ? { generatedQ: allocation.generatedQ, retiredFuelGrams: converted.retiredGrams } : {}
        const nextFunding = converted.fuel ? { ...funding, fuel: converted.fuel } : funding
        const receipt = { ...fuelSettlement, fence: tick.fence, tick: tick.tick, previousRevision: ship.revision, revision: ship.revision + 1,
          fundedQ, spentQ: allocation.spentQ, powerRevision: allocation.state.revision }
        const state = { ...ship.state, fabricator, funding: { ...nextFunding, power: allocation.state, clock: { fence: tick.fence, tick: tick.tick, last: receipt } } }
        await commitShipCustody(db, ship, state, session)
        return receipt
      }, shipTransaction))
    },
  }
}
