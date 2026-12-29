import type { LifetimeView } from '../../../core/src/gameplay-network/protocol.ts'
import { duration } from './time.ts'

/** Core's fixed clock. */
const ticksPerSecond = 60

/** What Core said about how long something stays. The time comes from Core's own ticks, never from this computer. */
export function lifetimeText({ grade, expiresAtTick }: LifetimeView, tick: number) {
  const seconds = expiresAtTick === null ? Infinity : (Number(expiresAtTick) - tick) / ticksPerSecond, expired = seconds <= 0
  return { grade: grade ? grade[0]!.toUpperCase() + grade.slice(1) : 'No grade', expired,
    left: expired ? 'Time is up' : seconds === Infinity ? 'Never disappears by itself' : `${duration(seconds)} left`,
    /** What people nearby change about it. */
    nearby: expired ? 'It disappears once nobody is within 100 m' : seconds === Infinity ? undefined : 'It stays for as long as anyone is within 100 m' }
}
