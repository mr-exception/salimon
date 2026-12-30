import { WALK_SPEED_MPS, WALK_STEP_S } from '../../../core/src/movement/walking.ts'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { spotOf, type OnlineView, type Spot } from './world.ts'

/** Others are drawn this far in the past, so a late snapshot rarely leaves a gap. */
export const INTERPOLATION_TICKS = 9
const ticksPerMs = 60 / 1000
/** A clock this far off is wrong, not late. */
const resyncTicks = 60
const keptViews = 64

/** Follows Core's tick through uneven arrival times. */
class TickClock {
  private offset: number | undefined
  observe(tick: number, nowMs: number) {
    const seen = tick - nowMs * ticksPerMs
    this.offset = this.offset === undefined || Math.abs(seen - this.offset) > resyncTicks ? seen
      : this.offset + (seen - this.offset) * .05
  }
  at(nowMs: number) { return this.offset === undefined ? undefined : nowMs * ticksPerMs + this.offset }
}

/** Snapshots of one connection, for drawing everything that this player does not steer. */
export class SnapshotHistory {
  private views: OnlineView[] = []
  private clock = new TickClock()
  private shown = 0
  /** The snapshot that the latest sample leads to. */
  drawn: OnlineView | undefined

  reset() {
    this.views = []
    this.clock = new TickClock()
    this.shown = 0
    this.drawn = undefined
  }

  /** Keep a snapshot. Returns false for one that is older than what was already received. */
  add(view: OnlineView, nowMs: number): boolean {
    const latest = this.views.at(-1)
    if (latest && view.tick < latest.tick) return false
    this.clock.observe(view.tick, nowMs)
    if (latest?.tick === view.tick) this.views.pop()
    this.views.push(view)
    if (this.views.length > keptViews) this.views.shift()
    return true
  }

  get latest() { return this.views.at(-1) }

  /** Where to draw each visible character. Nobody is guessed beyond the latest snapshot. */
  sample(nowMs: number): ReadonlyMap<string, Spot> {
    const { latest } = this
    const now = this.clock.at(nowMs)
    if (!latest || now === undefined) return new Map()
    this.shown = Math.min(latest.tick, Math.max(this.shown, now - INTERPOLATION_TICKS))
    const next = this.views.findIndex(({ tick }) => tick >= this.shown)
    const to = this.views[next]!, from = this.views[next - 1] ?? to
    this.drawn = to
    const share = to === from ? 1 : (this.shown - from.tick) / (to.tick - from.tick)
    const spots = new Map<string, Spot>()
    // Who is present follows the latest snapshot. Anyone new appears at once.
    for (const id of latest.characters.keys()) {
      const end = spotIn(to, id) ?? spotIn(latest, id)
      const start = spotIn(from, id)
      if (end) spots.set(id, start ? between(start, end, share, to.tick - from.tick) : end)
    }
    return spots
  }
}

function spotIn({ characters, scouts }: OnlineView, id: string) {
  const character = characters.get(id)
  return character && spotOf(character.place, scouts)
}

function between(start: Spot, end: Spot, share: number, ticks: number): Spot {
  const [x, y] = start.point
  const [dx, dy]: Point2 = [end.point[0] - x, end.point[1] - y]
  // Faster than walking means a relocation, which has no path to show.
  const walked = start.space === end.space && Math.hypot(dx, dy) <= ticks * WALK_SPEED_MPS * WALK_STEP_S * 1.5 + .05
  return walked ? { space: end.space, point: [x + dx * share, y + dy * share] } : share < 1 ? start : end
}
