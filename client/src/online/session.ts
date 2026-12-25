import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { WALK_STEP_S } from '../../../core/src/movement/walking.ts'
import type { GroundChart } from '../../../core/src/world/ground.ts'
import type { OnlineConnection } from './connection.ts'
import { SnapshotHistory } from './interpolation.ts'
import { correction, MovementPrediction, settle } from './prediction.ts'
import { plus } from '../../../core/src/movement/step.ts'
import { Gait } from './gait.ts'
import { ground, GROUND, groundFrameOf, placeAt, spotOf, type OnlineCharacter, type OnlineView, type Spot } from './world.ts'

export interface ShownCharacter extends Pick<OnlineCharacter, 'id' | 'posture'> {
  readonly spot: Spot
  readonly own: boolean
  /** Radians clockwise from up. */
  readonly facing: number
  readonly walking: boolean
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
  private readonly gait = new Gait()
  private seen: OnlineView | undefined
  private lastMs: number | undefined
  private remainder = 0
  private drawn: { readonly spot: Spot; readonly routed: boolean } | undefined
  /** Hides the step between Core's route, drawn in the past, and prediction, drawn ahead of it. */
  private offset: Point2 = [0, 0]
  private target: { readonly spot: Spot; readonly sequence: number } | undefined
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
      this.target = undefined
      this.offset = [0, 0]
      return
    }
    if (view === this.seen) return
    if (this.seen && this.seen.chart !== view.chart) this.rechart(this.seen.chart, view.chart)
    this.seen = view
    this.history.add(view, nowMs)
    if (!this.prediction.confirm(view)) return
    this.connection.release()
    this.onRelocated()
  }

  /** Spots drawn on another chart do not compare with new ones. */
  private rechart(from: GroundChart, to: GroundChart) {
    this.history.reset()
    this.drawn = undefined
    this.offset = [0, 0]
    const { target } = this
    if (target?.spot.space !== GROUND) return
    const point = ground.pointOn(to, ground.directionOf(from, target.spot.point))
    this.target = point && { ...target, spot: { space: GROUND, point } }
  }

  /** Whether Core is walking the character to a chosen spot. */
  get routing() {
    const route = this.seen?.self?.route
    return route === 'planning' || route === 'moving'
  }

  /** Where the character is walking to, from the request until the route ends. */
  get destination() {
    const { target, seen } = this
    if (!target || !seen?.self) return
    const answered = Number(seen.self.lastProcessedInputSequence) >= target.sequence
    return !answered || this.routing ? target.spot : undefined
  }

  walkTo(spot: Spot) {
    if (!this.seen) return
    const { chart, scouts } = this.seen, { shipId, point } = placeAt(spot, scouts)
    const sequence = this.connection.walkTo(shipId === null ? groundFrameOf(chart) : (scouts.get(shipId)?.wreck ? 'wreck:' : 'ship:') + shipId, point)
    if (sequence === undefined) return
    this.prediction.sent(sequence)
    this.target = { spot, sequence }
  }

  halt() {
    const sequence = this.connection.halt()
    if (sequence !== undefined) this.steered(sequence)
  }

  private steered(sequence: number, direction?: Point2) {
    this.target = undefined
    this.prediction.sent(sequence, direction)
  }

  /** Advance to a display frame. Nothing is drawn while no live character is confirmed. */
  frame(nowMs: number, direction: Point2): OnlineFrame | undefined {
    const seconds = Math.max(0, nowMs - (this.lastMs ?? nowMs)) / 1000
    this.lastMs = nowMs
    const sequence = this.connection.steer(direction, nowMs)
    if (sequence !== undefined) this.steered(sequence, direction)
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
      return spot ? [{ id, own: false, spot, posture, ...this.gait.follow(id, spot, posture, nowMs) }] : []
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
    const shownPosture = left ? 'standing' : posture
    const own: ShownCharacter = { id: ownId, own: true, spot: shown, posture: shownPosture, ...this.gait.follow(ownId, shown, shownPosture, nowMs) }
    this.gait.keep(view.characters)
    return { view, own, characters: [...characters, own] }
  }
}
