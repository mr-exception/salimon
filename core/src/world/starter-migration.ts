import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { servicePodPower } from '../characters/pod-power'
import type { PodModule } from '../characters/run-persistence'
import type { LiveMachines, MachineShip } from '../ship/machine-custody'
import { freshScoutModules } from '../ship/scout-modules'
import { shipTransaction } from '../ship/ship-custody'
import { refitStarterCore } from '../ship/starter-refit'
import { physicalCheckpointStore } from '../simulation/checkpoints'
import { criticalOperations } from '../simulation/critical-operations'
import { refitChunks, refitRecovery } from '../online/region-state'
import { approvedWorlds, openStarterCatalog, starterWorldPublication, supersededStarterPublications,
  type WorldPublicationReference } from './catalog'
import type { worldEpochAfterTicks } from './epoch'
import { registryReference } from './registry'

type Epoch = ReturnType<typeof worldEpochAfterTicks>
interface OwnerRecord {
  readonly _id: 'universe'
  readonly timeline: string
  readonly fence: number
}

/** Move a stopped universe from a superseded starter publication to the current one. Sites, ships, runs
 * and reservations keep their identities because every publication contains the earlier ones unchanged.
 * Scouts from before the approved balance get the current starter Core, and Scouts from before module wear
 * get unworn modules, in their committed record, the last verified checkpoint and every later outcome that
 * recovery would replay on it. Every pod gets the current starter life and keeps the wear it has.
 * That checkpoint is republished under the current publication at its own tick.
 */
export async function migrateStarterWorld(db: Db, ioTimeoutMs: number): Promise<'fresh' | 'current' | 'migrated'> {
  const { world } = await openStarterCatalog()
  const { regionId, manifest: { core, pod: rating } } = world.starter
  const refit = (live: LiveMachines): LiveMachines => ({ ...live, machines: { ...refitStarterCore(live.machines, core),
    modules: live.machines.modules ?? freshScoutModules() } })
  const owners = db.collection<OwnerRecord>('simulation_metadata')

  async function migrate(session: ClientSession) {
    const owner = await owners.findOne({ _id: 'universe' }, { session })
    if (!owner) return 'fresh'
    const [publication, epoch] = JSON.parse(owner.timeline) as [WorldPublicationReference, Epoch]
    // A database with more planets already has the current one.
    if ([{ ...starterWorldPublication }, registryReference(approvedWorlds)].some(current => isDeepStrictEqual(publication, current))) return 'current'
    const superseded = supersededStarterPublications.find(reference => isDeepStrictEqual(publication, { ...reference }))
    if (!superseded) throw Error('Database belongs to an unsupported world publication')
    // Take the fence so that no owner of the old publication can write again.
    const fence = owner.fence + 1
    const claimed = await owners.updateOne({ _id: 'universe', timeline: owner.timeline, fence: owner.fence,
      $expr: { $lte: ['$expiresAt', '$$NOW'] } }, { $set: { fence, owner: null, expiresAt: new Date(0),
      timeline: JSON.stringify([starterWorldPublication, epoch]) } }, { session })
    if (claimed.matchedCount !== 1) throw Error('Stop the running gameplay owner before migrating its world')

    const store = (reference: WorldPublicationReference) => physicalCheckpointStore(db, reference, epoch,
      (_fence, action) => action(session), ioTimeoutMs)
    const previous = store(superseded)
    if (await previous.hasHead(regionId, session)) {
      const { value: checkpoint } = await previous.retained(regionId, fence).next()
      if (!checkpoint) throw Error('No verified physical checkpoint can be migrated')
      const { tick, epoch: at, watermark } = checkpoint.manifest
      const next = store(starterWorldPublication)
      await next.publish(await next.stage({ regionId, fence, tick, epoch: at }, watermark, refitChunks(checkpoint.state, refit)))
      await criticalOperations(db).rewrite(regionId, watermark, recovery => refitRecovery(recovery, refit), session)
    }
    const ships = db.collection<MachineShip>('ship_custody')
    for (const { _id, state: { funding, modules = freshScoutModules() } } of await ships.find({ regionId },
      { session, projection: { 'state.funding': 1, 'state.modules': 1 } }).toArray()) {
      await ships.updateOne({ _id }, { $set: { 'state.funding': refitStarterCore(funding, core), 'state.modules': modules } }, { session })
    }
    const pods = db.collection<PodModule>('stasis_pods')
    for (const { _id, power } of await pods.find({ 'frame.regionId': regionId }, { session, projection: { power: 1 } }).toArray()) {
      if (!power) continue
      const longer = rating.maximumDurability - power.rating.maximumDurability
      await pods.updateOne({ _id }, { $set: { power: servicePodPower(power, rating, longer) } }, { session })
    }
    const { revision, worldDigest, motionDigest } = superseded
    for (const name of ['world_outcrop_depletion', 'field_journals', 'field_markers']) {
      await db.collection(name).updateMany({ 'publication.revision': revision,
        'publication.worldDigest': worldDigest, 'publication.motionDigest': motionDigest },
      { $set: { publication: { ...starterWorldPublication } } }, { session })
    }
    return 'migrated'
  }

  return db.client.withSession(session => session.withTransaction(() => migrate(session), shipTransaction))
}
