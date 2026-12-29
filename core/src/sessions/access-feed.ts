import { setTimeout as delay } from 'node:timers/promises'
import type { mongo } from 'mongoose'
import { accountEligibility, type Clock } from '../accounts/lifecycle'

/** What the database says about one session and its account. */
export type AccessFacts = { readonly allowed: false } | { readonly allowed: true; /** Milliseconds since the epoch. */ readonly until: number }
export interface AccessKey { readonly accountId: string; readonly sessionId: string }

export interface FeedEvents {
  /** The access of this account or session may have changed. */
  changed(id: string): void
  /** Every change from now on will be reported. */
  opened(): void
  /** Changes can be missed until `opened` is called again. */
  lost(error: unknown): void
}

export interface AccessSource {
  read(keys: readonly AccessKey[], timeoutMs: number): Promise<AccessFacts[]>
  watch(events: FeedEvents): { heardMsAgo(): number; restart(): void; close(): Promise<void> }
}

const readSize = 256
const ended = ['replace', 'delete', 'drop', 'rename', 'dropDatabase', 'invalidate']

/** Only changes that can matter for access. Revisions change with every gameplay write, so they are left out. */
const securityChanges = (fields: readonly string[]) => [
  { $match: { $or: [{ operationType: { $in: ended } }, ...fields.flatMap(field => [
    { ['updateDescription.updatedFields.' + field]: { $exists: true } }, { 'updateDescription.removedFields': field }])] } },
  { $project: { operationType: 1, documentKey: 1 } },
]

/** The accounts and sessions of the database, with the two change streams that report external changes to them. */
export function databaseAccess(db: mongo.Db, clock: Clock, awaitMs = 1000): AccessSource {
  const watched = [
    { name: 'accounts', pipeline: securityChanges(['status', 'emailVerifiedAt', 'verificationDeadline']) },
    { name: 'sessions', pipeline: securityChanges(['accountId', 'revokedAt', 'expiresAt']) },
  ]
  return {
    async read(keys, timeoutMs) {
      const facts: AccessFacts[] = []
      for (let from = 0; from < keys.length; from += readSize) {
        const some = keys.slice(from, from + readSize)
        const [sessions, accounts] = await Promise.all([
          db.collection<{ _id: string; accountId: string; revokedAt?: Date | null; expiresAt: Date }>('sessions').find(
            { _id: { $in: some.map(({ sessionId }) => sessionId) } },
            { projection: { accountId: 1, revokedAt: 1, expiresAt: 1 }, readPreference: 'primary', timeoutMS: timeoutMs }).toArray(),
          db.collection<Parameters<typeof accountEligibility>[0] & { _id: string }>('accounts').find(
            { _id: { $in: [...new Set(some.map(({ accountId }) => accountId))] } },
            { projection: { status: 1, emailVerifiedAt: 1, verificationDeadline: 1 }, readPreference: 'primary', timeoutMS: timeoutMs }).toArray(),
        ])
        const now = clock.now()
        const sessionOf = new Map(sessions.map(row => [row._id, row])), accountOf = new Map(accounts.map(row => [row._id, row]))
        facts.push(...some.map(({ accountId, sessionId }): AccessFacts => {
          const session = sessionOf.get(sessionId), account = accountOf.get(accountId)
          if (!session || !account || session.accountId !== accountId || session.revokedAt || session.expiresAt <= now ||
              !accountEligibility(account, now).gameplayAccess) return { allowed: false }
          return { allowed: true, until: Math.min(+session.expiresAt, account.emailVerifiedAt ? Infinity : +account.verificationDeadline) }
        }))
      }
      return facts
    },

    watch(events) {
      const stopped = new AbortController()
      const up = new Set<string>()
      const heard = new Map(watched.map(({ name }) => [name, performance.now()]))
      const open = new Map<string, { close(): Promise<void> }>()
      const follow = async (name: string, pipeline: mongo.Document[]) => {
        const watch = (options: mongo.ChangeStreamOptions) => {
          const stream = db.collection(name).watch<mongo.Document, mongo.Document>(pipeline, options)
          open.set(name, stream)
          return stream
        }
        const next = async (stream: ReturnType<typeof watch>) => {
          const event = await stream.tryNext()
          heard.set(name, performance.now())
          if (event && !event.documentKey) throw Error('The change stream of ' + name + ' ended')
          return event
        }
        for (let wait = 100; !stopped.signal.aborted; wait = Math.min(2000, wait * 2)) {
          heard.set(name, performance.now())
          let stream = watch({ maxAwaitTimeMS: 1 })
          try {
            // An answer that does not wait proves the position in the oplog, so players need not wait either. The stream that
            // stays open goes on from that position, and so does the driver after a short interruption.
            let event = await next(stream)
            const resumeAfter = stream.resumeToken
            await stream.close()
            if (stopped.signal.aborted) break
            stream = watch({ maxAwaitTimeMS: awaitMs, resumeAfter })
            up.add(name)
            if (up.size === watched.length) events.opened()
            while (!stopped.signal.aborted) {
              if (event) events.changed(event.documentKey._id)
              event = await next(stream)
              wait = 100
            }
          } catch (error) {
            up.delete(name)
            if (!stopped.signal.aborted) events.lost(error)
          } finally { await stream.close().catch(() => undefined) }
          await delay(wait, undefined, { signal: stopped.signal, ref: false }).catch(() => undefined)
        }
      }
      const following = Promise.all(watched.map(({ name, pipeline }) => follow(name, pipeline)))
      const restart = () => { for (const stream of open.values()) void stream.close().catch(() => undefined) }
      return {
        heardMsAgo: () => performance.now() - Math.min(...heard.values()),
        restart,
        async close() {
          stopped.abort()
          restart()
          await following
        },
      }
    },
  }
}
