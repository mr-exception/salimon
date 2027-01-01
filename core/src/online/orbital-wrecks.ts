import type { ClientSession, Db } from 'mongodb'
import type { LootOutcome } from '../characters/loot-custody'
import { SCOUT_FLIGHT } from '../flight/scout-flight'
import { exactLoot } from '../loot/physical-recovery'
import { SCOUT_POINTS } from '../movement/scout-geometry'
import type { LiveTick } from '../ship/ship-custody'
import { publishedWorlds } from '../world/catalog'
import type { Station } from '../world/station'
import { ORBITAL_WRECK, orbitalWreck, wreckPeriod } from '../wrecks/orbital-wreck'
import type { Wreck } from '../wrecks/terminal-conversion'
import { attitude, scoutPart } from './crashes'
import type { openLiveLoot } from './loot'
import type { LiveFlight, OnlineState, OrbitalWreckRequest, WorldChange } from './region-state'
import type { openLiveWrecks } from './scanner'

/** Periods last days, so looking once a second is enough. */
const checkEveryTicks = 60n

/** Bring abandoned Scouts into orbit. Each one is a wreck with its own record and cargo from the start. */
export function openOrbitalWrecks(db: Db, { regionId, planetId, frameId, station, radiusM, muM3PerS2 }: { readonly regionId: string; readonly planetId: string; readonly frameId: string
  readonly station: Station | null; readonly radiusM: number; readonly muM3PerS2: number }, { loot, wrecks }: { readonly loot: ReturnType<typeof openLiveLoot>; readonly wrecks: ReturnType<typeof openLiveWrecks> }) {
  // The first planet was alone, so its wrecks have names without a region.
  const suffix = regionId === publishedWorlds.bundles[0]!.regionId ? '' : '-' + regionId
  return {
    /** The next one, unless one is still there or this period already brought one. Its approved orbit counts from the station, so none comes without a station. */
    due({ wrecks, wreckPeriod: latest = -1 }: Pick<OnlineState, 'wrecks' | 'wreckPeriod'>, tick: string): OrbitalWreckRequest | undefined {
      const at = BigInt(tick), period = wreckPeriod(at)
      return !station || at % checkEveryTicks || period <= latest || Object.values(wrecks).some(({ flight }) => flight) ? undefined : { kind: 'orbital-wreck', period }
    },

    /** Create it inside the region owner's transaction. Its orbit follows from the period and the universe clock. */
    async place({ period }: OrbitalWreckRequest, { operationId, tick, epochS }: { readonly operationId: string; readonly tick: LiveTick; readonly epochS: number }, session: ClientSession): Promise<WorldChange> {
      const wreckId = 'wreck:orbital-' + period + suffix, { items, modules } = ORBITAL_WRECK
      const cargo = exactLoot({ ...items }, [{ id: `gear:0:orbital-wreck-${period}${suffix}`, definitionId: modules[period % modules.length]!, remaining: '1000/1', location: { kind: 'inventory' } }])
      const { plan, positionM, velocityMps, ...hull } = orbitalWreck(period, station!.poseAt(epochS), radiusM, muM3PerS2)
      const place = { version: 1, regionId, supportId: planetId, position: positionM } as const
      await db.collection<Wreck>('wreck_custody').insertOne({ _id: wreckId, version: 1, regionId, shipId: wreckId, eventId: operationId, sourceHistoryRef: operationId,
        pose: { ...place, kind: 'open-space', velocity: velocityMps, angularVelocity: hull.spin, orientation: attitude(hull.heading), gravityModelId: frameId }, tick,
        navigation: 'permanently-disabled', parts: [{ ...scoutPart, conditionPermille: 0, status: 'destroyed-salvageable' }], retainedProcessGrams: 0 }, { session })
      const [x, z] = SCOUT_POINTS.storage
      await db.collection<LootOutcome>('character_loot_outcomes').insertOne({ _id: wreckId + ':storage', version: 1, reason: 'wreck-storage', wreckId, sourceStoreId: 'storage', operationId, tick,
        frame: { version: 1, kind: 'wreck-local', regionId, supportId: wreckId, position: [x, 0, z] }, proofId: operationId, ...cargo }, { session })
      const flight: LiveFlight = { ...hull, plan, orbiting: true, tick: tick.tick,
        motion: { epochS, positionM, velocityMps, massKg: SCOUT_FLIGHT.dryMassKg + cargo.grams / 1000, frameId } }
      return { wreck: { ...(await wrecks(session, wreckId))[wreckId]!, flight }, wreckPeriod: period, ...await loot.inWreck(wreckId, session) }
    },

    /** The recorded wrecks on the ground, and those in orbit as far as recovery came. Later outcomes bring and end the others. */
    recovered: (state: Pick<OnlineState, 'wrecks'>, recorded: OnlineState['wrecks']): OnlineState['wrecks'] =>
      Object.fromEntries([...Object.entries(recorded).filter(([, { frame }]) => frame.kind !== 'open-space'), ...Object.entries(state.wrecks).filter(([, { flight }]) => flight)]),
  }
}
