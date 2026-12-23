import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { shipTransaction } from '../ship/ship-custody'
import { physicalCheckpointStore } from '../simulation/checkpoints'
import { openStarterCatalog, starterWorldPublication, supersededStarterPublication,
  type WorldPublicationReference } from './catalog'
import type { worldEpochAfterTicks } from './epoch'

type Epoch = ReturnType<typeof worldEpochAfterTicks>
interface OwnerRecord {
  readonly _id: 'universe'
  readonly timeline: string
  readonly fence: number
}

/** Move a stopped universe from the superseded starter publication to the current one. Sites, ships, runs
 * and reservations keep their identities because the current publication contains the old one unchanged.
 * The last verified checkpoint is republished under the current publication at its own tick.
 */
export async function migrateStarterWorld(db: Db, ioTimeoutMs: number): Promise<'fresh' | 'current' | 'migrated'> {
  const { world } = await openStarterCatalog()
  const { regionId } = (world as { starter: { regionId: string } }).starter
  const owners = db.collection<OwnerRecord>('simulation_metadata')

  async function migrate(session: ClientSession) {
    const owner = await owners.findOne({ _id: 'universe' }, { session })
    if (!owner) return 'fresh'
    const [publication, epoch] = JSON.parse(owner.timeline) as [WorldPublicationReference, Epoch]
    if (isDeepStrictEqual(publication, { ...starterWorldPublication })) return 'current'
    if (!isDeepStrictEqual(publication, { ...supersededStarterPublication })) {
      throw Error('Database belongs to an unsupported world publication')
    }
    // Take the fence so that no owner of the old publication can write again.
    const fence = owner.fence + 1
    const claimed = await owners.updateOne({ _id: 'universe', timeline: owner.timeline, fence: owner.fence,
      $expr: { $lte: ['$expiresAt', '$$NOW'] } }, { $set: { fence, owner: null, expiresAt: new Date(0),
      timeline: JSON.stringify([starterWorldPublication, epoch]) } }, { session })
    if (claimed.matchedCount !== 1) throw Error('Stop the running gameplay owner before migrating its world')

    const store = (reference: WorldPublicationReference) => physicalCheckpointStore(db, reference, epoch,
      (_fence, action) => action(session), ioTimeoutMs)
    const previous = store(supersededStarterPublication)
    if (await previous.hasHead(regionId, session)) {
      const { value: checkpoint } = await previous.retained(regionId, fence).next()
      if (!checkpoint) throw Error('No verified physical checkpoint can be migrated')
      const { tick, epoch: at, watermark } = checkpoint.manifest
      const next = store(starterWorldPublication)
      await next.publish(await next.stage({ regionId, fence, tick, epoch: at }, watermark, checkpoint.state))
    }
    const { revision, worldDigest, motionDigest } = supersededStarterPublication
    await db.collection('world_outcrop_depletion').updateMany({ 'publication.revision': revision,
      'publication.worldDigest': worldDigest, 'publication.motionDigest': motionDigest },
    { $set: { publication: { ...starterWorldPublication } } }, { session })
    return 'migrated'
  }

  return db.client.withSession(session => session.withTransaction(() => migrate(session), shipTransaction))
}
