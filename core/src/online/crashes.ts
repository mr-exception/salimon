import type { ClientSession, Db } from 'mongodb'
import type { SafeLogoutPorts } from '../characters/safe-logout'
import type { GameplayContext } from '../characters/presence'
import type { openLiveDeath } from '../characters/unsafe-logout'
import { SCOUT_FLIGHT } from '../flight/scout-flight'
import { SCOUT_STRUCTURE } from '../loot/scout-policy'
import { SCOUT_LOCKER, SCOUT_POINTS } from '../movement/scout-geometry'
import type { openMachineCustody } from '../ship/machine-custody'
import { lockerFunded, lockerGrams, lockerStoreId, UTILITY_LOCKER, type UtilityLocker } from '../ship/utility-locker'
import { cross, dot, type Vec3 } from '../world/vector'
import { openTerminalWrecks, wreckStockIds, type TerminalWreckPorts } from '../wrecks/terminal-conversion'
import type { openLiveLoot } from './loot'
import type { openLiveWrecks } from './scanner'
import type { LandedShip, LifecycleEffect, WorldChange } from './region-state'

type Manifest = NonNullable<Awaited<ReturnType<TerminalWreckPorts['resolveDamage']>>>

const partId = 'scout', lockerPartId = 'utility-locker'
const lockerPoint = [SCOUT_LOCKER.x, SCOUT_LOCKER.y] as const
const machinePoints: Readonly<Record<string, readonly [number, number]>> = {
  'wreck-core-waiting': SCOUT_POINTS.core, 'wreck-fabricator-tray': SCOUT_POINTS.fabricator, 'wreck-gear-bench': SCOUT_POINTS.bench,
  'wreck-utility-locker': lockerPoint,
}

/** No parts list of the Scout is approved yet, so its dry mass stays one undivided part without a salvage yield. */
export const scoutPart = { id: partId, definitionId: SCOUT_STRUCTURE, kind: 'structure', materials: { 'scout:undivided': SCOUT_FLIGHT.dryMassKg * 1000 },
  conditionPermille: 1000, upgradeRank: 0 } as const

/** Attitude of a ship whose Ahead axis is its local up. Flight does not simulate roll. */
export function attitude(heading: Vec3): readonly [number, number, number, number] {
  const up: Vec3 = [0, 1, 0], w = 1 + dot(up, heading)
  if (w < 1e-9) return [1, 0, 0, 0]
  const [x, y, z] = cross(up, heading), size = Math.hypot(x, y, z, w)
  return [x / size, y / size, z / size, w / size]
}

/** Settle a destroyed Scout inside the region owner's transaction. Damage is ship-wide: everyone aboard dies, and one
 * wreck keeps the whole mass and cargo where the ship hit the ground. */
export function openCrashes(db: Db, ports: Pick<SafeLogoutPorts, 'transaction' | 'authorize' | 'validateFrame'>, lifecycle: {
  readonly lockPresence: TerminalWreckPorts['pods']['lockPresence']
  readonly die: ReturnType<typeof openLiveDeath>
  readonly machinery: ReturnType<typeof openMachineCustody>
  readonly loot: ReturnType<typeof openLiveLoot>
  readonly wrecks: ReturnType<typeof openLiveWrecks>
}, gravityModelId: string) {
  const { lockPresence, die, machinery, loot, wrecks } = lifecycle

  function manifest(ship: LandedShip, locker: UtilityLocker | undefined, stock: readonly string[], facts: Pick<Manifest, 'eventId' | 'tick' | 'shipRevision'>): Manifest {
    const { shipId, frame, flight } = ship
    const { motion: { positionM, velocityMps }, heading } = flight!, built = locker && lockerFunded(locker)
    return { ...facts, kind: 'terminal-ship-damage', sourceHistoryRef: facts.eventId,
      pose: { ...frame, position: positionM, velocity: velocityMps, angularVelocity: [0, 0, 0], orientation: attitude(heading), gravityModelId } as Manifest['pose'],
      parts: [scoutPart, ...(built ? [{ id: lockerPartId, definitionId: UTILITY_LOCKER.definitionId, kind: 'module' as const,
          materials: { 'utility-locker:undivided': lockerGrams(locker) }, conditionPermille: 1000, upgradeRank: 0 }] : [])],
      outcomes: [partId, ...(built ? [lockerPartId] : [])].map(id => ({ id, status: 'destroyed-salvageable' as const, conditionPermille: 0 })),
      coreModuleId: partId, fabricatorModuleId: partId, benchModuleId: partId,
      storage: stock.map(id => {
        const [x, z] = machinePoints[id] ?? (id === lockerStoreId(shipId) ? lockerPoint : SCOUT_POINTS.storage)
        return { id, partId, fate: 'retained', anchor: { proofId: facts.eventId,
          frame: { version: 1, kind: 'ship-local', regionId: frame.regionId, supportId: shipId, position: [x, 0, z] } } }
      }) }
  }

  return async function crash(shipId: string, { world, machines }: LifecycleEffect, context: GameplayContext, session: ClientSession) {
    const ship = world.ships[shipId], live = machines[shipId]
    if (!ship?.flight?.down || !live) throw Error('No crashed ship to settle')
    const { operationId, regionId, tick } = context
    const dead: string[] = []
    for (const { runId, presenceRevision, accountId, actorId, sessionId, frame } of Object.values(world.avatars)) {
      if (frame.kind !== 'ship-local' || frame.supportId !== shipId) continue
      await die({ ...context, accountId, actorId, sessionId }, { runId, presenceRevision }, 'crash')
      dead.push(runId)
    }
    const podAnchor = async (runId: string) => {
      const binding = await db.collection<{ runId: string; podId: string; active: boolean }>('spawn_bindings').findOne({ runId, active: true }, { session })
      const pod = binding && await db.collection<{ _id: string; frame: LandedShip['frame'] }>('stasis_pods').findOne({ _id: binding.podId }, { session })
      return pod && { frame: pod.frame, proofId: operationId }
    }
    // The wreck holds what the ship held at this tick, not at its last request.
    const shipRevision = await machinery.record(regionId, live, tick, session)
    const conversion = openTerminalWrecks(db, { ...ports,
      async mayInspect() { return false },
      async resolveDamage(row, eventId, tick) { return manifest(ship, live.machines.locker, wreckStockIds(row), { eventId, tick, shipRevision: row.revision }) },
      pods: { ...ports, lockPresence,
        async settlePower() { return null },
        async verifyInteraction(action, pod) { return action.kind === 'destroyed' && pod.shipId === shipId ? { physicalOccupantRunId: null } : null },
        async validateLoot(run) { return podAnchor(run._id) },
      },
    })
    const { sessionId, ...command } = context
    const { wreckId, podOutcomes } = await conversion.convert({ ...command, operationId: operationId + ':wreck' }, { shipId, eventId: operationId, shipRevision })
    const change: WorldChange = { removed: dead, destroyed: [shipId], ...await loot.inWreck(wreckId, session),
      wreck: (await wrecks(session, wreckId))[wreckId]! }
    return { result: { kind: 'ship-destroyed', shipId, wreckId, speedMps: ship.flight.down.speedMps, dead, podOutcomes }, change }
  }
}
