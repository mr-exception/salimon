import { LOOT_WATCHED_M } from '../loot/scout-policy'
import { lootSubjects, type LootRetention } from '../loot/valuation'
import type { LiveTick } from '../ship/ship-custody'
import type { ExpiryRequest, LiveWreck, OnlineState } from './region-state'
import type { openWalking } from './walking'

/** Lifetimes last days, so looking once a second is enough. */
const checkEveryTicks = 60n

/** Decides when loot and wrecks have lain there long enough. */
export function openLifetimes(retention: LootRetention, walking: Pick<ReturnType<typeof openWalking>, 'watched'>) {
  /** A wreck shares one grade with everything in it. More contents never shorten its life. */
  function over({ loot }: OnlineState, { wreckId, structure, createdAt }: LiveWreck, at: bigint) {
    const passed = (subjects: LiveWreck['structure']) => {
      const { canExpire, expiresAtTick } = retention.evaluate(subjects, createdAt)
      return canExpire && expiresAtTick !== null && at >= BigInt(expiresAtTick)
    }
    return passed(structure) && passed([...structure, ...Object.values(loot).flatMap(({ frame, contents }) =>
      frame.kind === 'wreck-local' && frame.supportId === wreckId ? lootSubjects(contents) : [])])
  }

  return {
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
      const wreck = Object.values(state.wrecks).find(wreck => over(state, wreck, at) && left(wreck))
      return wreck && { kind: 'expire-loot', wreckId: wreck.wreckId }
    },
  }
}
