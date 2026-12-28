import type { ClientSession } from 'mongoose'
import { utcClock, type Clock } from './lifecycle'
import type { openAccountRepository } from './repository'
import { occasionalLog } from '../log'
import { protectedPayload } from '../mail/protected-payload'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
type Kind = 'reset' | 'reactivation'
const capacity = 32
const logFull = occasionalLog()
const requestLifetime = { reset: 30 * 60_000, reactivation: 60 * 60_000 }

export function recoveryIngress<T>(repository: Repository, key: Buffer, kind: Kind, clock: Clock = utcClock) {
  const requests = repository.models.recoveryRequests
  const payloads = protectedPayload(key)
  const binding = (id: string) => 'recovery-request:' + kind + ':' + id
  return {
    async submit(value: T) {
      const now = clock.now()
      const occupied = await requests.find({ kind, expiresAt: { $gt: now } }).select('slot').lean()
      const used = new Set(occupied.map(request => request.slot))
      for (let slot = 0; slot < capacity; slot++) {
        if (used.has(slot)) continue
        const id = kind + ':' + slot
        try {
          await requests.updateOne({ _id: id, expiresAt: { $lte: now } }, {
            $set: { kind, slot, createdAt: now, expiresAt: new Date(+now + requestLifetime[kind]),
              payload: payloads.seal(binding(id), value) },
          }, { upsert: true, writeConcern: { w: 'majority' } })
          return true
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error
        }
      }
      logFull(kind, 'warn', 'core.recovery_queue_full', { kind, capacity })
      return false
    },

    async processNext(process: (value: T, createdAt: Date, session: ClientSession) => Promise<void>) {
      return repository.transaction(async session => {
        const job = await requests.findOneAndDelete({ kind, expiresAt: { $gt: clock.now() } }, {
          sort: { createdAt: 1, _id: 1 }, session,
        }).lean()
        if (!job) return false
        // Claim and effects share the same transaction. A lost process or a
        // failed write leaves the original request available to another worker.
        const value = payloads.open<T>(binding(job._id), job.payload)
        await process(value, job.createdAt, session)
        return true
      })
    },
  }
}
