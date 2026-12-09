import { loadConfig } from '../config'
import { openAccountRepository } from './repository'

async function migrate() {
  const repository = await openAccountRepository(loadConfig(process.env))
  try {
    await repository.applyIndexes()
  } finally {
    await repository.close()
  }
}

void migrate().catch(() => {
  process.stderr.write('{"level":"error","event":"core.account_index_migration_failed"}\n')
  process.exitCode = 1
})
