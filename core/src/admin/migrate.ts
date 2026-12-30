import { openAccountRepository } from '../accounts/repository'
import { loadConfig, type CoreConfig } from '../config'
import { logCommandFailure } from '../log'
import { adminRepository } from './repository'

/** An aborted signal closes the connection, which ends the running command. */
export async function migrateAdmin(config: Pick<CoreConfig, 'mongodbUri' | 'mongodbDatabase'>, signal?: AbortSignal) {
  const accounts = await openAccountRepository(config)
  const close = () => { void accounts.close().catch(() => undefined) }
  signal?.addEventListener('abort', close, { once: true })
  try {
    await adminRepository(accounts).applyIndexes(signal)
  } finally {
    signal?.removeEventListener('abort', close)
    await accounts.close()
  }
}

if (require.main === module) void (async () => migrateAdmin(loadConfig(process.env)))().catch(error => {
  logCommandFailure('core.admin_index_migration_failed', error, { component: 'core', command: 'admin_migration' })
  process.exitCode = 1
})
