import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { nonnegative, shipKey } from '../ship/ship-custody'
import type { WorldPublicationReference } from './catalog'

/** What players have taken from one published outcrop. The record stays when nothing remains. */
interface Depletion {
  readonly _id: string
  readonly siteId: string
  readonly outcropId: string
  readonly publication: WorldPublicationReference
  readonly removedGrams: number
}

interface Outcrop {
  readonly id: string
  readonly initialGrams: number
}

export const arrivalSiteId = (bodyId: string) => `site:${bodyId}:arrival`

export function outcropDepletion(db: Db, publication: WorldPublicationReference, siteId: string) {
  const records = db.collection<Depletion>('world_outcrop_depletion')

  async function read({ id, initialGrams }: Outcrop, session: ClientSession) {
    const row = await records.findOne({ _id: shipKey(siteId, id) }, { session })
    if (!row) return null
    const { removedGrams } = row
    if (row.siteId !== siteId || row.outcropId !== id || !isDeepStrictEqual(row.publication, { ...publication }) ||
        !nonnegative(removedGrams) || removedGrams > initialGrams) throw Error('Invalid arrival depletion')
    return removedGrams
  }

  return {
    async removedGrams(outcrop: Outcrop, session: ClientSession) { return await read(outcrop, session) ?? 0 },

    /** Take mass from an outcrop whose balance the caller has observed. The credit belongs to the same transaction. */
    async remove(outcrop: Outcrop, observedGrams: number, grams: number, session: ClientSession) {
      if (!session.inTransaction()) throw Error('Outcrop depletion requires a transaction')
      const removed = await read(outcrop, session)
      if ((removed ?? 0) !== observedGrams) throw Error('Stale outcrop balance')
      const removedGrams = observedGrams + grams
      if (!nonnegative(grams) || grams === 0 || !nonnegative(removedGrams) || removedGrams > outcrop.initialGrams) {
        throw Error('Outcrop cannot supply this mass')
      }
      const _id = shipKey(siteId, outcrop.id)
      if (removed === null) {
        await records.insertOne({ _id, siteId, outcropId: outcrop.id, publication: { ...publication }, removedGrams }, { session })
      } else if ((await records.updateOne({ _id, removedGrams: observedGrams }, { $set: { removedGrams } }, { session })).modifiedCount !== 1) {
        throw Error('Stale outcrop balance')
      }
    },
  }
}
