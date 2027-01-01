import { FREE_FLIGHT, frameAt } from '../../../core/src/flight/free-flight.ts'
import type { FreeFlightEnd, FreeFlightFrame, FreeFlightHold, FreeFlightProgram, GameplayResult } from '../../../core/src/gameplay-network/protocol.ts'
import { add, dot, length, normal, scale, sub, type Vec3 } from '../math.ts'
import { formatDistance, formatSpeed } from '../metricFormat.ts'
import type { Trajectory } from '../worldView/navigation.ts'
import { coastedM, contactName } from './cockpitWorld.ts'
import type { OwnState, PlayerIntent } from './panelServer.ts'
import { duration } from './time.ts'
import type { AboardScout, OnlineContact, OnlineFlight } from './world.ts'
import type { Planet } from './worlds.ts'

export type FreeKind = 'orient' | 'burn' | 'coast' | 'velocity' | 'match' | 'capture'
type Axes = readonly [string, string, string]

/** What a pilot has entered. It becomes a program only when all of it makes sense. */
export interface FreeDraft {
  readonly kind: FreeKind
  readonly frame: FreeFlightFrame['kind']
  readonly targetId?: string
  /** Along the axes of the frame. The length does not matter. */
  readonly direction: Axes
  readonly velocityMps: Axes
  readonly mode: 'ahead' | 'reverse'
  readonly percent: string
  /** Without a time a burn goes on for as long as Core allows. */
  readonly timed: boolean
  readonly burnS: string
  readonly coastMin: string
  readonly start: 'now' | 'next' | 'later'
  readonly startMin: string
}
export const freshDraft: FreeDraft = { kind: 'orient', frame: 'orbit', direction: ['1', '0', '0'], velocityMps: ['0', '0', '0'],
  mode: 'ahead', percent: '10', timed: true, burnS: '20', coastMin: '10', start: 'now', startMin: '10' }

/** The names of both directions of each axis. Core's planet axes run through the equator and the north pole. */
export const axisNames = {
  orbit: [['Ahead', 'Back'], ['Up', 'Down'], ['Right', 'Left']],
  planet: [['East 90°', 'West 90°'], ['Start 0°', 'Far side 180°'], ['North', 'South']],
  target: [['Towards it', 'Away from it'], ['Up', 'Down'], ['Right', 'Left']],
} as const satisfies Record<FreeFlightFrame['kind'], readonly (readonly [string, string])[]>

const { longestBurnS, longestCoastS, fastestMps, mostQueued, longestAheadS } = FREE_FLIGHT
const ticksPerMin = 3_600

const numberOf = (text: string) => /^[-−+]?\d{1,7}([.,]\d{1,9})?$/.test(text.trim()) ? Number(text.trim().replace('−', '-').replace(',', '.')) : NaN
const numbersOf = (texts: Axes) => texts.map(numberOf) as unknown as Vec3

/** The program that a draft describes, or what is missing. Core judges it when it is planned. */
export function programOf(draft: FreeDraft, targets: readonly OnlineContact[]): FreeFlightProgram | string {
  const { kind } = draft
  if (kind === 'capture') return { kind }
  if (kind === 'burn') {
    const { mode } = draft, percent = numberOf(draft.percent), seconds = draft.timed ? numberOf(draft.burnS) : longestBurnS
    if (!(Number.isInteger(percent) && percent >= 1 && percent <= 100)) return 'Choose a thrust from 1 to 100 %, without decimals. To fly without thrust, coast.'
    return seconds >= 1 && seconds <= longestBurnS ? { kind, mode, percent, ticks: Math.round(seconds * 60) } : `A burn lasts from 1 to ${longestBurnS} seconds.`
  }
  if (kind === 'coast') {
    const ticks = Math.round(numberOf(draft.coastMin) * ticksPerMin)
    return ticks >= 60 && ticks <= longestCoastS * 60 ? { kind, ticks } : `A coast lasts from 1 second to ${longestCoastS / 60} minutes.`
  }
  const { frame: axes, targetId } = draft
  if (axes === 'target' && !targets.some(({ id }) => id === targetId)) return 'Choose a ship, a wreck or the station first.'
  const frame: FreeFlightFrame = axes === 'target' ? { kind: axes, targetId: targetId! } : { kind: axes }
  if (kind === 'match') return { kind: 'velocity', frame, velocityMps: [0, 0, 0] }
  const vector = numbersOf(kind === 'orient' ? draft.direction : draft.velocityMps), size = length(vector)
  if (!Number.isFinite(size)) return 'Type a number for each direction.'
  if (kind === 'velocity') return size <= fastestMps ? { kind, frame, velocityMps: vector } : `Choose a velocity up to ${formatSpeed(fastestMps)}.`
  return size > 0 ? { kind, frame, direction: normal(vector) } : 'At least one direction must differ from 0.'
}

