import { setTimeout as delay } from 'node:timers/promises'
import { migrateAccounts } from './accounts/migrate'
import { migrateAdmin } from './admin/migrate'
import { migrateCharacters } from './characters/migrate'
import type { CoreConfig } from './config'
import { errorCategory } from './diagnostics'
import { IndexError } from './indexes'
import { log } from './log'
import { migrateUniverse } from './universe/baseline'

type Database = Pick<CoreConfig, 'mongodbUri' | 'mongodbDatabase'>
type Stage = readonly [name: string, migrate: (config: Database, signal: AbortSignal) => Promise<void>]

const allStages: readonly Stage[] = [['accounts', migrateAccounts], ['characters', migrateCharacters], ['admin', migrateAdmin], ['universe', migrateUniverse]]
/** About half a minute in all, longer than a replica set needs to elect a new primary. */
const retryPausesMs = [1000, 2000, 4000, 8000, 15_000]
/** What can pass by itself. Anything else needs the operator, so another attempt would only repeat it. */
const transient = new Set(['dns_lookup_failed', 'connection_refused', 'connection_reset', 'network_unreachable', 'network_error', 'timeout',
  'server_selection_failed', 'no_writable_primary'])

/** Adds the missing indexes of accounts, then those of characters, of staff and of the universe catalog. Tells whether Core may start. */
export async function provisionIndexes(config: Database, signal: AbortSignal, { stages = allStages, pausesMs = retryPausesMs } = {}) {
  for (const [stage, migrate] of stages) {
    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) return false
      const fields = { component: 'hosting', stage, attempt }
      const startedAt = performance.now()
      log('info', 'core.index_migration_started', fields)
      try {
        await migrate(config, signal)
        log('info', 'core.index_migration_completed', { ...fields, durationMs: Math.round(performance.now() - startedAt) })
        break
      } catch (error) {
        // Closing the connection on purpose is no failure.
        if (signal.aborted) return false
        const details = { ...fields, ...(error instanceof IndexError && { collection: error.collection, index: error.index }) }
        const retryInMs = transient.has(errorCategory(error)) ? pausesMs[attempt - 1] : undefined
        if (retryInMs === undefined) {
          log('error', 'core.index_migration_failed', details, error)
          return false
        }
        log('warn', 'core.index_migration_retry', { ...details, retryInMs }, error)
        await delay(retryInMs, undefined, { signal }).catch(() => undefined)
      }
    }
  }
  return !signal.aborted
}
