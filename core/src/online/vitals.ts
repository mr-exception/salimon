import { advanceSurvival, freshSurvival, recoverOffline, survivalPolicy, type SurvivalState } from '../survival/survival'
import { inWorld, type Avatar, type OnlineState } from './region-state'

// Hunger stays off until live characters can get food.
const liveHungerPerTick = 0

/** Survival keeps absolute times in milliseconds. Here they follow the universe clock, not the host's. */
const timeAt = (tick: string) => Number(BigInt(tick) * 50n / 3n)

/** Condition of a character that may come from before live survival. */
export const vitalsOf = ({ vitals }: Pick<Avatar, 'vitals'>, tick: string): SurvivalState => vitals ?? freshSurvival(timeAt(tick))
/** What tiredness allows. A character that has not lived a tick yet is rested. */
export const abilities = ({ vitals }: Pick<Avatar, 'vitals'>) => survivalPolicy(vitals ?? freshSurvival())

/** Time out of the world is rest. */
export const rested = (character: Pick<Avatar, 'vitals'>, tick: string) => recoverOffline(vitalsOf(character, tick), timeAt(tick))

/** One tick awake for every character in the world, also while its connection is briefly lost. */
export function stepVitals(state: OnlineState, fence: number, tick: string): OnlineState {
  const avatars = Object.fromEntries(Object.entries(state.avatars).map(([runId, avatar]) => [runId, !inWorld(avatar, fence) ? avatar :
    { ...avatar, vitals: { ...advanceSurvival(vitalsOf(avatar, tick), 1, undefined, liveHungerPerTick), offlineAtMs: timeAt(tick) } }]))
  return { ...state, avatars }
}
