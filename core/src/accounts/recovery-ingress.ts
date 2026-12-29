import { createHmac } from 'node:crypto'
import type { ClientSession } from 'mongoose'
import { network } from '../admission'
import { utcClock, type Clock } from './lifecycle'
import type { openAccountRepository } from './repository'
import { log, occasionalLog } from '../log'
import { protectedPayload } from '../mail/protected-payload'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
type Kind = 'reset' | 'reactivation'
const capacity = 32
const perSource = 2
const admissionAttempts = 8
const processingAttempts = 5
const logFull = occasionalLog()
const requestLifetime = { reset: 30 * 60_000, reactivation: 60 * 60_000 }
const duplicate = (error: unknown) => (error as { code?: number })?.code === 11000

/** Raised to undo the transaction of a request that does not enter. */
class NotAdmitted extends Error {}

/**
 * The durable queue between a public recovery request and the worker. Unique indexes bound it, however many requests and
 * processes arrive together: 32 waiting requests of a kind, 2 of one client, and 1 for the same identifier.
 */
export function recoveryIngress<T>(repository: Repository, key: Buffer, digestKey: Buffer, kind: Kind, clock: Clock = utcClock) {
  const requests = repository.models.recoveryRequests
  const payloads = protectedPayload(key)
  const binding = (id: string) => 'recovery-request:' + kind + ':' + id
  const digest = (scope: string, value: string) => createHmac('sha256', digestKey)
    .update(JSON.stringify(['recovery-request', kind, scope, value])).digest('hex')
  const free = (taken: ReadonlySet<unknown>, size: number, name: (index: number) => unknown) =>
    Array.from({ length: size }, (_, index) => index).filter(index => !taken.has(name(index)))

  return {
    /** Returns whether the request entered the queue. The caller must answer the same way in every case.
     * `allowed` spends the budget of the identifier in the same transaction, so a request that stays out costs nothing. */
    async submit(value: T, ip: string, allowed: (session: ClientSession) => Promise<boolean>) {
      const identity = digest('identifier', JSON.stringify(value)), source = digest('source', network(ip))
      const sourcePlace = (index: number) => source + ':' + index
      for (let attempt = 0; attempt < admissionAttempts; attempt++) {
        try {
          return await repository.transaction(async session => {
            const now = clock.now()
            await requests.deleteMany({ kind, expiresAt: { $lte: now } }, { session })
            const waiting = await requests.find({ kind }).select('slot identity sourcePlace').session(session).lean()
            if (waiting.some(request => request.identity === identity)) return false
            const [place] = free(new Set(waiting.map(request => request.sourcePlace)), perSource, sourcePlace)
            if (place === undefined) return false
            const slots = free(new Set(waiting.map(request => request.slot)), capacity, slot => slot)
            if (!slots.length) {
              logFull(kind, 'warn', 'core.recovery_queue_full', { kind, capacity })
              return false
            }
            // Requests that arrive together seldom meet at the same slot.
            const slot = slots[Math.floor(Math.random() * slots.length)]!, id = kind + ':' + slot
            await requests.create([{ _id: id, kind, slot, createdAt: now, expiresAt: new Date(+now + requestLifetime[kind]),
              payload: payloads.seal(binding(id), value), identity, sourcePlace: sourcePlace(place) }], { session })
            if (!await allowed(session)) throw new NotAdmitted()
            return true
          })
        } catch (error) {
          if (error instanceof NotAdmitted) return false
          // Someone else took the place after this transaction looked. Look again.
          if (!duplicate(error)) throw error
        }
      }
      logFull(kind, 'warn', 'core.recovery_queue_full', { kind, capacity, attempts: admissionAttempts })
      return false
    },

    async processNext(process: (value: T, createdAt: Date, session: ClientSession) => Promise<void>) {
      let claimed: { _id: string; createdAt: Date; attempts?: number | null } | undefined
      try {
        return await repository.transaction(async session => {
          const now = clock.now()
          claimed = undefined
          const job = await requests.findOneAndDelete({ kind, expiresAt: { $gt: now },
            $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }, {
            sort: { createdAt: 1, _id: 1 }, session,
          }).lean()
          if (!job) return false
          claimed = job
          // Claim and effects share the same transaction. A lost process or a
          // failed write leaves the original request available to another worker.
          const value = payloads.open<T>(binding(job._id), job.payload)
          await process(value, job.createdAt, session)
          return true
        })
      } catch (error) {
        // A request that keeps failing makes room for the others, and ends after a few attempts.
        if (claimed) {
          const { _id, createdAt } = claimed, attempts = (claimed.attempts ?? 0) + 1, same = { _id, createdAt }
          if (attempts >= processingAttempts) {
            await requests.deleteOne(same)
            log('error', 'core.recovery_request_dropped', { kind, attempts })
          } else await requests.updateOne(same, { $set: { attempts, nextAttemptAt: new Date(+clock.now() + 5000 * 3 ** (attempts - 1)) } })
        }
        throw error
      }
    },
  }
}
