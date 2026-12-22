import { worldEpochAfterTicks } from '../world/epoch'
import type { Epoch } from './scheduler'

const nanosPerSecond = 1_000_000_000n
const nanosPerDay = 86_400n * nanosPerSecond
const ttAfterTaiNs = 32_184_000_000n
const ticksPerSecond = 60n

export interface UtcClockSample {
  readonly unixNs: bigint
  readonly monotonicNs: bigint
  readonly taiMinusUtcSeconds: number
  readonly uncertaintyNs: bigint
  /** Source attests synchronization and an unambiguous UTC/TAI offset. */
  readonly synchronized: boolean
}

export interface RestartClockPolicy {
  readonly maxSampleAgeNs: bigint
  readonly maxUncertaintyNs: bigint
  readonly maxClockDisagreementNs: bigint
}

/** Use the durable universe's TT origin with deployment-supplied clock evidence.
 * Anchor to the lower bound so uncertainty cannot grant a future tick.
 */
export function qualifyRestartClock(epoch: Epoch, readUtc: () => UtcClockSample,
  suppliedPolicy: RestartClockPolicy, now: () => bigint) {
  const origin = worldEpochAfterTicks(epoch, '0')
  const originNs = BigInt(origin.day) * nanosPerDay + BigInt(origin.nanos)
  const policy = { ...suppliedPolicy }
  if ([policy.maxSampleAgeNs, policy.maxUncertaintyNs, policy.maxClockDisagreementNs]
    .some(limit => typeof limit !== 'bigint' || limit < 0n)) throw Error('Invalid restart clock policy')

  function read() {
    const sample = readUtc()
    const current = now()
    if (sample?.synchronized !== true || typeof sample.unixNs !== 'bigint' ||
        typeof sample.monotonicNs !== 'bigint' || sample.monotonicNs < 0n || sample.monotonicNs > current ||
        current - sample.monotonicNs > policy.maxSampleAgeNs || typeof sample.uncertaintyNs !== 'bigint' ||
        sample.uncertaintyNs < 0n || sample.uncertaintyNs > policy.maxUncertaintyNs ||
        !Number.isSafeInteger(sample.taiMinusUtcSeconds)) throw Error('Unverified restart clock sample')
    return { monotonicNs: sample.monotonicNs, uncertaintyNs: sample.uncertaintyNs,
      ttNs: sample.unixNs + BigInt(sample.taiMinusUtcSeconds) * nanosPerSecond + ttAfterTaiNs }
  }

  const first = read()
  const ticks = (first.ttNs - first.uncertaintyNs - originNs) * ticksPerSecond
  if (ticks < 0n) throw Error('Restart clock predates the universe')
  const liveTick = (ticks / nanosPerSecond).toString()
  worldEpochAfterTicks(origin, liveTick)
  let latestSampleNs = first.monotonicNs
  return {
    anchor: { epoch: origin, monotonicNs: first.monotonicNs, liveTick, fractionalTick: ticks % nanosPerSecond },
    assertHealthy() {
      const sample = read()
      const disagreement = sample.ttNs - first.ttNs - (sample.monotonicNs - first.monotonicNs)
      const budget = policy.maxClockDisagreementNs + first.uncertaintyNs + sample.uncertaintyNs
      if (sample.monotonicNs < latestSampleNs || disagreement > budget || disagreement < -budget) {
        throw Error('Restart clock disagrees with monotonic time')
      }
      latestSampleNs = sample.monotonicNs
    },
  }
}
