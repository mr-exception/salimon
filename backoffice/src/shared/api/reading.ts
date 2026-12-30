import { z } from 'zod'

/** Where a value comes from, by the freshness rules of the Backoffice contract. */
export const sources = ['live', 'durable', 'checkpoint', 'catalog'] as const
export type Source = (typeof sources)[number]

export const timeSchema = z.iso.datetime()

/** A value that Core may not have. Nothing turns a missing one into zero or an empty text. */
export type Reading<Value> =
  | { readonly state: 'known'; readonly value: Value; readonly source: Source; readonly observedAt: string }
  /** Core has no evidence of it. */
  | { readonly state: 'unknown' }
  /** Its source does not answer now. */
  | { readonly state: 'unavailable' }

export const readingSchema = <Schema extends z.ZodType>(value: Schema) => z.discriminatedUnion('state', [
  z.object({ state: z.literal('known'), value, source: z.enum(sources), observedAt: timeSchema }),
  z.object({ state: z.literal('unknown') }), z.object({ state: z.literal('unavailable') }),
])

/** One page of any list of Core. */
export const pageSchema = <Schema extends z.ZodType>(item: Schema) =>
  z.object({ items: z.array(item).max(100), nextCursor: z.string().min(1).max(2048).nullable() })
