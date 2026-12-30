import { useMemo } from 'react'
import { useLocation, useSearchParams } from 'react-router'

export const pageSizes = [25, 50, 100] as const

export type Filter =
  /** Free text, sent after a short pause. Core decides how it matches. */
  | { readonly kind: 'text'; readonly name: string; readonly label: string; readonly help?: string; readonly maxLength?: number
    /** What Core accepts. Until the text fits, the list stays without this filter. */
    readonly pattern?: RegExp
    /** Core sorts by this column as long as the filter is used, and by nothing else. */
    readonly sortedBy?: string }
  | { readonly kind: 'choice'; readonly name: string; readonly label: string; readonly options: readonly { readonly value: string; readonly label: string }[]
    /** The list is always one of the options. Without a choice it is the first. */
    readonly required?: true }

export interface ListQuestions {
  readonly filters: readonly Filter[]
  /** The sorts that Core offers, as column IDs. The first one is the default. */
  readonly sorts: readonly { readonly column: string; readonly descending: boolean }[]
}

export interface ListState {
  readonly filters: Readonly<Record<string, string>>
  readonly sort: { readonly column: string; readonly descending: boolean } | undefined
  /** A filter has chosen the sort. */
  readonly sortFixed: boolean
  readonly limit: number
  readonly cursor: string | undefined
}

export const fits = (value: string, { maxLength = 100, pattern }: Extract<Filter, { kind: 'text' }>) => value.length <= maxLength && (!pattern || pattern.test(value))

export const sortName = ({ column, descending }: { column: string; descending: boolean }) => (descending ? '-' : '') + column

/** Reads the address. Whatever the list does not offer is ignored, so an old or edited link still opens. */
export function readState(params: URLSearchParams, { filters, sorts }: ListQuestions): ListState {
  const values: Record<string, string> = {}
  for (const filter of filters) {
    const value = params.get(filter.name)?.trim()
    if (value && (filter.kind === 'choice' ? filter.options.some(option => option.value === value) : fits(value, filter))) values[filter.name] = value
    else if (filter.kind === 'choice' && filter.required) values[filter.name] = filter.options[0]!.value
  }
  const column = filters.flatMap(filter => filter.kind === 'text' && filter.sortedBy && values[filter.name] ? filter.sortedBy : [])[0]
  const limit = Number(params.get('limit'))
  return {
    filters: values,
    sortFixed: !!column,
    sort: column ? { column, descending: false } : sorts.find(sort => sortName(sort) === params.get('sort')) ?? sorts[0],
    limit: pageSizes.find(size => size === limit) ?? pageSizes[0],
    cursor: params.get('cursor') || undefined,
  }
}

/** A required choice asks for one kind of record and leaves none of them out. */
export const isFiltered = (filters: readonly Filter[], values: ListState['filters']) => filters.some(filter => values[filter.name] && !(filter.kind === 'choice' && filter.required))

/** What Core is asked. The same values are the key of the cached answer. */
export function requestValues({ filters, sort, limit, cursor }: ListState) {
  return { ...filters, sort: sort && sortName(sort), limit, cursor }
}

/** Core's cursors only lead forward, so the way back is kept in the browser's history entry. */
interface PageTrail { readonly cursors: readonly (string | null)[] }
function trailOf(state: unknown): PageTrail['cursors'] {
  const cursors = (state as PageTrail | null)?.cursors
  return Array.isArray(cursors) ? cursors : []
}

/** The state of a list lives in the address: it can be shared, reloaded and gone back to. */
export function useListState(questions: ListQuestions) {
  const [params, setParams] = useSearchParams()
  const trail = trailOf(useLocation().state)
  const state = useMemo(() => readState(params, questions), [params, questions])

  /** A cursor belongs to one question, so every other question starts at its first page. */
  function ask(name: string, value: string, replace = false) {
    setParams(before => {
      const next = new URLSearchParams(before)
      next.delete('cursor')
      if (value) next.set(name, value)
      else next.delete(name)
      return next
    }, { replace })
  }
  function open(cursor: string | null, cursors: PageTrail['cursors']) {
    setParams(before => {
      const next = new URLSearchParams(before)
      if (cursor) next.set('cursor', cursor)
      else next.delete('cursor')
      return next
    }, { state: { cursors } satisfies PageTrail })
  }
  return {
    state,
    setFilter: (name: string, value: string) => ask(name, value, true),
    setSort: (sort: { column: string; descending: boolean }) => ask('sort', sortName(sort)),
    setLimit: (limit: number) => ask('limit', String(limit)),
    clearFilters: () => setParams(before => {
      const next = new URLSearchParams(before)
      for (const { name } of questions.filters) next.delete(name)
      next.delete('cursor')
      return next
    }),
    next: (cursor: string) => open(cursor, [...trail, state.cursor ?? null]),
    /** Undefined on the first page, and on a shared link into the middle, where only the first page is known. */
    previous: trail.length ? () => open(trail.at(-1)!, trail.slice(0, -1)) : undefined,
    first: state.cursor ? () => open(null, []) : undefined,
  }
}
