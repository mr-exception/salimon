import { loadConfig, type CoreConfig } from '../config'
import { logCommandFailure } from '../log'
import { openAccountRepository } from './repository'

/** An aborted signal closes the connection, which ends the running command. */
export async function migrateAccounts(config: Pick<CoreConfig, 'mongodbUri' | 'mongodbDatabase'>, signal?: AbortSignal) {
  const repository = await openAccountRepository(config)
  const close = () => { void repository.close().catch(() => undefined) }
  signal?.addEventListener('abort', close, { once: true })
  try {
    await repository.applyIndexes(signal)
  } finally {
    signal?.removeEventListener('abort', close)
    await repository.close()
  }
}

if (require.main === module) void (async () => migrateAccounts(loadConfig(process.env)))().catch(error => {
  logCommandFailure('core.account_index_migration_failed', error, { component: 'core', command: 'account_migration' })
  process.exitCode = 1
})
