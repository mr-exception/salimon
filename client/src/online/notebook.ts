import publication from '../../../core/src/world/publications/starter-zone-s000007-v4.json' with { type: 'json' }
import { INSPECTION_RANGE_M } from '../../../core/src/exploration/field-marks.ts'
import { LANDMARK_LABELS, openSurfaceField, type FieldMark, type RegionVisit } from '../../../core/src/exploration/surface-field.ts'
import type { GameplayReceipt, GameplayResult, NotebookPage, NotebookSection, OwnMarker } from '../../../core/src/gameplay-network/protocol.ts'
import type { Vec3 } from '../math.ts'
import { minus } from '../../../core/src/movement/step.ts'
import type { PanelServer, QuickIntent } from './panelServer.ts'
import type { OnlineView } from './world.ts'
import { report } from '../clientLog.ts'
import { ConnectionLost } from './connection.ts'

/** The ground under a character that stands outdoors, as Core last confirmed it. */
export interface Ground {
  readonly positionM: Vec3
  /** Published features close enough to inspect, nearest first. */
  readonly landmarks: readonly { readonly id: string; readonly label: string }[]
}

const { regionId } = publication.starter, bodyId = publication.planet.id
const field = openSurfaceField({ regionId, bodyId, radiusM: publication.physical.radius_meters, geography: publication.recipe_sha256, landmarks: [] })

/** The identity that Core gives to a spot. */
export const placeIdOf = (position: Vec3) => field.placeId({ kind: 'planet-fixed', regionId, supportId: bodyId, position })

export function groundOf({ self, characters, objects }: OnlineView): Ground | undefined {
  const own = self && characters.get(self.characterId)
  if (!own?.positionM || own.posture !== 'standing') return undefined
  const { positionM, place: { point } } = own
  return { positionM, landmarks: [...objects.values()].flatMap(({ id, deposit, place }) => {
    const label = deposit && LANDMARK_LABELS[deposit.itemId], distanceM = Math.hypot(...minus(place.point, point))
    return label && place.shipId === null && distanceM <= INSPECTION_RANGE_M ? [{ id, label, distanceM }] : []
  }).sort((a, b) => a.distanceM - b.distanceM).map(({ id, label }) => ({ id, label })) }
}

const directions = ['↑ up', '↗ up and right', '→ right', '↘ down and right', '↓ down', '↙ down and left', '← left', '↖ up and left']
/** A direction on the screen. The overhead view never turns. */
export const onScreen = ([x, y]: readonly [number, number]) => directions[(Math.round(Math.atan2(x, -y) / (Math.PI / 4)) + 8) % 8]!
/** The way to a marker. */
export function guidanceText(name: string, guidance: { readonly distanceM: number; readonly direction: readonly [number, number] } | { readonly unavailable: true }) {
  if ('unavailable' in guidance) return `${name}: no guidance here. It works outdoors, up to 384 m away.`
  const { distanceM, direction } = guidance
  if (distanceM < 1) return `${name}: you are at the marker.`
  return `${name}: ${onScreen(direction)} · ${Math.round(distanceM)} m`
}

/** The other five sides of the planet, by axis and sign. The landing zone is in the middle of the first one. */
const sides = ['0:1', '0:-1', '1:-1', '2:1', '2:-1']
/** The published grid cell of a region, counted from the middle of its side of the planet: right and down. */
export function regionName(regionId: string) {
  const [axis, sign, down, right] = regionId.split(':').slice(-4), side = sides.indexOf(`${axis}:${sign}`)
  return `Region ${right} / ${down}` + (side < 0 ? '' : ` on side ${side + 2}`)
}

export interface NotebookState {
  readonly marks: readonly FieldMark[]
  /** Oldest first. */
  readonly visits: readonly RegionVisit[]
  readonly markers: readonly OwnMarker[]
  /** False until every section was read once. */
  readonly read: boolean
  /** The marker that the player wants to be led to. */
  readonly followed: string | undefined
}

