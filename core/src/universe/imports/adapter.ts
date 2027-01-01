import type { CatalogRecord } from '../records'
import type { CatalogSource } from '../store'

/** A row that gave no record. `unplaced` is a good observation of something whose place is not known. `quarantined` contradicts itself. */
export interface Issue { readonly id: string; readonly outcome: 'unplaced' | 'quarantined'; readonly reason: string }
export interface Page { readonly cursor: string; readonly text: string }

/** How to ask one source for one kind of thing. An adapter only builds requests and reads answers. It never goes to the network itself. */
export interface Adapter<Parameters extends object = object> {
  /** A change of its queries or of how it reads answers needs another name. */
  readonly id: string
  readonly provider: string
  readonly hosts: readonly string[]
  readonly minimumIntervalMs: number
  readonly source: Pick<CatalogSource, 'id' | 'release' | 'attribution' | 'use'>
  readonly models: readonly string[]
  check(parameters: object): Parameters
  /** The cursor of the first request. */
  readonly first: string
  request(parameters: Parameters, cursor: string): { readonly url: string; readonly body?: string }
  /** Check one answer completely. `expected` is how many rows the whole import has to have. */
  read(text: string, cursor: string, parameters: Parameters): { readonly rows: number; readonly next: string | null; readonly expected?: number }
  /** All records of a complete import. The same pages always give the same records. */
  assemble(pages: readonly Page[], parameters: Parameters): { readonly records: readonly CatalogRecord[]; readonly issues: readonly Issue[] }
}
