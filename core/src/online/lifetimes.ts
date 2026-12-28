import { LOOT_WATCHED_M } from '../loot/scout-policy'
import { lootSubjects, type LootRetention, type Valuation } from '../loot/valuation'
import type { LifetimeView, LootGrade } from '../gameplay-network/protocol'
import type { LiveTick } from '../ship/ship-custody'
import type { Avatar, ExpiryRequest, LiveLoot, LiveWreck, OnlineState } from './region-state'
import type { openWalking } from './walking'

/** Lifetimes last days, so looking once a second is enough. */
const checkEveryTicks = 60n

/** Decides when loot and wrecks have lain there long enough. */
export function openLifetimes(retention: LootRetention, walking: Pick<ReturnType<typeof openWalking>, 'watched'>) {
  const gradeOf = ({ grade }: Valuation) => grade as LootGrade | null
  const endOf = ({ canExpire, expiresAtTick }: Valuation) => canExpire ? expiresAtTick : null

  /** A wreck shares one grade with everything in it. More contents never shorten its life. */
  function ofWreck({ loot }: Pick<OnlineState, 'loot'>, { wreckId, structure, createdAt }: LiveWreck): LifetimeView {
    const bare = retention.evaluate(structure, createdAt)
    const full = retention.evaluate([...structure, ...Object.values(loot).flatMap(({ frame, contents }) =>
      frame.kind === 'wreck-local' && frame.supportId === wreckId ? lootSubjects(contents) : [])], createdAt)
    const ends = [bare, full].map(endOf)
    return { grade: gradeOf(full), expiresAtTick: ends.some(end => end === null) ? null : ends.reduce((a, b) => BigInt(a!) > BigInt(b!) ? a : b)! }
  }

  return {
    /** The wreck that a character is in. */
    around(state: Pick<OnlineState, 'loot' | 'wrecks'>, { frame }: Pick<Avatar, 'frame'>): LifetimeView & { readonly id: string } | undefined {
      const wreck = frame.kind === 'wreck-local' ? state.wrecks[frame.supportId] : undefined
      return wreck && { id: wreck.wreckId, ...ofWreck(state, wreck) }
    },
    /** A container that does not lie in a wreck. */
    ofLoot: ({ contents, expiresAt }: Pick<LiveLoot, 'contents' | 'expiresAt'>): LifetimeView =>
      ({ grade: gradeOf(retention.evaluate(lootSubjects(contents), '0')), expiresAtTick: expiresAt }),
    /** The next thing that disappears. It waits while someone is near. */
    due(state: OnlineState, { fence, tick }: LiveTick): ExpiryRequest | undefined {
      const at = BigInt(tick)
      if (at % checkEveryTicks) return
      const unwatched = ({ frame }: Pick<LiveWreck, 'frame'>) => !walking.watched(state, fence, frame, LOOT_WATCHED_M)
      const left = ({ wreckId, frame, flight }: LiveWreck) => flight
        // Nobody can stay behind in space, not even someone whose connection an earlier owner lost.
        ? !Object.values(state.avatars).some(avatar => avatar.frame.supportId === wreckId) && unwatched({ frame: { ...frame, kind: 'wreck-local', supportId: wreckId } })
        : unwatched({ frame })
      const loot = Object.values(state.loot).find(container => container.expiresAt !== null && at >= BigInt(container.expiresAt) && unwatched(container))
      if (loot) return { kind: 'expire-loot', lootId: loot.lootId, revision: loot.revision }
      const wreck = Object.values(state.wrecks).find(wreck => {
        const { expiresAtTick } = ofWreck(state, wreck)
        return expiresAtTick !== null && at >= BigInt(expiresAtTick) && left(wreck)
      })
      return wreck && { kind: 'expire-loot', wreckId: wreck.wreckId }
    },
  }
}
