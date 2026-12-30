/** A value that Core may not have, by the freshness rules of the Backoffice contract. */
export type Reading<Value> =
  | { readonly state: 'known'; readonly value: Value; readonly source: 'live' | 'durable' | 'checkpoint' | 'catalog'; readonly observedAt: string }
  | { readonly state: 'unknown' } | { readonly state: 'unavailable' }

export const unknown = { state: 'unknown' } as const
export const unavailable = { state: 'unavailable' } as const
export const known = <Value>(value: Value, source: 'live' | 'durable' | 'catalog', at: Date): Reading<Value> => ({ state: 'known', value, source, observedAt: at.toISOString() })
/** A field that a stored record may lack, read just now. */
export const stored = <Value>(value: Value | undefined): Reading<Value> => value === undefined ? unknown : known(value, 'durable', new Date())
