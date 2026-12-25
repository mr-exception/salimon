import { definitionDigest } from '../world/definition-digest.ts'
import type { Vec3 } from '../world/vector.ts'

/** Rules that every field notebook shares, online and in the local game. */
export const MAX_FIELD_MARKS = 256
export const MAX_VISITS = 128
export const INSPECTION_RANGE_M = 12
export const MARKER_GUIDANCE_RANGE_M = 384
export const MAX_MARK_NAME = 48
export const MAX_MARK_NOTE = 160

/** A published feature that the player inspected, a place noted without words, or a place with the player's own note. */
export type MarkProvenance = 'known-physical-source' | 'personally-observed-estimate' | 'user-note'

export const validMarkText = (name: unknown, note: unknown) => typeof name === 'string' && typeof note === 'string' &&
  name.length <= MAX_MARK_NAME && note.length <= MAX_MARK_NOTE && !/[\u0000-\u001f]/.test(name + note)
export const validMarkerName = (name: unknown): name is string => validMarkText(name, '') && Boolean((name as string).trim())

/** Identity of a place, in tenths of a metre, bound to one body and its published geography. */
export const coordinateIdentity = (bodyId: string, definition: string, radialM: Vec3) =>
  definitionDigest({ definition, bodyId, coordinateDm: radialM.map(metres => Math.round(metres * 10)) })

/** Texts and identity of one deliberate record. A feature has the same mark wherever the player inspects it from. */
export function describeMark(placeIdentity: string, landmark: { readonly id: string; readonly label: string } | undefined, name: string, note: string) {
  if (!validMarkText(name, note)) throw Error('Use a name up to 48 characters and a note up to 160 characters.')
  const written = note.trim()
  const provenance: MarkProvenance = landmark ? 'known-physical-source' : written ? 'user-note' : 'personally-observed-estimate'
  return { id: `mark:v1:${landmark?.id ?? placeIdentity}`, landmarkId: landmark?.id ?? null, provenance,
    name: name.trim() || landmark?.label || 'Field location', note: written }
}

/** Inspecting the same thing again updates its record. A full notebook refuses new records and never drops old ones. */
export function recordMark<Mark extends { readonly id: string }>(marks: readonly Mark[], mark: Mark): readonly Mark[] {
  const others = marks.filter(({ id }) => id !== mark.id)
  if (others.length === marks.length && marks.length >= MAX_FIELD_MARKS) throw Error('Field notebook full (256 marks).')
  return [...others, mark].sort((a, b) => a.id.localeCompare(b.id))
}

/** Oldest to newest. Coming back to a region moves it to the end. The same list means that nothing changed. */
export function recordRegionVisit<Visit extends { readonly regionId: string }>(visits: readonly Visit[], visit: Visit): readonly Visit[] {
  if (visits.at(-1)?.regionId === visit.regionId) return visits
  return [...visits.filter(({ regionId }) => regionId !== visit.regionId), visit].slice(-MAX_VISITS)
}
