import { loadConfig } from '../config'
import { logCommandFailure } from '../log'
import { openAccountRepository } from './repository'

async function migrate() {
  const repository = await openAccountRepository(loadConfig(process.env))
  try {
    await repository.applyIndexes()
  } finally {
    await repository.close()
  }
}

void migrate().catch(error => {
  logCommandFailure('core.account_index_migration_failed', error)
  process.exitCode = 1
})
