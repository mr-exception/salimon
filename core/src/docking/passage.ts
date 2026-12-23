import { randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { requireLifecycleIds, type LifecycleAuthority, type LifecycleFrame } from '../characters/run-persistence'
import { gameplayCommand, gameplayRuns, openPresence, ownedRun, type GameplayContext, type Run } from '../characters/presence'
import { nonnegative } from '../ship/ship-custody'
import type { DockLink } from './latch'

export interface DockPassageAuthority extends LifecycleAuthority {
  /** Verify the live opening, permission and completed physical crossing. Transform the observed avatar
   * into the receiving frame and journal its continuous motion in this transaction. */
  cross(context: GameplayContext, link: DockLink, run: Run, session: ClientSession): Promise<LifecycleFrame | null>
}

interface PassageRequest {
  readonly runId: string
  readonly dockId: string
  readonly passageId: string
  readonly runRevision: number
  readonly presenceRevision: number
}

export function openDockPassage(db: Db, authority: DockPassageAuthority, targetKind: 'ship' | 'station' = 'ship') {
  const targetFrame = `${targetKind}-local` as const
  const links = db.collection<DockLink & { passageLock?: string }>('docking_links')
  return {
    traverse(context: GameplayContext, request: PassageRequest) {
      const admitted = structuredClone(context)
      const wanted = structuredClone(request)
      requireLifecycleIds(wanted.runId, wanted.dockId, wanted.passageId)
      if (!nonnegative(wanted.runRevision) || !nonnegative(wanted.presenceRevision)) throw Error('Invalid passage revision')
      return gameplayRuns(db, authority, admitted).execute(gameplayCommand(admitted, { ...wanted, kind: 'dock-passage' }),
        async records => {
          const run = await ownedRun(records, wanted.runId)
          if (run.status !== 'alive' || run.revision !== wanted.runRevision ||
              (run.frame.kind !== 'ship-local' && run.frame.kind !== targetFrame) ||
              run.frame.regionId !== admitted.regionId) throw Error('Docking passenger changed')
          await openPresence(db).requireOnline(run, records.session, admitted.sessionId, wanted.presenceRevision)
          await records.verifyFrame(run.frame)
          // A real write serializes passage publication against deletion of the link during undocking.
          const link = await links.findOneAndUpdate({ _id: wanted.dockId, version: 1, passageId: wanted.passageId,
            regionId: admitted.regionId, sourceKind: 'ship', targetKind }, { $set: { passageLock: randomUUID() } },
          { session: records.session, returnDocument: 'after', projection: { passageLock: 0 } })
          if (!link) throw Error('Docking passage unavailable')
          const { kind, supportId } = run.frame
          const receiving = kind === 'ship-local' && supportId === link.source.bodyId ? { kind: targetFrame, port: link.target } :
            kind === targetFrame && supportId === link.target.bodyId ? { kind: 'ship-local', port: link.source } : undefined
          if (!receiving) throw Error('Passenger is not aboard a connected body')
          const destination = await authority.cross(admitted, link, run, records.session)
          if (!destination || destination.kind !== receiving.kind || destination.supportId !== receiving.port.bodyId ||
              destination.regionId !== admitted.regionId) throw Error('No verified physical crossing')
          const next = await records.setFrame(run, destination)
          return { dockId: link._id, frame: next.frame, runRevision: next.revision }
        })
    },
  }
}
