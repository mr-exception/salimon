import type { AccessHolds } from '../accounts/access-changes'
import type { Clock } from '../accounts/lifecycle'
import { log, occasionalLog } from '../log'
import type { AccessKey, AccessSource } from './access-feed'

/** `uncertain` means that nothing may be sent or taken until the database has answered. */
export type Access = 'allowed' | 'denied' | 'uncertain'

/** What Core knows about the access of one connection. It holds no credential. */
export interface LiveGrant extends AccessKey {
  access(): Access
  /** Resolves when the access is known again, or when the grant is released. */
  settled(): Promise<void>
  /** Calls the listener when a new answer of the database took the access away. */
  onDenied(listener: () => void): void
  release(): void
}

interface Entry extends AccessKey {
  readonly tokenUntil: number
  /** Counts everything that makes an earlier reading of the database worthless. */
  generation: number
  known?: { readonly at: number; readonly until: number }
  denied: boolean
  released: boolean
  waiting: (() => void)[]
  listener?: () => void
}

interface Options {
  readonly source: AccessSource
  readonly clock: Clock
  readonly listen: (holds: AccessHolds) => () => void
  /** How often everything is read again, in one batch. */
  readonly revalidateMs: number
  /** How long one reading of the database may take, and how long a new connection waits for its answer. */
  readonly timeoutMs: number
}

/**
 * The access of every connected player, kept in memory. Snapshots and commands ask here and not the database.
 *
 * An answer counts from a reading that began after the last possible change: after every transaction of this process that
 * announced one, after every event of the change streams, and after the streams opened. A reading serves for two
 * intervals at most. Whatever is missing makes the access uncertain, and never allowed.
 */
export function liveAccess({ source, clock, listen, revalidateMs, timeoutMs }: Options) {
  const freshMs = 2 * revalidateMs + timeoutMs
  const entries = new Set<Entry>()
  const holds = new Map<string, number>()
  const due = new Set<Entry>()
  const logFailure = occasionalLog(10_000)
  let watching = false
  let closed = false
  let reading: Promise<void> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  function access(entry: Entry): Access {
    if (closed || entry.released || entry.denied || +clock.now() >= entry.tokenUntil) return 'denied'
    const { known } = entry
    return known && watching && !holds.has(entry.accountId) && performance.now() - known.at < freshMs &&
      feed.heardMsAgo() < freshMs && +clock.now() < known.until ? 'allowed' : 'uncertain'
  }

  function wake(entry: Entry) {
    for (const resolve of entry.waiting.splice(0)) resolve()
  }

  function forget(entry: Entry) {
    entry.generation++
    entry.known = undefined
    due.add(entry)
  }

  function readSoon(entry?: Entry) {
    if (entry) due.add(entry)
    if (closed || !due.size) return
    reading ??= read().finally(() => {
      reading = undefined
      // What became due meanwhile gets a reading of its own. A failed one waits a moment.
      if (!retry) readSoon()
    })
  }

  async function read() {
    // Everything that one event loop turn makes due shares a reading.
    await Promise.resolve()
    const batch = [...due].filter(entry => !entry.released && !entry.denied).map(entry => ({ entry, generation: entry.generation }))
    due.clear()
    if (!batch.length) return
    const at = performance.now()
    try {
      const facts = await source.read(batch.map(({ entry }) => entry), timeoutMs)
      for (const [index, { entry, generation }] of batch.entries()) {
        const fact = facts[index]!
        // Access that is gone stays gone, so that answer counts even if something changed meanwhile.
        if (!fact.allowed) {
          entry.denied = true
          wake(entry)
          entry.listener?.()
        } else if (entry.generation === generation) {
          entry.known = { at, until: fact.until }
          if (access(entry) !== 'uncertain') wake(entry)
        } else due.add(entry)
      }
    } catch (error) {
      for (const { entry } of batch) forget(entry)
      logFailure('read', 'warn', 'core.access_check_failed', { connections: batch.length }, error)
      if (!closed) retry ??= setTimeout(() => { retry = undefined; readSoon() }, Math.min(250, revalidateMs))
    }
  }

  const feed = source.watch({
    changed(id) {
      for (const entry of entries) if (entry.accountId === id || entry.sessionId === id) forget(entry)
      readSoon()
    },
    opened() {
      watching = true
      for (const entry of entries) forget(entry)
      log('info', 'core.access_feed_opened')
      readSoon()
    },
    lost(error) {
      watching = false
      logFailure('feed', 'warn', 'core.access_feed_lost', { connections: entries.size }, error)
    },
  })
  const unlisten = listen({
    hold(accountId) { holds.set(accountId, (holds.get(accountId) ?? 0) + 1) },
    release(accountId) {
      const left = holds.get(accountId)! - 1
      if (left) holds.set(accountId, left)
      else holds.delete(accountId)
      for (const entry of entries) if (entry.accountId === accountId) forget(entry)
      readSoon()
    },
  })
  const timer = setInterval(() => {
    // A connection that hangs reports no error, so open the streams again.
    if (watching && feed.heardMsAgo() >= freshMs) feed.restart()
    // The last answer goes on counting while this reading runs.
    for (const entry of entries) due.add(entry)
    readSoon()
  }, revalidateMs)
  timer.unref()

  function settled(entry: Entry) {
    if (access(entry) !== 'uncertain') return Promise.resolve()
    const known = new Promise<void>(resolve => entry.waiting.push(resolve))
    // A hold and a lost feed read by themselves when they end.
    if (watching && !holds.has(entry.accountId)) readSoon(entry)
    return known
  }

  function release(entry: Entry) {
    entry.released = true
    entries.delete(entry)
    due.delete(entry)
    wake(entry)
  }

  return {
    /** Read the access of a verified token. Returns null when it has none, and fails when that cannot be known in time. */
    async open({ accountId, sessionId, expiresAt }: AccessKey & { readonly expiresAt: number }): Promise<LiveGrant | null> {
      if (closed) throw Error('Access checks are closed')
      // Known to the feed and to local changes before its first reading, so that nothing falls in between.
      const entry: Entry = { accountId, sessionId, tokenUntil: expiresAt, generation: 0, denied: false, released: false, waiting: [] }
      entries.add(entry)
      const timeout = setTimeout(() => release(entry), timeoutMs)
      await settled(entry)
      clearTimeout(timeout)
      if (access(entry) === 'allowed') {
        return { accountId, sessionId, access: () => access(entry), settled: () => settled(entry), release: () => release(entry),
          onDenied(listener) { entry.listener = listener; if (entry.denied) listener() } }
      }
      const { denied } = entry, expired = +clock.now() >= expiresAt
      release(entry)
      if (denied || expired) return null
      throw Error('The access of a session cannot be checked now')
    },
    size: () => entries.size,
    async close() {
      closed = true
      clearInterval(timer)
      clearTimeout(retry)
      unlisten()
      for (const entry of [...entries]) release(entry)
      await feed.close()
      await reading
    },
  }
}
