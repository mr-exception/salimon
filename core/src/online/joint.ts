import { randomUUID } from 'node:crypto'
import { workQueue } from '../admission'
import type { JointOutcome } from '../simulation/checkpoint-runtime'
import type { CriticalResult } from '../simulation/critical-operations'
import type { SimulationTick } from '../simulation/scheduler'
import type { LifecycleEffect } from './region-state'

/** A region that waits, and its world since then. */
export interface Held<Region> {
  readonly region: Region
  readonly tick: SimulationTick
  readonly effect: LifecycleEffect
}

interface Turn<Region> {
  readonly region: Region
  /** Set while the region holds still. */
  held?: Held<Region>
  readonly holds: (held: Held<Region> | null) => void
  readonly outcome: Promise<CriticalResult | null>
  readonly decide: (elsewhere: CriticalResult | null) => void
  readonly fail: (error: unknown) => void
  /** The transaction of the other region counts on this one now. */
  claimed: boolean
  readonly settled?: (elsewhere: CriticalResult, held: Held<Region>) => void
}

/** Decisions that concern two regions. First the second region holds still, then the one that was asked decides for both in one
 * transaction, and then each applies its own part. Only one runs at a time, so two of them in opposite directions cannot wait
 * for each other. A region that does not answer in time is let go, and nothing has changed. */
export function openJointTurns<Region>(limits: { readonly waitMs: number; readonly waiting: number }) {
  const queue = workQueue({ running: 1, ...limits }), turns = new Map<string, Turn<Region>>()

  return {
    /** Hold `region` still with `hold` and then ask with `ask`. `settled` hears of a durable change there before the region applies it. */
    async run<Answer>(region: Region, hold: (joint: string) => void, ask: (joint: string) => Promise<Answer>, settled?: Turn<Region>['settled']): Promise<Answer> {
      const { answer } = await queue.run(async () => {
        const joint = randomUUID()
        const none = () => undefined
        let holds: Turn<Region>['holds'] = none, decide: Turn<Region>['decide'] = none, fail: Turn<Region>['fail'] = none
        const still = new Promise<Held<Region> | null>(resolve => { holds = resolve })
        const outcome = new Promise<CriticalResult | null>((resolve, reject) => { decide = resolve; fail = reject })
        outcome.catch(() => undefined)
        const turn: Turn<Region> = { region, holds, outcome, decide, fail, claimed: false, ...(settled && { settled }) }
        function release() {
          if (turn.claimed) return
          turns.delete(joint)
          holds(null)
          decide(null)
        }
        turns.set(joint, turn)
        const timer = setTimeout(release, limits.waitMs)
        try {
          hold(joint)
          if (!await still) throw Error('The other region did not answer in time')
          const answer = ask(joint)
          answer.catch(release)
          // The next turn can begin once this one is decided, also before its answer is out.
          await outcome
          return { answer }
        } finally {
          clearTimeout(timer)
          release()
          turns.delete(joint)
        }
      })
      return answer
    },

    /** The region holds still from this tick on. The promise ends with its part of the outcome. */
    async held(joint: string, tick: SimulationTick, effect: LifecycleEffect) {
      const turn = turns.get(joint)
      if (!turn) return null
      turn.held = { region: turn.region, tick, effect }
      turn.holds(turn.held)
      return turn.outcome
    },

    /** Count on the region that holds still. It is not let go any more until the outcome is known. */
    claim(joint: string): JointOutcome | undefined {
      const turn = turns.get(joint)
      if (!turn?.held) return undefined
      const { held } = turn
      turn.claimed = true
      return {
        settled(elsewhere) {
          if (elsewhere) turn.settled?.(elsewhere, held)
          turn.decide(elsewhere)
        },
        failed: turn.fail,
      }
    },

    /** The region that holds still, once it is claimed. */
    partner(joint: string) {
      const turn = turns.get(joint)
      return turn?.claimed ? turn.held : undefined
    },
  }
}

export type JointTurns<Region> = ReturnType<typeof openJointTurns<Region>>
