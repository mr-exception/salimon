import { constants, setPriority } from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { MongoClient } from 'mongodb'
import { occasionalLog } from '../log'
import type { PoolSettings } from './pool'
import { starterPreparer } from './preparer'

interface ThreadData { readonly uri: string; readonly database: string; readonly settings: PoolSettings }

async function thread({ uri, database, settings }: ThreadData) {
  // On Linux this is the priority of this one thread. Elsewhere it would slow down the game as well.
  if (process.platform === 'linux') try { setPriority(0, constants.priority.PRIORITY_LOW) } catch { /* It also works without. */ }
  const ended = new AbortController(), log = occasionalLog(60_000), client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 4 })
  parentPort!.once('message', () => ended.abort())
  try {
    await starterPreparer(client.db(database), settings).run(ended.signal, error => log('preparer', 'warn', 'core.starter_preparer_failed', {}, error))
  } finally {
    await client.close()
    parentPort!.close()
  }
}

/** Run the preparer beside the game: its own thread, memory and connections. If it dies, the game goes on and it starts again. */
export function startPreparer(data: ThreadData, { restartMs = 30_000, closeMs = 5_000 } = {}) {
  const log = occasionalLog(60_000)
  let worker: Worker | undefined, closing = false, timer: NodeJS.Timeout | undefined
  function start() {
    worker = new Worker(__filename, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 512 } })
    worker.on('error', error => log('thread', 'warn', 'core.starter_preparer_ended', {}, error))
    worker.once('exit', () => {
      worker = undefined
      if (closing) return
      timer = setTimeout(start, restartMs)
      timer.unref()
    })
    worker.unref()
  }
  start()
  return {
    async close() {
      closing = true
      clearTimeout(timer)
      const last = worker
      if (!last) return
      const exited = new Promise(resolve => last.once('exit', resolve)), late = setTimeout(() => { void last.terminate() }, closeMs)
      last.postMessage('close')
      await exited
      clearTimeout(late)
    },
  }
}

if (!isMainThread && parentPort && (workerData as ThreadData | null)?.settings) void thread(workerData as ThreadData)
