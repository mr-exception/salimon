import { WHOLE_ITEM_CATALOG, RESOURCE_CATALOG } from '../crafting/catalog'
import { removeCountItem } from '../crafting/resourceInventory'
import { MARKER_KIT_ID } from '../crafting/scoutFabricator'
import type { FieldJournal } from '../exploration/journal-custody'
import type { FieldMarker } from '../exploration/marker-custody'
import type { openSurfaceField } from '../exploration/surface-field'
import { NOTEBOOK_PAGE, type ChartPage, type GuidanceView, type NotebookPage, type NotebookSection, type NotebookView } from '../gameplay-network/protocol'
import type { Cargo } from '../ship/item-custody'
import type { LiveTick } from '../ship/ship-custody'
import { inWorld, type Avatar, type OnlineState, type VisitRequest } from './region-state'
import { posture } from './walking'

const ownMarkers = ({ markers }: OnlineState, runId: string) =>
  Object.values(markers).filter(marker => marker.runId === runId).sort((a, b) => a.markerId < b.markerId ? -1 : 1)
/** Every placement and every rename raises it. */
const markersRevision = (markers: readonly FieldMarker[]) => markers.reduce((sum, { revision }) => sum + revision + 1, 0)

/** What characters do outdoors with their notebook and their markers. */
export function openFieldwork(field: ReturnType<typeof openSurfaceField>) {
  function standing(avatar: Avatar) {
    if (posture(avatar) !== 'standing') throw Error('Only possible while standing')
    return avatar.frame
  }

  return {
    /** The next character that stands in another region than its latest visit names. Seeing or loading a region is no visit. */
    arrival({ avatars, journals }: OnlineState, { fence, tick }: LiveTick): VisitRequest | undefined {
      const arrived = Object.keys(journals).sort().flatMap((runId): VisitRequest[] => {
        const avatar = avatars[runId]
        if (!inWorld(avatar, fence) || avatar.grace || avatar.frame.kind !== 'planet-fixed') return []
        const { revision, entries } = journals[runId]!.visits
        const visit = field.visit(avatar.frame)
        return entries.at(-1)?.regionId === visit.regionId ? [] : [{ kind: 'visit', avatar, revision, visit }]
      })
      // The first candidate rotates so that no one waits forever.
      return arrived[Number(BigInt(tick) % BigInt(arrived.length || 1))]
    },

    mark: (avatar: Avatar, name: string, note: string, landmarkId: string | null) =>
      field.mark(standing(avatar), name, note, landmarkId ?? undefined),

    /** The spot that the player reviewed. Any step since then changes it. */
    spot(avatar: Avatar, reviewed: string) {
      const frame = standing(avatar)
      if (field.placeId(frame) !== reviewed) throw Error('Character stands somewhere else now')
      return { placeId: reviewed, frame }
    },

    spendKit: ({ inventory }: Cargo) => ({ inventory: removeCountItem(inventory, MARKER_KIT_ID, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }),

    /** Revisions only, so that a client knows when to read a section again. */
    notebook(state: OnlineState, { marks, visits }: Pick<FieldJournal, 'marks' | 'visits'>, runId: string): NotebookView {
      return { marks: String(marks.revision), visits: String(visits.revision), markers: String(markersRevision(ownMarkers(state, runId))) }
    },

    /** Part of one section of a character's own notebook. */
    page(state: OnlineState, runId: string, section: NotebookSection, from: number): NotebookPage | undefined {
      const journal = state.journals[runId]
      if (!journal) return undefined
      const markers = section === 'markers' ? ownMarkers(state, runId) : []
      const { revision, entries } = section === 'markers' ? { revision: markersRevision(markers),
        entries: markers.map(({ markerId, revision, name, frame: { position } }) => ({ id: markerId, revision: String(revision), name, position })) } : journal[section]
      return { kind: 'notebook', section, revision: String(revision), from, total: entries.length, entries: entries.slice(from, from + NOTEBOOK_PAGE) } as NotebookPage
    },

    /** Part of a character's own saved routes. */
    routes({ journals }: Pick<OnlineState, 'journals'>, runId: string, from: number): ChartPage | undefined {
      const routes = journals[runId]?.routes
      return routes && { kind: 'chart', section: 'routes', revision: String(routes.revision), from, total: routes.entries.length, entries: routes.entries.slice(from, from + NOTEBOOK_PAGE) }
    },

    owns: ({ markers }: OnlineState, runId: string, markerId: string) => Object.hasOwn(markers, markerId) && markers[markerId]!.runId === runId,

    /** The way to one of the character's own markers. */
    guidance({ markers }: OnlineState, { frame }: Avatar, markerId: string): GuidanceView {
      return { markerId, ...field.guidance(frame, markers[markerId]!.frame) ?? { unavailable: true } }
    },
  }
}