/** When a program should start: now, after everything queued, or at a tick. A text says what is wrong. */
export function startOf({ start, startMin }: Pick<FreeDraft, 'start' | 'startMin'>, tick: number, { active, queue = [] }: Partial<Queue> = {}): { readonly when?: 'next' | string } | string {
  if (start === 'now') return active ? 'A program is running. Stop it, or let the new one start after it.' : {}
  if (queue.length >= mostQueued) return `The queue holds at most ${mostQueued} programs.`
  if (start === 'next') return { when: 'next' }
  const ticks = Math.round(numberOf(startMin) * ticksPerMin), last = queue.reduce((last, { startTick }) => Number(startTick ?? last), 0)
  if (!(ticks > 0 && ticks <= longestAheadS * 60)) return `Choose a start within the next ${longestAheadS / 60} minutes.`
  return tick + ticks < last ? 'It cannot start before a program that is queued earlier.' : { when: String(tick + ticks) }
}

/** The form that asks for a program again, for example for the rest of an interrupted one. */
export function draftOf(program: FreeFlightProgram): FreeDraft {
  const text = (value: number) => String(Number(value.toFixed(4))), texts = (vector: Vec3) => vector.map(text) as unknown as Axes
  const framed = 'frame' in program ? { frame: program.frame.kind, ...(program.frame.kind === 'target' && { targetId: program.frame.targetId }) } : {}
  switch (program.kind) {
    case 'capture': return { ...freshDraft, kind: 'capture' }
    case 'coast': return { ...freshDraft, kind: 'coast', coastMin: text(program.ticks / ticksPerMin) }
    case 'burn': return { ...freshDraft, kind: 'burn', mode: program.mode, percent: String(program.percent), burnS: text(program.ticks / 60) }
    case 'orient': return { ...freshDraft, kind: 'orient', ...framed, direction: texts(program.direction) }
    case 'velocity': return length(program.velocityMps) ? { ...freshDraft, kind: 'velocity', ...framed, velocityMps: texts(program.velocityMps) } : { ...freshDraft, kind: 'match', ...framed }
  }
}

export type Queue = NonNullable<NonNullable<OwnState['ship']>['autopilot']>
/** A ship that never flew freely has no queue in its snapshots. */
export const emptyQueue: Queue = { revision: '0', queue: [], outcomes: [] }

/** Seconds matter for programs, unlike for whole flights. */
export const span = (seconds: number) => seconds < 120 ? `${Math.max(1, Math.round(seconds))} s` : duration(seconds)

type Contacts = readonly Pick<OnlineContact, 'id' | 'as' | 'velocity'>[]
const nameOf = (contacts: Contacts, id: string | undefined) => {
  const contact = contacts.find(contact => contact.id === id)
  return contact ? contactName(contact) : 'something that the scanner does not show now'
}
const frameName = (frame: FreeFlightFrame, contacts: Contacts) =>
  frame.kind === 'target' ? nameOf(contacts, frame.targetId) : frame.kind === 'orbit' ? 'a round orbit here' : 'the planet'
/** `Ahead`, or `Ahead 0.71, Up −0.71` for a direction between the axes. */
function along(frame: FreeFlightFrame, vector: Vec3, text: (value: number) => string) {
  const parts = vector.flatMap((value, axis) => Math.abs(value) > 5e-4 ? [[axisNames[frame.kind][axis]![value < 0 ? 1 : 0], Math.abs(value)] as const] : [])
  return parts.map(([name, value]) => parts.length === 1 && Math.abs(value - 1) < 5e-4 && text === share ? name : `${name} ${text(value)}`).join(', ')
}
const share = (value: number) => value.toFixed(2)

/** One program in words. */
export function describe(program: FreeFlightProgram, contacts: Contacts): string {
  switch (program.kind) {
    case 'capture': return 'Return to the default orbit'
    case 'coast': return `Coast for ${span(program.ticks / 60)}`
    case 'burn': return `Burn ${program.mode} at ${program.percent} % for ${span(program.ticks / 60)}`
    case 'orient': return `Turn the bow: ${along(program.frame, program.direction, share)}, seen from ${frameName(program.frame, contacts)}`
    case 'velocity': return !length(program.velocityMps) ? program.frame.kind === 'orbit' ? 'Make the orbit round' : `Match the velocity of ${frameName(program.frame, contacts)}`
      : `Reach ${along(program.frame, program.velocityMps, formatSpeed)}, relative to ${frameName(program.frame, contacts)}`
  }
}

/** How the Scout moves and points now, along the axes of a frame. Core uses the same axes. Nothing without the target. */
export function seenFrom(kind: FreeFlightFrame['kind'], { positionM, velocityMps, heading }: Pick<OnlineFlight, 'positionM' | 'velocityMps' | 'heading'>, target: OnlineContact | undefined, planet: Planet) {
  const there = target && coastedM(target, planet), from = target && there && { positionM: there,
    velocityMps: add(target.velocity ?? [0, 0, 0], scale(there, -planet.muM3PerS2 / length(there) ** 3 * target.ageS)) }
  const frame = frameAt(kind === 'target' ? { kind, targetId: target?.id ?? '' } : { kind }, { motion: { positionM, velocityMps } }, from, planet)
  if (!frame) return undefined
  const relative = sub(velocityMps, frame.velocityMps), inFrame = (vector: Vec3) => frame.axes.map(axis => dot(axis, vector)) as unknown as Vec3
  return { velocityMps: inFrame(relative), bow: inFrame(heading) }
}

