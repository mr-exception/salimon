import { WALK_SPEED_MPS } from '../../../core/src/movement/walking.ts'
import { into, minus } from '../../../core/src/movement/step.ts'
import type { ExpeditionAudioState } from '../audio/ExpeditionAudio.tsx'
import { strideOn, type Footfall } from '../audio/fieldAudio.ts'
import { cabinAcoustics } from '../audio/scoutAcoustics.ts'
import { FLIGHT_STARTUP_TICKS, type FlightObservation } from '../flightFeedback.ts'
import { add, length, scale, sub, type Vec3 } from '../math.ts'
import { scoutEntities } from '../scoutLayout.ts'
import { cockpitDark, conditionsOf } from './condition.ts'
import type { OnlineFrame } from './session.ts'
import { doorsInReach, placeAt, type OnlineFlight, type OnlineScout, type Spot } from './world.ts'
import type { Planet } from './worlds.ts'

/** How the player's character moves on the screen, where its steps are heard. */
interface HeardWorld {
  readonly tick: number
  readonly nowMs: number
  readonly spot?: Spot
  readonly walking: boolean
  readonly indoors: boolean
}
type OnlineAudio = Omit<ExpeditionAudioState<HeardWorld>, 'enabled' | 'active' | 'view'>

const walls = scoutEntities().filter(({ appearance }) => appearance === 'wall')
const noLandmarks: OnlineAudio['music']['inspectedLandmarks'] = []
const parked: FlightObservation = { phase: 'parked', effort: 0, bound: true }

/** A step for every stride that the drawn character walks. Relocations and corrections make none. */
export function onlineFootfall(before: HeardWorld, next: HeardWorld, carriedMetres: number): Footfall {
  if (next.nowMs === before.nowMs) return { remainder: carriedMetres }
  if (!next.walking || !next.spot || before.spot?.space !== next.spot.space) return { remainder: 0 }
  const distanceM = Math.hypot(...minus(next.spot.point, before.spot.point))
  if (distanceM > (next.nowMs - before.nowMs) / 1000 * WALK_SPEED_MPS * 1.5 + .05) return { remainder: 0 }
  return strideOn(carriedMetres + distanceM, () => next.indoors ? 'stepDeck' : 'stepRegolith', next.indoors)
}

const gravityAt = (positionM: Vec3, { muM3PerS2 }: Planet) => scale(positionM, -muM3PerS2 / length(positionM) ** 3)
/** Below this height a landing Scout comes straight down onto its site. */
const descentM = 3000
/** A longer gap says nothing about the thrust in between. */
const maxGapS = 1

/** The thrust between two sightings as a share of twice the surface gravity. Core sends no throttle, but gravity
 * alone does not explain how the velocity changed. */
export function thrustEffort(before: OnlineFlight, next: OnlineFlight, seconds: number, planet: Planet) {
  if (seconds <= 0 || seconds > maxGapS) return 0
  const gravity = scale(add(gravityAt(before.positionM, planet), gravityAt(next.positionM, planet)), .5)
  const thrust = length(sub(scale(sub(next.velocityMps, before.velocityMps), 1 / seconds), gravity)) / (planet.muM3PerS2 / planet.radiusM ** 2) / 2
  // Rounding and the gravity average leave a trace even while coasting.
  return thrust < .01 ? 0 : Math.min(1, thrust)
}

/** Follows the flight of the Scout around the character from one snapshot to the next. */
class FlightListener {
  private last: { readonly tick: number; readonly scout: OnlineScout } | undefined
  private startedAt = -Infinity
  private heard = parked

  hear(tick: number, scout: OnlineScout | undefined, planet: Planet): FlightObservation {
    const { last } = this
    if (last && last.tick === tick && last.scout.id === scout?.id) return this.heard
    this.last = scout && { tick, scout }
    return this.heard = this.observe(tick, scout, planet, last && last.scout.id === scout?.id ? last : undefined)
  }

  private observe(tick: number, scout: OnlineScout | undefined, planet: Planet, before: typeof this.last): FlightObservation {
    const flight = scout?.flight
    // Only a Scout that was heard before can start its engine or touch down now.
    if (!flight) return { ...parked, bound: !!before }
    if (flight.status === 'down') return { phase: 'recovery', effort: 0, bound: false }
    if (before && !before.scout.flight) this.startedAt = tick
    if (flight.status === 'takeoff' && tick - this.startedAt < FLIGHT_STARTUP_TICKS) return { phase: 'startup', effort: 0, bound: false }
    if (flight.status === 'landing' && flight.altitudeM < descentM) return { phase: 'landing', effort: 0, bound: false }
    const effort = before?.scout.flight ? thrustEffort(before.scout.flight, flight, (tick - before.tick) / 60, planet) : 0
    return { phase: effort === 0 ? 'coast' : flight.status === 'landing' ? 'reverse' : 'lift', effort, bound: false }
  }
}

/** Before the first snapshot. */
export const silence: OnlineAudio = {
  world: { tick: 0, nowMs: 0, walking: false, indoors: false }, footfall: onlineFootfall, inside: false, loops: {}, door: 'open', doorPosition: undefined,
  warnings: [], completedJobs: undefined, gathering: null, flight: parked,
  music: { travelling: false, knownDanger: false, selectedContact: null, inspectedLandmarks: noLandmarks },
}

/** What the player's character hears, read from the drawn frame. Nothing sounds that Core did not report. */
export class OnlineSound {
  private readonly flight = new FlightListener()

  hear({ view, own }: OnlineFrame, nowMs: number): OnlineAudio {
    const { self, world, scouts, objects, tick } = view
    const { shipId, point } = placeAt(own.spot, view)
    const inside = shipId !== null && shipId !== world.station?.id
    const scout = inside ? scouts.get(shipId) : doorsInReach(own.spot, view)[0]
    const ship = inside && self?.ship?.id === shipId ? self.ship : undefined
    const powered = !!ship && ship.chargeJ > 0
    const running = ship ? { core: powered, cockpit: powered, fabricator: ship.fabricator.job?.paused === false, bench: ship.bench.job?.paused === false } : null
    const listener = inside || !scout ? point : into(scout, own.spot.point)
    const targetId = self?.gathering?.targetId
    const conditions = self ? conditionsOf(self, cockpitDark(self, own.posture)) : []
    return {
      world: { tick, nowMs, spot: own.spot, walking: own.walking, indoors: shipId !== null }, footfall: onlineFootfall,
      ...(scout ? cabinAcoustics(listener, inside, walls, running) : { inside, loops: {}, doorPosition: undefined }),
      door: scout?.closed ? 'closed' : 'open', ...(scout && { doorId: scout.id }),
      warnings: conditions,
      // Core lists a ship only to a character that may use it.
      completedJobs: ship && [ship.fabricator.output?.jobId, ship.bench.output?.jobId],
      gathering: targetId === undefined ? null
        : { id: targetId, kind: objects.get(targetId)?.deposit?.itemId === 'biomass' ? 'biological' : 'mineral', work: tick },
      flight: this.flight.hear(tick, inside ? scout : undefined, world.planet),
      music: { travelling: inside && !!scout?.flight, knownDanger: conditions.some(({ level }) => level === 'critical'),
        selectedContact: null, inspectedLandmarks: noLandmarks },
    }
  }
}
