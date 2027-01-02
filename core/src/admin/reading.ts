import type { Clock } from '../accounts/lifecycle'

/** A value that Core may not have, by the freshness rules of the Backoffice contract. */
export type Reading<Value> =
  | { readonly state: 'known'; readonly value: Value; readonly source: 'live' | 'durable' | 'checkpoint' | 'catalog'; readonly observedAt: string }
  | { readonly state: 'unknown' } | { readonly state: 'unavailable' }

export const unknown = { state: 'unknown' } as const
export const unavailable = { state: 'unavailable' } as const
export const known = <Value>(value: Value, source: 'live' | 'durable' | 'catalog', at: Date): Reading<Value> => ({ state: 'known', value, source, observedAt: at.toISOString() })
/** A field that a stored record may lack, read just now. */
export const stored = <Value>(value: Value | undefined): Reading<Value> => value === undefined ? unknown : known(value, 'durable', new Date())

/** Everybody who looks shares one answer for this long. Its time says how old it is. */
const sharedMs = 10_000
/** Reads of the database that fail one by one and that many looks do not repeat. */
export function sharedReadings(clock: Clock) {
  const shared = new Map<string, { readonly until: number; readonly answer: Promise<Reading<unknown>> }>()
  return <Value>(name: string, action: () => Promise<Value>): Promise<Reading<Value>> => {
    const now = +clock.now(), before = shared.get(name)
    if (before && before.until > now) return before.answer as Promise<Reading<Value>>
    const answer = action().then(value => known(value, 'durable', new Date(now)), () => unavailable)
    shared.set(name, { until: now + sharedMs, answer })
    return answer
  }
}