type Place = readonly [seconds: number, x: number, y: number, z: number]
export interface FreeForecast extends Readonly<Record<'seconds' | 'energyJ' | 'reserveJ' | 'returnJ' | 'freeJ' | 'thrusterWear', number>> {
  readonly startTick: string
  /** A burn can also end at the limits of free flight. */
  readonly ended: 'done' | 'limits'
  readonly path: readonly Place[]
  readonly lap: readonly Place[]
}
/** What a pilot can start: Core's forecast, and the request that it belongs to. */
export interface FreePlan {
  readonly program: FreeFlightProgram
  readonly when?: string
  readonly forecast: FreeForecast
}
export const planOf = ({ answer, intent }: { readonly answer?: GameplayResult; readonly intent?: PlayerIntent }): FreePlan | undefined =>
  answer?.kind === 'free-forecast' && intent?.kind === 'forecast-free'
    ? { program: intent.program, ...(intent.when !== undefined && { when: intent.when }), forecast: answer as unknown as FreeForecast } : undefined

/** For this long the Scout is still about where a forecast begins. */
const freshTicks = 60 * 60

/** Why a forecast no longer tells what would happen. `queueRevision` is the queue that it was made for. */
export function outdated({ program, when, forecast: { startTick } }: FreePlan, queueRevision: string | undefined, { tick, queue, scout: { flight, scanner } }: {
  readonly tick: number; readonly queue: Queue; readonly scout: Pick<AboardScout, 'flight' | 'scanner'>
}): string | undefined {
  if (!flight) return 'the Scout has landed'
  if (queue.revision !== queueRevision) return 'the flight queue has changed'
  if (when === undefined && !startsNow(flight)) return 'the Scout follows another program'
  if ('frame' in program && program.frame.kind === 'target') {
    const { targetId } = program.frame
    if (!scanner?.contacts.some(({ id, as }) => id === targetId && as !== 'unknown')) return 'the scanner does not show the target any more'
  }
  if (tick > Number(startTick) + (when === undefined || when === 'next' ? freshTicks : 0)) return 'its start has passed'
  return undefined
}
export const startsNow = (flight: OnlineFlight | undefined) => flight?.status === 'orbit' || flight?.status === 'drifting'

/** The way that Core foresees, in the axes of the world view. Nothing is computed here. */
export function plannedPaths({ path, lap }: Pick<FreeForecast, 'path' | 'lap'>): readonly Trajectory[] {
  const places = (way: readonly Place[]) => way.map(([, x, y, z]): Vec3 => [x, y, z])
  // The lap goes on from the end of the program.
  return [{ id: 'plan', kind: 'plan', positionsM: places(path) }, { id: 'after', kind: 'after', positionsM: places([...path.slice(-1), ...lap]) }]
}

/** The lowest and highest place of a foreseen way, above the planet's mean radius. */
export function heights(way: readonly Place[], planet: Planet) {
  const all = way.map(([, x, y, z]) => Math.hypot(x, y, z) - planet.radiusM), text = (metres: number) => formatDistance(Math.round(metres / 100) * 100)
  const [lowest, highest] = [text(Math.min(...all)), text(Math.max(...all))]
  return lowest === highest ? lowest : `${lowest} to ${highest}`
}

const ends: Readonly<Record<FreeFlightEnd, string>> = {
  done: 'Done', limits: 'Stopped at the limits of free flight', unfunded: 'Stopped without energy', 'target-lost': 'Stopped, because its target was lost',
  'not-reached': 'Stopped, because it took too long', cancelled: 'Stopped by you',
}
export const endText = (why: FreeFlightEnd) => ends[why]

/** Why Core does not start a program. */
export function refusalText({ reason, contactId }: FreeFlightHold, contacts: Contacts): string {
  const [lowest, highest] = [FREE_FLIGHT.lowestM, FREE_FLIGHT.highestM].map(formatDistance)
  switch (reason) {
    case 'busy': return 'The Scout cannot fly freely now. It has to be in orbit, without another flight program, away from every port and without stabilizers on its hull.'
    case 'outside-limits': return `The orbit is not between ${lowest} and ${highest} any more. Return to the default orbit first.`
    case 'unreachable': return `This program would not get there in time, or it would leave the heights between ${lowest} and ${highest}.`
    case 'no-target': return 'The scanner does not show this target now, or the target flies on a program of its own.'
    case 'no-way-back': return 'The energy or the thrusters do not last for this program and the way back to the default orbit.'
    case 'queue-unreachable': return 'A program that comes before it would not end as planned, so nobody can tell where this one starts.'
    case 'in-the-way': return `This way comes within ${formatDistance(FREE_FLIGHT.clearanceM)} of ${nameOf(contacts, contactId)}.`
    case 'door-open': return 'The entry door is open.'
    default: return `The last program did not end as planned: ${ends[reason]}.`
  }
}
