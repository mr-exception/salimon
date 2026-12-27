import type { ClientSession, Db } from 'mongodb'
import type { LootOutcome } from '../characters/loot-custody'
import type { LifecycleFrame } from '../characters/run-persistence'
import { exactLoot } from '../loot/physical-recovery'
import { lootSubjects, type LootRetention } from '../loot/valuation'
import type { Avatar, LiveLoot, OnlineState } from './region-state'
import { posture } from './walking'

/** The published Scout fixtures share this interaction reach. */
const lootReachM = 1.9

/** Whether someone stands near enough to take something from a place, or to hand something over. */
export function inHandsReach(avatar: Avatar, frame: LifecycleFrame) {
  const at = avatar.frame
  return posture(avatar) === 'standing' && at.kind === frame.kind && at.supportId === frame.supportId &&
    Math.hypot(...at.position.map((value, axis) => value - frame.position[axis]!)) <= lootReachM + 1e-9
}

/** The entity ID of a container. The container of a dead character has that character's own ID in its record. */
export const lootEntityId = (id: string) => 'loot:' + id
/** The record behind an entity ID. */
export const lootRecordId = (lootId: string) => lootId.slice(lootEntityId('').length)

/** Read the public loot of one region that lies on the ground, aboard a ship, in a wreck or in the station. Its records are canonical. */
export function openLiveLoot(db: Db, regionId: string, retention: LootRetention) {
  const records = db.collection<LootOutcome>('character_loot_outcomes')
  const placed = { version: 1, 'frame.regionId': regionId, 'frame.kind': { $in: ['planet-fixed', 'ship-local', 'wreck-local', 'station-local'] } } as const
  /** What lies in a wreck shares the lifetime of the wreck. */
  function live({ _id, frame, recovery, items, equipment, tick }: LootOutcome): LiveLoot {
    const contents = recovery ? exactLoot(recovery.remaining.items, recovery.remaining.equipment) : exactLoot(items, equipment)
    return { lootId: lootEntityId(_id), revision: recovery?.revision ?? 0, frame, contents,
      expiresAt: frame.kind === 'wreck-local' ? null : retention.evaluate(lootSubjects(contents), tick.tick).expiresAtTick }
  }
  const there = { $or: [{ recovery: { $exists: false } }, { 'recovery.status': 'public' }] }

  return {
    /** Everything that is still there. */
    async all(session: ClientSession): Promise<OnlineState['loot']> {
      const rows = await records.find({ ...placed, ...there }, { session }).toArray()
      return Object.fromEntries(rows.map(row => [lootEntityId(row._id), live(row)]))
    },
    /** Containers that an outcome filled or changed, also when they are empty now. */
    async read(ids: readonly (string | null | undefined)[], session: ClientSession): Promise<{ readonly loot?: readonly LiveLoot[] }> {
      const known = ids.filter(id => id != null)
      const rows = known.length ? await records.find({ ...placed, _id: { $in: known } }, { session }).toArray() : []
      return rows.length ? { loot: rows.map(live) } : {}
    },
    /** Everything that one wreck holds. */
    async inWreck(wreckId: string, session: ClientSession): Promise<{ readonly loot: readonly LiveLoot[] }> {
      const rows = await records.find({ ...placed, ...there, 'frame.kind': 'wreck-local', 'frame.supportId': wreckId }, { session }).toArray()
      return { loot: rows.map(live) }
    },
    /** Physical access is the only condition. It does not matter whose things these were. */
    reaches: (avatar: Avatar, { frame }: LiveLoot) => inHandsReach(avatar, frame),
  }
}
