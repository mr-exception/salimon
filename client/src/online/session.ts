import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { WALK_STEP_S } from '../../../core/src/movement/walking.ts'
import type { OnlineConnection } from './connection.ts'
import { SnapshotHistory } from './interpolation.ts'
import { correction, MovementPrediction, settle } from './prediction.ts'
import { plus } from '../../../core/src/movement/step.ts'
import { onlineCatalog, spotOf, type OnlineCharacter, type OnlineView, type Place, type Spot } from './world.ts'

export interface ShownCharacter extends Pick<OnlineCharacter, 'id' | 'posture'> {
  readonly spot: Spot
  readonly own: boolean
}

/** What to draw for one display frame. */
export interface OnlineFrame {
  readonly view: OnlineView
  readonly characters: readonly ShownCharacter[]
  readonly own: ShownCharacter
}

const maxStepsPerFrame = 15

/** Combines the connection with prediction for the player's own character and interpolation for everyone else. */
export class OnlineSession {
  readonly connection: OnlineConnection
  private readonly prediction = new MovementPrediction()
  private readonly history = new SnapshotHistory()
  private seen: OnlineView | undefined
  private lastMs: number | undefined
  private remainder = 0
  private drawn: { readonly spot: Spot; readonly routed: boolean } | undefined
  /** Hides the step between Core's route, drawn in the past, and prediction, drawn ahead of it. */
  private offset: Point2 = [0, 0]
  private readonly onRelocated: () => void

  /** `onRelocated` reports that Core dropped held input, so keys must be pressed again. */
  constructor(connection: OnlineConnection, onRelocated: () => void = () => {}) {
    this.connection = connection
    this.onRelocated = onRelocated
    connection.subscribe(() => this.receive(performance.now()))
  }

  receive(nowMs: number) {
    const { live, view } = this.connection
    if (!live || !view) {
      this.prediction.reset()
      this.history.reset()
      this.seen = undefined
      this.drawn = undefined
      this.offset = [0, 0]
      return
    }
    if (view === this.seen) return
    this.seen = view
    this.history.add(view, nowMs)
    if (!this.prediction.confirm(view)) return
    this.connection.release()
    this.onRelocated()
  }

  /** Whether Core is walking the character to a chosen spot. */
  get routing() {
    const route = this.seen?.self?.route
    return route === 'planning' || route === 'moving'
  }

  walkTo({ shipId, point }: Place) {
    const sequence = this.connection.walkTo(shipId === null ? onlineCatalog.groundFrame : 'ship:' + shipId, point)
    if (sequence !== undefined) this.prediction.sent(sequence)
  }

  halt() {
    const sequence = this.connection.halt()
    if (sequence !== undefined) this.prediction.sent(sequence)
  }

  /** Advance to a display frame. Nothing is drawn while no live character is confirmed. */
  frame(nowMs: number, direction: Point2): OnlineFrame | undefined {
    const seconds = Math.max(0, nowMs - (this.lastMs ?? nowMs)) / 1000
    this.lastMs = nowMs
    const sequence = this.connection.steer(direction, nowMs)
    if (sequence !== undefined) this.prediction.sent(sequence, direction)
    this.remainder = Math.min(this.remainder + seconds, maxStepsPerFrame * WALK_STEP_S)
    while (this.remainder >= WALK_STEP_S) {
      this.remainder -= WALK_STEP_S
      this.prediction.advance()
    }
    this.prediction.settle(seconds)
    const { seen: view } = this
    const ownId = view?.self?.characterId
    if (!view || ownId === undefined) return
    const spots = this.history.sample(nowMs)
    const characters = [...view.characters.values()].flatMap(({ id, place, posture }): ShownCharacter[] => {
      if (id === ownId) return []
      const spot = spots.get(id) ?? spotOf(place, view.scouts)
      return spot ? [{ id, own: false, spot, posture }] : []
    })
    const { place, posture } = view.characters.get(ownId)!
    const { predicted, spot: ahead } = this.prediction
    // Core steers a route, so the character is drawn like everyone else until it ends.
    const routed = this.routing
    const spot = routed ? spots.get(ownId) : ahead
    if (!spot) return
    this.offset = this.drawn && this.drawn.routed !== routed ? correction(this.drawn.spot, spot) : settle(this.offset, seconds)
    const shown = { space: spot.space, point: plus(spot.point, this.offset) }
    this.drawn = { spot: shown, routed }
    const left = posture === 'in-pod' && predicted?.point !== place.point
    const own: ShownCharacter = { id: ownId, own: true, spot: shown, posture: left ? 'standing' : posture }
    return { view, own, characters: [...characters, own] }
  }
}
