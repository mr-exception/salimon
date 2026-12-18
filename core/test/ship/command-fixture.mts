import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { Db } from 'mongodb'
import type { RegionResult } from '../../src/checkpoint-qualification/region.ts'
import type { ShipCommand } from '../../src/ship/command-boundary.ts'
import type { PowerRequest } from '../../src/power/powerLedger.ts'
import type { ResourceLedger, ResourceStoreCatalog } from '../../../client/src/resourceLedger.ts'
import { reserveCraftingIngredients } from '../../../client/src/craftingSources.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../client/src/resourceCatalog.ts'
import { claimFabricatorOutput, FABRICATOR_GRAMS, FABRICATOR_TICKS, MARKER_KIT_ID } from '../../../client/src/scoutFabricator.ts'
import { QualificationRegion, seedQualificationRegion } from '../flight-program/offline-fixture.mts'

const require = createRequire(import.meta.url)
const { ShipCommandBoundary } =
  require('../../dist/ship/command-boundary.js') as typeof import('../../src/ship/command-boundary.ts')

type Tick = Extract<RegionResult, { kind: 'active' }>
type Ledger = ResourceLedger & Required<Pick<ResourceLedger, 'fabricator'>>
export const claim = { operationId: 'first-claim', expectedRevision: 0,
  intent: { kind: 'claim', machine: 'fabricator', jobId: 1 } } as const satisfies ShipCommand
export const start = { operationId: 'new-job', expectedRevision: 1,
  intent: { kind: 'start', machine: 'fabricator', recipeId: MARKER_KIT_ID } } as const satisfies ShipCommand
const shipId = 'ship:scout'
const stores: ResourceStoreCatalog = {
  cabinet: { shipId, capacitySlots: 12, capacityGrams: 50_000 },
  locked: { shipId, capacitySlots: 12, capacityGrams: 50_000 },
}
const state: Ledger = {
  revision: 0, sources: {},
  inventory: { capacityGrams: 10_000, capacitySlots: 12, items: {}, quantities: {} },
  stores: {
    cabinet: { id: 'cabinet', ...stores.cabinet!, shipId, quantities: {}, items: { mineral: 2 } },
    locked: { id: 'locked', ...stores.locked!, shipId, quantities: {}, items: { mineral: 2 } },
  },
  fabricator: { otherSpentJ60: 0, started: 1, completed: 1, claimed: 0, job: null,
    tray: { jobId: 1, itemId: MARKER_KIT_ID, count: 1 } },
}

export async function seed(db: Db, region: string) {
  await seedQualificationRegion(db, region, 0)
  await db.collection<{ _id: string; sequence: number }>('ship_operation_sequences').insertOne({ _id: region, sequence: 0 })
  const ship = { _id: JSON.stringify([region, shipId]), regionId: region,
    shipId, revision: 0, watermark: 0, containers: [
      { id: 'cabinet', shipId }, { id: 'locked', shipId }, { id: 'cross-ship', shipId: 'ship:foreign' },
    ],
    craftingGrants: [{ actorId: 'owner', containerIds: ['cabinet'] }], state }
  await db.collection<typeof ship>('ship_custody').insertOne(ship)
}

export function open(db: Db, region: string, time: { ms: number }) {
  const clock = new QualificationRegion(db, region, () => time.ms)
  const boundary = (target = region) => new ShipCommandBoundary<Ledger, Tick>(db, target, {
    resolveSession: async (id) => {
      if (id === 'owner-session') return { actorId: 'owner', shipId }
      if (id === 'guest-session') return { actorId: 'guest', shipId }
      return null
    },
    checkTick: (scope, tick, session, mode) => mode === 'write'
      ? clock.guardFixtureWrite(scope, tick, session) : clock.verifyFixtureRead(scope, tick, session),
    transition: (ledger, intent, access) => {
      assert.equal(intent.machine, 'fabricator')
      assert.deepEqual(access.authorizedContainerIds, ['cabinet'])
      if (intent.kind === 'claim') {
        return { ...ledger, ...claimFabricatorOutput(ledger.fabricator, ledger.inventory, intent.jobId,
          RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), revision: ledger.revision + 1 }
      }
      assert.equal(intent.recipeId, MARKER_KIT_ID)
      assert.equal(ledger.fabricator.job, null)
      assert.equal(ledger.fabricator.tray, null)
      const { inventory, stores: stock, reservedGrams } = reserveCraftingIngredients(ledger, ledger.revision, stores,
        { shipId: access.shipId, authorizedContainerIds: new Set(access.authorizedContainerIds) },
        { mineral: 1 }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
      assert.equal(reservedGrams, FABRICATOR_GRAMS)
      const id = ledger.fabricator.started + 1
      return { ...ledger, inventory, stores: stock, revision: ledger.revision + 1, fabricator: {
        ...ledger.fabricator, started: id,
        job: { id, recipeId: MARKER_KIT_ID, remainingTicks: FABRICATOR_TICKS, reservedGrams, powerPaused: false },
      } }
    },
  })
  return { clock, boundary }
}

const { openFabricatorBoundary } =
  require('../../dist/ship/fabricator-boundary.js') as typeof import('../../src/ship/fabricator-boundary.ts')
const { openFabricatorSettlement } =
  require('../../dist/ship/fabricator-settlement.js') as typeof import('../../src/ship/fabricator-settlement.ts')

export function openFundedFabricator(db: Db, time: { ms: number; connected: boolean; coreReach?: boolean; otherRequests?: readonly PowerRequest[] }) {
  const region = 'home'
  const clock = new QualificationRegion(db, region, () => time.ms)
  const commands = openFabricatorBoundary<Tick>(db, region, shipId, { cabinet: stores.cabinet! }, {
    resolveSession: async id => time.connected && id === 'owner-session'
      ? { actorId: 'owner', characterId: 'pilot', shipId, regionId: region } : null,
    authorizeInteraction: async () => time.connected,
    authorizeFuelInteraction: async () => time.connected && time.coreReach === true,
    checkTick: (scope, tick, session, mode) => mode === 'write'
      ? clock.guardFixtureWrite(scope, tick, session) : clock.verifyFixtureRead(scope, tick, session),
  })
  const settlement = openFabricatorSettlement<Tick>(db, region, shipId, 1, {
    guardLive: (scope, sample, session) => clock.guardFixtureWrite(scope, sample, session),
    guardRecovery: (scope, sample, session) => clock.guardFixtureRecovery(scope, sample, session),
    otherRequests: async () => time.otherRequests ?? [],
  })
  return { clock, commands, settlement }
}
