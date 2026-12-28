import type { LifetimeView } from '../../../core/src/gameplay-network/protocol.ts'
import { duration } from './time.ts'

/** Core's fixed clock. */
const ticksPerSecond = 60

/** What Core said about how long something stays. The time comes from Core's own ticks, never from this computer. */
export function lifetimeText({ grade, expiresAtTick }: LifetimeView, tick: number) {
  const left = expiresAtTick === null ? undefined : (Number(expiresAtTick) - tick) / ticksPerSecond
  return { grade: grade ? grade[0]!.toUpperCase() + grade.slice(1) : 'No grade',
    left: left === undefined ? 'Never disappears by itself' : left > 0 ? `${duration(left)} left` : 'Time is up. It disappears once nobody is within 100 m' }
}
