import { SCOUT_POD_EXITS, type Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { beyondHall, hallSolids } from '../../../core/src/movement/hall.ts'
import { DOCKED, facesBack, into, minus, outOf, personObstacle, plus, stepWalk, touching, type PlacedScout } from '../../../core/src/movement/step.ts'
import { slidingSweeps, walkDisplacement } from '../../../core/src/movement/walking.ts'
import { freshSurvival, METER, survivalPolicy } from '../../../core/src/survival/survival.ts'
import { dockedPorts, ground, GROUND, spotOf, station, type OnlineView, type Place, type Spot } from './world.ts'

const still: Point2 = [0, 0]
/** Without news for this long, predicted steps would only drift away from Core. */
const maxUnconfirmedSteps = 60
/** A correction beyond this is a relocation, not a prediction error. */
const snapM = 2
const settleSeconds = .1

/** The offset that keeps a character where it was drawn when its confirmed or predicted spot jumps a little. */
export function correction(before: Spot | undefined, after: Spot | undefined): Point2 {
  const jump = before && before.space === after?.space ? minus(before.point, after.point) : still
  return Math.hypot(...jump) > snapM ? still : jump
}

/** Fade a visible correction out. */
export const settle = (offset: Point2, seconds: number): Point2 => {
  const left = Math.exp(-seconds / settleSeconds)
  return Math.hypot(...offset) < .001 ? still : [offset[0] * left, offset[1] * left]
}

/** Core slows a tired or hungry character by the same rule. */
function pace({ self }: OnlineView) {
  if (!self?.vitals) return 1
  const { health, hunger, fatigue } = self.vitals
  return survivalPolicy({ ...freshSurvival(), health, hunger: hunger * METER, fatigue: fatigue * METER }).movement
}

/** One predicted step with Core's own walking rules, against the latest confirmed surroundings. */
export function predictStep(view: OnlineView, place: Place, direction: Point2): Place {
  const own = view.self && view.characters.get(view.self.characterId)
  if (!own || own.posture === 'seated' || !direction.some(Boolean)) return place
  const { shipId, point } = place
  const aboard = shipId === null ? undefined : view.scouts.get(shipId)
  const here = spotOf(place, view.scouts)
  if (!here || shipId !== null && shipId !== station.id && !aboard) return place
  // Everyone in the station and aboard the Scouts there walks in the axes of its deck.
  const onDeck = here.space === station.id
  const flying = here.space !== GROUND
  const origin = aboard?.at ?? still
  const locally = (point: Point2) => aboard && !onDeck ? into(aboard, point) : point
  const people = [...view.characters.values()].flatMap(other => {
    const at = other.id === own.id || other.posture !== 'standing' ? undefined : spotOf(other.place, view.scouts)
    return at?.space === here.space ? [personObstacle(other.id, locally(at.point))] : []
  })
  if (aboard && own.posture === 'in-pod' && place === own.place) {
    const exit = SCOUT_POD_EXITS.find(spot => !touching(onDeck ? outOf(aboard, spot) : spot, people))
    return exit ? { shipId, point: exit } : place
  }
  const scouts = [...view.scouts.values()].flatMap((scout): PlacedScout[] =>
    scout.space !== here.space ? [] : [{ shipId: scout.id, closed: scout.closed, locker: scout.locker === 'built',
      ...(onDeck ? { at: scout.at, ...(scout.turned && { turned: scout.turned }) } : scout === aboard ? { at: still } : flying ? DOCKED : { at: minus(scout.at, origin) }) }])
  if (onDeck) {
    const ports = dockedPorts(view.scouts)
    const { point: next, crossed } = stepWalk(here.point, slidingSweeps(walkDisplacement(direction, pace(view))),
      { scouts, people, hall: hallSolids(station, ports), beyond: beyondHall(station, ports), ...(aboard && { aboardId: aboard.id }) })
    if (aboard) return crossed ? { shipId: station.id, point: next } : { shipId, point: into(aboard, next) }
    return crossed ? { shipId: crossed.shipId, point: into(crossed, next) } : { shipId, point: next }
  }
  const beyondGround = ground.beyondWalking(view.chart, plus(origin, point))
  const { point: next, crossed } = stepWalk(point, slidingSweeps(walkDisplacement(aboard && facesBack(aboard.id, aboard.flight?.dockedTo) ? [-direction[0], -direction[1]] : direction, pace(view))),
    { scouts, people, beyond: spot => flying ? 0 : beyondGround(plus(origin, spot)), ...(aboard && { aboardId: aboard.id }) })
  if (!crossed) return { shipId, point: next }
  return aboard && !crossed.turned ? { shipId: null, point: plus(origin, next) } : { shipId: crossed.shipId, point: into(crossed, next) }
}

interface SentInput {
  readonly sequence: number
  readonly direction: Point2
  /** Local step at which this input took effect here. */
  readonly step: number
}

/** Moves the player's own character at once and lets every snapshot correct it.
 * Core reports the latest input it applied, so only later local steps are replayed on top of its position. */
export class MovementPrediction {
  private view: OnlineView | undefined
  private place: Place | undefined
  private inputs: SentInput[] = [{ sequence: 0, direction: still, step: 0 }]
  /** The tick at which Core started to apply the oldest input kept. */
  private appliedAtTick = 0
  private step = 0
  private confirmedStep = 0
  private error: Point2 = still

  /** Forget everything. A new connection starts from its own first snapshot. */
  reset() {
    this.view = undefined
    this.place = undefined
    this.inputs = [{ sequence: 0, direction: still, step: 0 }]
    this.appliedAtTick = 0
    this.step = 0
    this.confirmedStep = 0
    this.error = still
  }

  /** Record a command that replaced the held direction. A walk to a spot has none, because Core steers it. */
  sent(sequence: number, direction: Point2 = still) {
    this.inputs.push({ sequence, direction, step: this.step })
  }

  /** Advance one fixed step with the input that Core was told about. */
  advance() {
    this.step++
    const { view, place } = this
    if (!view || !place || this.step - this.confirmedStep > maxUnconfirmedSteps) return
    this.place = predictStep(view, place, this.inputs.at(-1)!.direction)
  }

  /** Take Core's position and replay what it has not applied yet. Returns whether held input was cancelled. */
  confirm(view: OnlineView): boolean {
    const own = view.self && view.characters.get(view.self.characterId)
    if (!view.self || !own) { this.reset(); return false }
    const before = this.spot
    const earlier = this.view
    this.view = view
    this.confirmedStep = this.step
    const posture = earlier?.characters.get(own.id)?.posture ?? own.posture
    // Core drops held input when it seats a character or puts it in its pod.
    const relocated = posture !== own.posture && own.posture !== 'standing'
    if (relocated) this.inputs = [{ ...this.inputs.at(-1)!, direction: still }]
    const acknowledged = Number(view.self.lastProcessedInputSequence)
    const latest = this.inputs.filter(({ sequence }) => sequence <= acknowledged).length - 1
    if (latest > 0) {
      this.inputs.splice(0, latest)
      // It took effect at some tick since the previous snapshot. The middle keeps the error smallest.
      this.appliedAtTick = Math.ceil(((earlier?.tick ?? view.tick - 1) + 1 + view.tick) / 2)
    }
    const applied = view.tick - this.appliedAtTick + 1
    let place = own.place
    this.inputs.forEach(({ direction, step }, index) => {
      if (!direction.some(Boolean)) return
      const until = this.inputs[index + 1]?.step ?? this.step
      const steps = Math.min(maxUnconfirmedSteps, until - step - (index ? 0 : applied))
      for (let count = 0; count < steps; count++) place = predictStep(view, place, direction)
    })
    this.place = place
    this.error = still
    if (!relocated) this.error = correction(before, this.spot)
    return relocated
  }

  settle(seconds: number) { this.error = settle(this.error, seconds) }

  /** The predicted place without the visible correction. */
  get predicted() { return this.place }

  /** Where to draw the player's own character. */
  get spot(): Spot | undefined {
    const at = this.place && this.view && spotOf(this.place, this.view.scouts)
    return at && { ...at, point: plus(at.point, this.error) }
  }
}
