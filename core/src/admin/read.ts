import { createHash } from 'node:crypto'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import type { Connection } from 'mongoose'
import { adminFailure } from './access'

export type AdminDatabase = NonNullable<Connection['db']>
type Doc = Record<string, unknown> & { _id: string }
type Filter = Record<string, unknown>

/** No read of the administration may keep the database busy for longer. */
export const readLimit = { maxTimeMS: 2000 }

/** A sort that Core offers, by the name that requests use. An index supports it together with each filter. */
export interface Sort {
  readonly field: string
  readonly direction: 1 | -1
  /** No two records share a value, so the ID is not needed to tell them apart. */
  readonly unique?: true
}
export interface ListSpec<Name extends string> {
  readonly filters: readonly Name[]
  /** The first one is the default. */
  readonly sorts: Readonly<Record<string, Sort>>
}
export interface ListQuery<Name extends string> {
  readonly limit: number
  readonly sortName: string
  readonly sort: Sort
  readonly filters: Partial<Record<Name, string>>
  readonly after?: readonly [value: string | number | Date, id: string]
  /** Binds a cursor to its question. */
  readonly question: string
}

const refuse = () => new BadRequestException(adminFailure)

/** Reads the parameters of a list. Anything that the list does not name is refused, not ignored. */
export function listQuery<Name extends string>(query: unknown, scope: string, { filters, sorts }: ListSpec<Name>): ListQuery<Name> {
  const given = query as Record<string, unknown>
  const known = ['limit', 'cursor', 'sort', ...filters]
  for (const [name, value] of Object.entries(given)) if (!known.includes(name) || typeof value !== 'string' || !value || value.length > 1024) throw refuse()
  const { limit = '25', cursor, sort: sortName = Object.keys(sorts)[0]! } = given as Record<string, string>
  if (!/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100 || !Object.hasOwn(sorts, sortName)) throw refuse()
  const values = Object.fromEntries(filters.filter(name => given[name] !== undefined).map(name => [name, given[name]])) as Partial<Record<Name, string>>
  const question = createHash('sha256').update(JSON.stringify([scope, sortName, filters.map(name => values[name] ?? null)])).digest('base64url').slice(0, 16)
  return { limit: Number(limit), sortName, sort: sorts[sortName]!, filters: values, question, ...(cursor && { after: readCursor(cursor, question) }) }
}

/** Only plain values get out of a cursor, so an edited one can at most name another place in the same list. */
function readCursor(cursor: string, question: string) {
  let parts: unknown
  try { parts = JSON.parse(Buffer.from(cursor, 'base64url').toString()) } catch { throw refuse() }
  if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== question || typeof parts[3] !== 'string') throw refuse()
  const [, kind, value, id] = parts as [string, unknown, unknown, string]
  if (kind === 'd' && typeof value === 'number' && Math.abs(value) <= 8.64e15) return [new Date(value), id] as const
  if (kind === 'v' && (typeof value === 'string' || typeof value === 'number')) return [value, id] as const
  throw refuse()
}

/** One page of a collection. It reads one record more than it returns, to know whether there is another page. */
export async function readPage(db: AdminDatabase, collection: string, { limit, sort: { field, direction, unique }, after, question }: ListQuery<string>,
  filter: Filter, fields: readonly string[]) {
  const beyond = direction === 1 ? '$gt' : '$lt'
  const rest = after && (unique ? { [field]: { [beyond]: after[0] } }
    : { $or: [{ [field]: after[0], _id: { [beyond]: after[1] } }, { [field]: { [beyond]: after[0] } }] })
  const found = await db.collection<Doc>(collection).find(rest ? { $and: [filter, rest] } : filter, readLimit)
    .sort(unique ? { [field]: direction } : { [field]: direction, _id: direction }).limit(limit + 1).project<Doc>(projection([...fields, field])).toArray()
  const items = found.slice(0, limit), last = items.at(-1)
  if (found.length <= limit || !last) return { items, nextCursor: null }
  return { items, nextCursor: cursorAt(question, last[field], last._id) }
}
const cursorAt = (question: string, value: unknown, id: string) => Buffer.from(JSON.stringify(value instanceof Date ? [question, 'd', +value, id] : [question, 'v', value, id])).toString('base64url')

/** One page of records that Core has in memory, sorted by their IDs. */
export function pageOf<Item extends { readonly id: string }>(all: readonly Item[], { limit, after, question }: ListQuery<string>) {
  const rest = all.filter(({ id }) => !after || id > after[1]).sort((a, b) => a.id < b.id ? -1 : 1), items = rest.slice(0, limit), last = items.at(-1)
  return { items, nextCursor: rest.length > limit && last ? cursorAt(question, last.id, last.id) : null }
}

/** Core asks the database only for the fields that an answer needs. */
export const projection = (fields: readonly string[]) => Object.fromEntries(fields.filter(field => field !== '_id').map(field => [field, 1]).concat([['_id', 1]])) as Record<string, 1>

export const readOne = (db: AdminDatabase, collection: string, filter: Filter, fields: readonly string[]) =>
  db.collection<Doc>(collection).findOne(filter as never, { ...readLimit, projection: projection(fields) })

/** The records that belong to one page, with one query for all of its rows. */
export async function readRelated(db: AdminDatabase, collection: string, field: string, ids: readonly string[], fields: readonly string[], where: Filter = {}) {
  if (!ids.length) return []
  return db.collection<Doc>(collection).find({ ...where, [field]: { $in: ids } } as never, readLimit).limit(500).project<Doc>(projection([...fields, field])).toArray()
}

/** The ID of a record from an address. Nothing else gets into a query, and no such record can exist. */
export function recordId(value: string) {
  if (!/^[\w:.-]{1,128}$/.test(value)) throw missing()
  return value
}
/** Matches the start of an ID. Such a filter uses the index of the field. */
export function startingWith(value: string) {
  if (!/^[\w:.-]{3,128}$/.test(value)) throw refuse()
  return { $gte: value, $lt: value + '\uffff' }
}
export const missing = () => new NotFoundException(adminFailure)

export const time = (value: unknown) => value instanceof Date ? value.toISOString() : null