/** What the notebook needs from the gameplay connection. */
export interface NotebookServer extends Pick<PanelServer, 'live' | 'self' | 'subscribe'> {
  /** A question without an operation ID. Asking it again changes nothing. */
  ask(intent: QuickIntent): Promise<{ readonly status: GameplayReceipt; readonly result?: GameplayResult }>
}

const sections = ['marks', 'visits', 'markers'] as const satisfies readonly NotebookSection[]
const empty: NotebookState = { marks: [], visits: [], markers: [], read: false, followed: undefined }
/** Before a question that led nowhere is asked again. */
const retryMs = 1000

/** The character's own notebook, read again whenever a snapshot names a newer revision. */
export class Notebook {
  #characterId: string | undefined
  #state = empty
  #revisions: Partial<Record<NotebookSection, string>> = {}
  #asking = false
  #restingUntilMs = 0
  readonly #server: NotebookServer
  readonly #nowMs: () => number
  readonly #listeners = new Set<() => void>()

  constructor(server: NotebookServer, nowMs: () => number = () => performance.now()) {
    this.#server = server
    this.#nowMs = nowMs
    server.subscribe(() => this.#observe())
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  readonly state = () => this.#state

  /** Lead the player to one of the character's own markers, or stop. */
  follow(markerId: string | undefined) {
    this.#show({ followed: markerId })
    this.#restingUntilMs = 0
    this.#observe()
  }

  #show(change: Partial<NotebookState>) {
    this.#state = { ...this.#state, ...change }
    for (const listener of this.#listeners) listener()
  }

  #observe() {
    const { live, self } = this.#server
    if (!live || !self?.notebook) return
    if (self.characterId !== this.#characterId) {
      this.#characterId = self.characterId
      this.#revisions = {}
      this.#show(empty)
    }
    if (this.#asking || this.#nowMs() < this.#restingUntilMs) return
    const { followed } = this.#state, shown = self.guidance?.markerId
    const stale = sections.find(section => {
      const held = this.#revisions[section]
      return held === undefined || BigInt(self.notebook![section]) > BigInt(held)
    })
    if (stale) this.#settle(this.#read(stale))
    // A new connection follows nothing, so it is asked again.
    else if (followed !== shown) this.#settle(this.#lead(followed))
  }

  /** One question at a time leaves the queue to walking. */
  #settle(question: Promise<boolean>) {
    const characterId = this.#characterId
    this.#asking = true
    question.catch((error: unknown) => {
      if (!(error instanceof ConnectionLost)) report('error', 'notebook not read', {}, error)
      return false
    }).then(answered => {
      this.#asking = false
      this.#restingUntilMs = answered || characterId !== this.#characterId ? 0 : this.#nowMs() + retryMs
      if (answered) this.#observe()
    })
  }

  async #read(section: NotebookSection) {
    const characterId = this.#characterId, entries: unknown[] = []
    let revision: string | undefined
    for (;;) {
      const { status, result } = await this.#server.ask({ kind: 'read-notebook', section, from: entries.length })
      if (status !== 'accepted' || result?.kind !== 'notebook' || characterId !== this.#characterId) return false
      const page = result as unknown as NotebookPage
      // The section changed between two pages. The next snapshot starts over.
      if (revision !== undefined && page.revision !== revision) return true
      revision = page.revision
      entries.push(...page.entries)
      if (entries.length >= page.total || !page.entries.length) break
    }
    this.#revisions = { ...this.#revisions, [section]: revision }
    this.#show({ [section]: entries, read: sections.every(name => this.#revisions[name] !== undefined) })
    return BigInt(revision!) >= BigInt(this.#server.self?.notebook?.[section] ?? 0)
  }

  async #lead(markerId: string | undefined) {
    const { status } = await this.#server.ask({ kind: 'follow-marker', markerId: markerId ?? null })
    if (status === 'rejected' && this.#state.followed === markerId) this.#show({ followed: undefined })
    // The next snapshots may still be older than the answer.
    return false
  }
}
