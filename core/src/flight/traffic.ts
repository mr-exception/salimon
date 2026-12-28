import { add, length, scale, sub, type Vec3 } from '../world/vector.ts'
import type { FlightState } from './kernel.ts'
import type { FlightWorld } from './scout-flight.ts'

type Place = Pick<FlightState, 'positionM' | 'velocityMps'>
/** Something near a planned flight, and where it is at a time. Times only go forward. */
export interface Bystander {
  readonly id: string
  readonly at: (epochS: number) => Place
}

/** Coasting is smooth, so it needs no shorter steps than this. */
const coastStepS = 30
/** How finely a close pass is looked at. */
const passStepM = 50

/** Coast without looking for the ground. This suits only an orbit that is known to stay above it. */
function coast({ positionM, velocityMps }: Place, epochS: number, seconds: number, { kernel }: FlightWorld): Place {
  const pull = (at: Vec3, laterS: number) => kernel.gravity(at, epochS + laterS), half = seconds / 2
  const a1 = pull(positionM, 0)
  const v2 = add(velocityMps, scale(a1, half)), a2 = pull(add(positionM, scale(velocityMps, half)), half)
  const v3 = add(velocityMps, scale(a2, half)), a3 = pull(add(positionM, scale(v2, half)), half)
  const v4 = add(velocityMps, scale(a3, seconds)), a4 = pull(add(positionM, scale(v3, seconds)), seconds)
  const mean = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => scale(add(add(a, d), scale(add(b, c), 2)), seconds / 6)
  return { positionM: add(positionM, mean(velocityMps, v2, v3, v4)), velocityMps: add(velocityMps, mean(a1, a2, a3, a4)) }
}

/** A ship or wreck that coasts from its present motion on. */
export function coaster(id: string, { epochS, positionM, velocityMps }: Pick<FlightState, 'epochS'> & Place, world: FlightWorld): Bystander {
  let place: Place = { positionM, velocityMps }, now = epochS
  return { id, at(epochS) {
    for (let left; (left = epochS - now) > 1e-6;) {
      const seconds = Math.min(left, coastStepS)
      place = coast(place, now, seconds, world)
      now += seconds
    }
    return place
  } }
}

/** The least distance on the way between two relative places, if it can be below a limit. */
function nearest(from: Place, to: Place, seconds: number, limitM: number) {
  const ends = Math.min(length(from.positionM), length(to.positionM))
  const longestM = 1.5 * length(sub(to.positionM, from.positionM)) + seconds * (length(from.velocityMps) + length(to.velocityMps))
  if (ends - longestM / 2 > limitM) return ends
  const parts = Math.max(1, Math.ceil(longestM / passStepM))
  /** The cubic through both places and velocities. */
  const place = (s: number) => add(
    add(scale(from.positionM, 1 + s * s * (2 * s - 3)), scale(to.positionM, s * s * (3 - 2 * s))),
    scale(add(scale(from.velocityMps, s * (1 - s) ** 2), scale(to.velocityMps, s * s * (s - 1))), seconds))
  let least = ends, last = from.positionM
  for (let i = 1; i <= parts; i++) {
    const next = place(i / parts), way = sub(next, last), square = length(way) ** 2
    const share = square ? Math.max(0, Math.min(1, -(last[0] * way[0] + last[1] * way[1] + last[2] * way[2]) / square)) : 0
    least = Math.min(least, length(add(last, scale(way, share))))
    last = next
  }
  return least
}

/** Watches a planned path for passes closer than `clearanceM`. A ship that starts closer to something only has to stay at least
 * that far away, within `slackM`, until it has passed the clearance. */
export function watchTraffic(start: Pick<FlightState, 'epochS'> & Place, bystanders: readonly Bystander[], clearanceM: number, slackM: number) {
  const from = (place: Place, other: Place): Place => ({ positionM: sub(place.positionM, other.positionM), velocityMps: sub(place.velocityMps, other.velocityMps) })
  let lastS = start.epochS
  let watched = bystanders.map(({ id, at }) => {
    const place = from(start, at(start.epochS)), awayM = length(place.positionM)
    return { id, at, place, limitM: awayM < clearanceM ? awayM - slackM : clearanceM }
  })
  /** The first thing that the ship came too close to on its way here. */
  return ({ epochS, ...ship }: Pick<FlightState, 'epochS'> & Place): string | undefined => {
    const seconds = epochS - lastS
    let close: string | undefined
    watched = watched.map(({ id, at, place, limitM }) => {
      const next = from(ship, at(epochS))
      if (nearest(place, next, seconds, limitM) < limitM) close ??= id
      return { id, at, place: next, limitM: length(next.positionM) >= clearanceM ? clearanceM : limitM }
    })
    lastS = epochS
    return close
  }
}
