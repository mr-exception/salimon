import { windowedCounter } from '../admission'

export interface OperationLimits {
  readonly operationsPerMinute: number
  readonly operationBurst: number
  readonly forecastsPerMinute: number
}

/** Tokens per key. A full bucket is not kept, so only active keys take memory. */
export function tokenBuckets(perMinute: number, burst: number, now: () => number) {
  const buckets = new Map<string, { tokens: number; at: number }>()
  const filled = ({ tokens, at }: { tokens: number; at: number }, time: number) => Math.min(burst, tokens + (time - at) * perMinute / 60_000)
  let sweptAt = now()
  return {
    take(key: string) {
      const time = now()
      if (time - sweptAt > 60_000) {
        sweptAt = time
        for (const [other, bucket] of buckets) if (filled(bucket, time) >= burst) buckets.delete(other)
      }
      const bucket = buckets.get(key), tokens = bucket ? filled(bucket, time) : burst
      buckets.set(key, { tokens: tokens < 1 ? tokens : tokens - 1, at: time })
      return tokens >= 1
    },
    size: () => buckets.size,
  }
}

const rememberedMs = 5 * 60_000
const rememberedPerAccount = 64

/** What one account may ask of durable work, whichever connections it uses. Asking for the outcome of an earlier operation
 * has its own budget, so that a player who reached the limit can still learn what happened. */
export function operationBudget({ operationsPerMinute, operationBurst, forecastsPerMinute }: OperationLimits,
  now: () => number = () => performance.now()) {
  const fresh = tokenBuckets(operationsPerMinute, operationBurst, now)
  const retries = tokenBuckets(operationsPerMinute, operationBurst, now)
  const forecasts = windowedCounter(forecastsPerMinute, 60_000, 4096, now)
  const admitted = new Map<string, Map<string, number>>()
  let sweptAt = now()

  const known = (accountId: string, operationId: string) => {
    const at = admitted.get(accountId)?.get(operationId)
    return at !== undefined && now() - at < rememberedMs
  }
  return {
    known,
    /** Whether an operation may go to the owner now. */
    operation(accountId: string, operationId: string, replay: boolean) {
      if (replay || known(accountId, operationId)) return retries.take(accountId)
      if (!fresh.take(accountId)) return false
      const time = now()
      if (time - sweptAt > rememberedMs) {
        sweptAt = time
        for (const [account, operations] of admitted) if ([...operations.values()].every(at => time - at >= rememberedMs)) admitted.delete(account)
      }
      const mine = admitted.get(accountId) ?? new Map<string, number>()
      admitted.set(accountId, mine.set(operationId, time))
      if (mine.size > rememberedPerAccount) mine.delete(mine.keys().next().value!)
      return true
    },
    forecast: (accountId: string) => forecasts.take(accountId) === 0,
  }
}
