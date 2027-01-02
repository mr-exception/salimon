import type { Alias, CatalogRecord } from '../records'
import type { CatalogSource, EphemerisReference } from '../store'

/** The sources by name. Who only shows them takes them from here, because the adapters come with the code that reaches the network. */
export const importSources = {
  gaia: { id: 'gaia-dr3-stars-v1', provider: 'esa-gaia' },
  exoplanets: { id: 'nasa-exoplanets-ps-v1', provider: 'nasa-exoplanet-archive' },
  horizons: { id: 'jpl-horizons-vectors-v1', provider: 'jpl-ssd' }
} as const

/** A row that gave no record. `unplaced` is a good observation of something whose place is not known. `quarantined` contradicts itself.
 * `proposal` says that the source now differs from what is published, which stays as it is. */
export interface Issue { readonly id: string; readonly outcome: 'unplaced' | 'quarantined' | 'proposal'; readonly reason: string }
export interface Assembled {
  readonly records: readonly CatalogRecord[]
  readonly issues: readonly Issue[]
  /** Papers that single values come from. */
  readonly references?: readonly { readonly id: string; readonly attribution: string }[]
  readonly ephemerides?: readonly EphemerisReference[]
  /** The texts of the ephemerides, which are kept under their SHA-256. */
  readonly documents?: readonly string[]
}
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
  /** All records of a complete import. The same pages and the same base always give the same records.
   * `published` finds bodies of the release that the import builds on, by the key of an alias. */
  assemble(pages: readonly Page[], parameters: Parameters, published: (aliases: readonly Alias[]) => Promise<ReadonlyMap<string, CatalogRecord>>): Promise<Assembled>
}
