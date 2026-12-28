import { FREE_FLIGHT, type FreeEnd, type FreeProgram, type FreeRefusal } from '../flight/free-flight'
import type { AutopilotView, FreeFlightHold, FreeFlightProgram } from '../gameplay-network/protocol'
import type { LandedShip, LiveFlight } from './region-state'

/** The approved queue of free flight. */
export const AUTOPILOT = { mostPrograms: FREE_FLIGHT.mostQueued, farthestTicks: FREE_FLIGHT.longestAheadS * 60, outcomes: 8 } as const

/** One accepted free program. Its ID is the operation that asked for it. */
export interface QueuedProgram {
  readonly id: string
  /** The character who asked for it. It starts only while that character lives and owns the ship. */
  readonly runId: string
  /** What it aims at is a ship, wreck or station itself, not a contact. */
  readonly program: FreeProgram
  /** Not before this tick. Without one it starts as soon as the program before it is done. */
  readonly startTick?: string
}

/** Why the queue waits for its owner: how a program ended, or why the next one could not start. */
export type Hold = Exclude<FreeEnd, 'done'> | 'cancelled' | 'door-open' | FreeRefusal

export interface FlightOutcome extends Pick<QueuedProgram, 'id' | 'program'> {
  readonly why: FreeEnd | 'cancelled'
  readonly startTick: string
  readonly endTick: string
  readonly usedQ: number
}

/** The programs that a ship still has to fly, and how its last ones ended. */
export interface Autopilot {
  /** Counts every change of the queue, so that nobody changes one that they did not see. */
  readonly revision: number
  readonly entries: readonly QueuedProgram[]
  readonly held?: Hold
  readonly outcomes: readonly FlightOutcome[]
}

export type QueueEdit =
  | { readonly kind: 'add'; readonly entry: QueuedProgram }
  /** Without an ID, all of them. */
  | { readonly kind: 'drop'; readonly id?: string }
  | { readonly kind: 'hold'; readonly why: Hold }
  | { readonly kind: 'resume' }

const empty: Autopilot = { revision: 0, entries: [], outcomes: [] }
export const autopilotOf = ({ autopilot = empty }: Pick<LandedShip, 'autopilot'>) => autopilot

/** Nothing can hold an empty queue. */
function queued({ held, ...autopilot }: Autopilot, entries: Autopilot['entries'], why: Hold | undefined): Autopilot {
  return { ...autopilot, revision: autopilot.revision + 1, entries, ...(why !== undefined && entries.length && { held: why }) }
}

export function editQueue(ship: LandedShip, edit: QueueEdit): LandedShip {
  const autopilot = autopilotOf(ship), { entries, held } = autopilot
  switch (edit.kind) {
    case 'add': return { ...ship, autopilot: queued(autopilot, [...entries, edit.entry], held) }
    case 'drop': return { ...ship, autopilot: queued(autopilot, edit.id === undefined ? [] : entries.filter(({ id }) => id !== edit.id), held) }
    case 'hold': return { ...ship, autopilot: queued(autopilot, entries, edit.why) }
    case 'resume': return { ...ship, autopilot: queued(autopilot, entries, undefined) }
  }
}

/** Record how the free program of a ship ended, and what an interrupted one still had to do. Unless it is done, the rest waits for the owner. */
export function finish<Ship extends Pick<LandedShip, 'autopilot'>>(ship: Ship, left: FreeProgram, { id, asked, startTick, usedQ }: NonNullable<LiveFlight['run']>, why: FlightOutcome['why'], endTick: string): Ship {
  const autopilot = autopilotOf(ship)
  const outcomes = [...autopilot.outcomes, { id, program: why === 'done' ? asked : left, why, startTick, endTick, usedQ }].slice(-AUTOPILOT.outcomes)
  return { ...ship, autopilot: { ...queued(autopilot, autopilot.entries, why === 'done' ? autopilot.held : why), outcomes } }
}

/** A ship whose next program has to start now. A hull that something holds, or that is on the ground, starts nothing, and then the queue is held. */
export function dueProgram(ships: Readonly<Record<string, LandedShip>>, tick: string) {
  const ship = Object.values(ships).find(({ autopilot, flight }) => autopilot?.entries.length && autopilot.held === undefined && !flight?.program && !flight?.down &&
    BigInt(autopilot.entries[0]!.startTick ?? 0) <= BigInt(tick))
  return ship && { kind: 'start-queued' as const, shipId: ship.shipId, programId: ship.autopilot!.entries[0]!.id, revision: ship.autopilot!.revision }
}

/** A program as its owner sends and sees it, without what it remembers on its way. `named` turns the name of a target. */
export function programFrom(program: FreeFlightProgram, named: (targetId: string) => string): FreeProgram {
  const frame = 'frame' in program ? program.frame.kind === 'target' ? { ...program.frame, targetId: named(program.frame.targetId) } : program.frame : undefined
  switch (program.kind) {
    case 'orient': return { kind: 'orient', frame: frame!, direction: program.direction }
    case 'velocity': return { kind: 'velocity', frame: frame!, velocityMps: program.velocityMps }
    case 'burn': return { kind: 'burn', mode: program.mode, percent: program.percent, ticksLeft: program.ticks }
    case 'coast': return { kind: 'coast', ticksLeft: program.ticks }
    case 'capture': return { kind: 'capture', stage: 'transfer' }
  }
}
export function programView(program: FreeProgram, named: (subject: string) => string): FreeFlightProgram {
  const frame = 'frame' in program ? program.frame.kind === 'target' ? { kind: 'target' as const, targetId: named(program.frame.targetId) } : program.frame : undefined
  switch (program.kind) {
    case 'orient': return { kind: 'orient', frame: frame!, direction: program.direction }
    case 'velocity': return { kind: 'velocity', frame: frame!, velocityMps: program.velocityMps }
    case 'burn': return { kind: 'burn', mode: program.mode, percent: program.percent, ticks: program.ticksLeft }
    case 'coast': return { kind: 'coast', ticks: program.ticksLeft }
    case 'capture': return { kind: 'capture' }
  }
}

export const holdView = (why: Hold, named: (subject: string) => string): FreeFlightHold => typeof why === 'string' ? { reason: why } : { reason: 'in-the-way', contactId: named(why.inTheWay) }

/** What the owner sees of the free flight of a ship. */
export function autopilotView(ship: LandedShip, named: (subject: string) => string): AutopilotView {
  const { revision, entries, held, outcomes } = autopilotOf(ship), { program, run } = ship.flight ?? {}
  return { revision: String(revision),
    ...(run && program && { active: { id: run.id, program: programView(program as FreeProgram, named), startTick: run.startTick, usedJ: Math.ceil(run.usedQ / 60) } }),
    queue: entries.map(({ id, program, startTick }) => ({ id, program: programView(program, named), ...(startTick !== undefined && { startTick }) })),
    ...(held !== undefined && { held: holdView(held, named) }),
    outcomes: outcomes.map(({ id, program, why, startTick, endTick, usedQ }) => ({ id, program: programView(program, named), why, startTick, endTick, usedJ: Math.ceil(usedQ / 60) })) }
}
