import { parseArgs } from 'node:util'
import { MongoClient } from 'mongodb'
import { loadConfig } from '../../config'
import { logCommandFailure } from '../../log'
import type { Adapter } from './adapter'
import { exoplanetAdapter } from './exoplanets'
import { gaiaAdapter } from './gaia'
import { horizonsAdapter } from './horizons'
import { universeImports, type ImportJob } from './jobs'

export const adapters = [gaiaAdapter, exoplanetAdapter, horizonsAdapter] as unknown as readonly Adapter<never>[]

/** What an operator has to record about an import. */
export const importReport = ({ _id, adapter, parameters, base, status, rows, expected, bytes, pages, attempts, lastFailure, nextAttemptAt, result, createdAt, updatedAt }: ImportJob) => {
  const seconds = (updatedAt.getTime() - createdAt.getTime()) / 1000
  return { name: _id, adapter, parameters, base, status, rows, expected, pages: pages.length, artifacts: pages.map(({ artifact }) => artifact), bytes, seconds, rowsPerSecond: seconds > 0 ? Math.round(rows / seconds) : null, attempts, lastFailure, nextAttemptAt, result }
}

async function main() {
  const { values, positionals: [action, name] } = parseArgs({ allowPositionals: true, options: { source: { type: 'string' }, parameters: { type: 'string', default: '{}' } } })
  if (!name || !['run', 'status', 'retry', 'cancel'].includes(action!)) throw Error('Use: run|status|retry|cancel <name> [--source <id> --parameters <json>]')
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env), client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 }), stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort())
  try {
    const imports = universeImports(client.db(mongodbDatabase), adapters)
    if (action === 'run' && values.source) await imports.request(name, values.source, JSON.parse(values.parameters) as object)
    if (action === 'retry') await imports.retry(name)
    if (action === 'cancel') await imports.cancel(name)
    const job = action === 'run' || action === 'retry' ? await imports.finish(name, stop.signal) : await imports.status(name)
    if (!job) throw Error('Unknown import: ' + name)
    process.stdout.write(JSON.stringify(importReport(job)) + '\n')
    if (job.status === 'failed') process.exitCode = 1
  } finally { await client.close() }
}

if (require.main === module) void main().catch(error => {
  logCommandFailure('core.universe_import_failed', error, { component: 'core', command: 'universe_import' })
  process.exitCode = 1
})
