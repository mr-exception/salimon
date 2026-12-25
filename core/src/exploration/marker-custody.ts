import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import type { LifecycleFrame } from '../characters/run-persistence'
import { MARKER_KIT_ID } from '../crafting/scoutFabricator'
import { OperationRejected } from '../simulation/critical-operations'
import type { WorldPublicationReference } from '../world/catalog'
import { MAX_FIELD_MARKS, validMarkerName } from './field-marks'

/** One physical marker in the ground. */
export interface FieldMarker {
  readonly markerId: string
  readonly revision: number
  /** The character that deployed it. Only that one may rename it or ask for the way to it. */
  readonly runId: string
  readonly name: string
  readonly frame: LifecycleFrame
}

interface MarkerRecord extends Omit<FieldMarker, 'markerId'> {
  readonly _id: string
  readonly version: 1
  readonly regionId: string
  /** The kit that became this marker. It stays here, so its mass is neither carried nor aboard a ship. */
  readonly itemId: typeof MARKER_KIT_ID
  readonly publication: WorldPublicationReference
  readonly tick: { readonly fence: number; readonly tick: string }
}

export interface MarkerPlacement {
  readonly runId: string
  /** Identity of the spot. It carries one marker, whoever deployed it. */
  readonly placeId: string
  readonly name: string
  readonly frame: LifecycleFrame
}

const defaultName = 'Field marker'

/** Physical markers of one region. The caller holds the region owner's fence and has checked who acts and where.
 * A marker stays for good, also after its character dies. Nothing takes it back out or gives it to someone else. */
export function openFieldMarkers(db: Db, regionId: string, publication: WorldPublicationReference) {
  const records = db.collection<MarkerRecord>('field_markers')

  function inspect({ _id, revision, runId, name, frame, ...row }: MarkerRecord): FieldMarker {
    if (row.version !== 1 || row.itemId !== MARKER_KIT_ID || !isDeepStrictEqual(row.publication, { ...publication }) ||
        !Number.isSafeInteger(revision) || revision < 0 || !validMarkerName(name) || frame.kind !== 'planet-fixed' || frame.regionId !== regionId) {
      throw Error('Invalid field marker')
    }
    return { markerId: _id, revision, runId, name, frame }
  }

  return {
    async all(session: ClientSession): Promise<Readonly<Record<string, FieldMarker>>> {
      const rows = await records.find({ regionId }, { session }).toArray()
      return Object.fromEntries(rows.map(row => [row._id, inspect(row)]))
    },

    /** Turn one kit into a marker. The same transaction must take that kit out of the character's load. */
    async place({ runId, placeId, name, frame }: MarkerPlacement, tick: MarkerRecord['tick'], session: ClientSession): Promise<FieldMarker> {
      const chosen = name.trim() || defaultName
      if (!validMarkerName(chosen)) throw new OperationRejected('Use a marker name of up to 48 characters')
      const _id = 'marker:' + placeId
      if (await records.findOne({ _id }, { session, projection: { _id: 1 } })) throw new OperationRejected('A marker already stands here')
      if (await records.countDocuments({ regionId, runId }, { session }) >= MAX_FIELD_MARKS) throw new OperationRejected('This character has deployed 256 markers')
      const marker = { revision: 0, runId, name: chosen, frame }
      await records.insertOne({ _id, version: 1, regionId, itemId: MARKER_KIT_ID, publication: { ...publication }, tick, ...marker }, { session })
      return { markerId: _id, ...marker }
    },

    /** Change the name only. */
    async rename(runId: string, markerId: string, name: string, observed: number, session: ClientSession): Promise<FieldMarker> {
      if (!validMarkerName(name)) throw new OperationRejected('Use a marker name of 1 to 48 characters')
      const row = await records.findOne({ _id: markerId, regionId, runId }, { session })
      if (!row) throw new OperationRejected('This character has no such marker')
      const marker = inspect(row)
      if (marker.revision !== observed) throw new OperationRejected('Marker changed meanwhile')
      const next = { name: name.trim(), revision: observed + 1 }
      if ((await records.updateOne({ _id: markerId, runId, revision: observed }, { $set: next }, { session })).modifiedCount !== 1) {
        throw Error('Field marker changed')
      }
      return { ...marker, ...next }
    },
  }
}
