import { advanceSurvival, freshSurvival, METER, recoverOffline, survivalPolicy, type SurvivalState } from '../survival/survival'
import type { Climate } from '../world/environment'
import { exposeTo } from './exposure'
import { inWorld, type Avatar, type OnlineState } from './region-state'

/** Approved for the live world: a full stomach lasts three hours. */
const liveHungerPerTick = METER / (3 * 3600 * 60)
/** Approved: one ration restores 40 of 100 points. */
const rationHunger = METER * .4

/** Survival keeps absolute times in milliseconds. Here they follow the universe clock, not the host's. */
const timeAt = (tick: string) => Number(BigInt(tick) * 50n / 3n)

/** Condition of a character that may come from before live survival. */
export const vitalsOf = ({ vitals }: Pick<Avatar, 'vitals'>, tick: string): SurvivalState => vitals ?? freshSurvival(timeAt(tick))
/** What tiredness allows. A character that has not lived a tick yet is rested. */
export const abilities = ({ vitals }: Pick<Avatar, 'vitals'>) => survivalPolicy(vitals ?? freshSurvival())

/** Time out of the world is rest. */
export const rested = (character: Pick<Avatar, 'vitals'>, tick: string) => recoverOffline(vitalsOf(character, tick), timeAt(tick))

/** Eat one ration. What does not fit is wasted. */
export const fed = (vitals: SurvivalState): SurvivalState =>
  ({ ...vitals, hunger: Math.min(METER, vitals.hunger + rationHunger), starvationTicks: 0 })

/** One tick awake for every character in the world, also while its connection is briefly lost. */
export function stepVitals(state: OnlineState, fence: number, tick: string, climateOf?: (avatar: Avatar) => Climate): OnlineState {
  const live = (avatar: Avatar): Avatar => {
    const { exposure, ...rest } = avatar
    const hazards = climateOf && exposeTo(climateOf(avatar), exposure, state.cargo[avatar.runId]?.inventory.equipment)
    const before = vitalsOf(avatar, tick)
    const vitals = { ...advanceSurvival(before, 1, hazards?.damage, liveHungerPerTick), offlineAtMs: timeAt(tick) }
    // Starvation starts its count again when it takes health. Natural recovery in the same tick could hide a loss from the health itself.
    const starved = before.starvationTicks > 0 && before.hunger === 0 && vitals.starvationTicks === 0
    // The dead keep what killed them until their death settles.
    const after = hazards ? hazards.after() : exposure
    return { ...rest, vitals, ...(after && { exposure: after }), ...((starved || before.health > 0 && hazards?.after().harm) && { damagedAt: tick }) }
  }
  return { ...state, avatars: Object.fromEntries(Object.entries(state.avatars).map(([runId, avatar]) => [runId, inWorld(avatar, fence) ? live(avatar) : avatar])) }
}
