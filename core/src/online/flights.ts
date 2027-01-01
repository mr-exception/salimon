import type { LifecycleFrame } from '../characters/run-persistence'
import { flyAhead, forecastFree, freeStepTicks, stepFree, waitAhead, withinLimits, type FreeFlight, type FreeProgram, type FreeRefusal, type FreeStep } from '../flight/free-flight'
import { atPort, centreOf, coasting, forecastMeeting, inPlace, isRound, join, meetingStepTicks, stepMeeting, usualAft, type Course, type MeetingFlight, type MeetingProgram } from '../flight/meeting'
import { cancelFlight, forecastFlight, inOrbit, readyForLanding, readyForTakeoff, SCOUT_FLIGHT, stepFlight, ticksWithoutThrust, type FlightStep, type FlightWorld, type ShipFlight } from '../flight/scout-flight'
import { spinOn, type Turning } from '../flight/spin'
import { dockedAt, stationNeighbour } from '../flight/station-port'
import { coaster, type Bystander } from '../flight/traffic'
import { VesperSweepUncertainError } from '../flight/vesper-flight-kernel'
import type { MeetingRefusal } from '../gameplay-network/protocol'
import { allocatePowerTick, releaseFlight } from '../power/powerLedger'
import { THRUST_ID } from '../ship/machine-custody'
import type { ShipMachines } from '../ship/machines'
import { energyLeft, wearByEnergy } from '../ship/scout-modules'
import type { SimulationTick } from '../simulation/scheduler'
import type { Station } from '../world/station'
import { length, type Vec3 } from '../world/vector'
import { siteFrame } from './walking'
import { autopilotOf, finish } from './autopilot'
import { hullsOf, withHulls, type LandedShip, type LiveFlight, type OnlineState } from './region-state'

type Epoch = SimulationTick['epoch']
export type FlightKind = 'takeoff' | 'landing'
type Ships = OnlineState['ships']

const pause = () => new Promise(resolve => setImmediate(resolve))
const noGeneration = { maxWatts: 0, availableQ: 0 }

/** Thrust that the energy set aside and the thrusters can still give. */
const thrustLeft = ({ power, modules }: ShipMachines) =>
  Math.min(power.reservations.find(({ consumerId }) => consumerId === THRUST_ID)?.remainingQ ?? 0, energyLeft(modules, 'thruster'))

/** Pay for thrust from the energy set aside for it and wear the thrusters by it. Null means that either is used up. */
function pay(machines: ShipMachines, quanta: number): ShipMachines | null {
  const { power, modules } = machines
  if (energyLeft(modules, 'thruster') < quanta) return null
  const { state, spentQ } = allocatePowerTick(power, power.revision,
    [{ consumerId: THRUST_ID, eligibility: 'flight', priority: 0, watts: quanta, shortage: 'pause' }], noGeneration)
  return spentQ === quanta ? { ...machines, power: state, modules: wearByEnergy(modules, 'thruster', quanta) } : null
}
function release(machines: ShipMachines): ShipMachines {
  const released = releaseFlight(machines.power, machines.power.revision, THRUST_ID)
  return released.kind === 'accepted' ? { ...machines, power: released.state } : machines
}

/** Take what thrust used from a ship's machines, and give the rest back once its program ended. */
export function repay(machines: ShipMachines, { quanta, released }: OnlineState['thrust'][string]): ShipMachines {
  const paid = quanta ? pay(machines, quanta) : machines
  if (!paid) throw Error('Machines cannot pay for thrust that was already used')
  return released ? release(paid) : paid
}

/** A ship that hit the ground too fast. Its destruction is due and settles next. */
export const crashed = ({ flight }: LandedShip) => flight?.down !== undefined && flight.down.speedMps > SCOUT_FLIGHT.safeContactMps

/** What the snapshot says about a ship that is away from its site. */
export const flightStatus = ({ program, orbiting, down, docked, moored }: LiveFlight) =>
  down ? 'down' as const : docked !== undefined || moored ? 'docked' as const : program ? meets(program) && program.kind === 'meeting' && program.stage === 'hold' ? 'holding' as const : program.kind
    : orbiting ? 'orbit' as const : 'drifting' as const

const freeKinds: readonly string[] = ['orient', 'burn', 'coast', 'velocity', 'capture'] satisfies FreeProgram['kind'][]
const flies = (program: LiveFlight['program']): program is FreeProgram => !!program && freeKinds.includes(program.kind)
const meets = (program: LiveFlight['program']): program is MeetingProgram => !!program && program.kind !== 'takeoff' && program.kind !== 'landing' && !flies(program)
/** What a program flies to. */
const aimOf = (program: LiveFlight['program']) => meets(program) && 'targetId' in program ? program : undefined
/** The station's port that a ship holds, from the start of its way there until it is gone again. */
export const stationPort = ({ moored, program }: LiveFlight) => moored?.port ?? aimOf(program)?.port
/** Held at another ship or at a station. */
const isDocked = ({ docked, moored }: LiveFlight) => docked !== undefined || moored !== undefined
/** The program that flies a ship by itself, or none beside another ship. */
const alone = ({ program, ...flight }: LiveFlight): ShipFlight => ({ ...flight, ...(program && !meets(program) && !flies(program) && { program }) })
const beside = ({ program, ...flight }: LiveFlight, start?: MeetingProgram): MeetingFlight =>
  ({ ...flight, aft: flight.aft ?? usualAft(flight.heading), ...(start ? { program: start } : meets(program) && { program }) })
const freely = ({ program, ...flight }: LiveFlight): FreeFlight => ({ ...flight, aft: flight.aft ?? usualAft(flight.heading), ...(flies(program) && { program }) })

/** A ship that others can meet: it circles the planet alone and follows no program. */
const meetable = (ship: LandedShip | undefined) => ship?.flight?.orbiting && !ship.flight.program && !ship.flight.down && !isDocked(ship.flight) ? ship.flight : undefined
/** What a free program names as its target. */
const markOf = (program: LiveFlight['program']) => flies(program) && 'frame' in program && program.frame.kind === 'target' ? program.frame.targetId : undefined
/** A ship or wreck whose way is known, because nothing pushes it. */
const drifting = (ship: LandedShip | undefined) => ship?.flight && !ship.flight.down && (!ship.flight.program || ship.flight.program.kind === 'coast') ? ship.flight : undefined
/** Whether a ship lets another one come to its port. Ports of ships only fit while neither of them turns. */
const welcomes = ({ docking, flight }: LandedShip) => docking === 'allowed' && !flight?.spin

interface FreeStart {
  readonly ships?: Ships
  readonly known?: readonly string[]
  readonly id?: string
  readonly when?: 'next' | string
}

/** Fly ships on the universe clock with the shared kernel and the energy set aside for them. */
export function openFlights(kernel: FlightWorld['kernel'] & { readonly frameId: string; readonly referenceEpoch: Epoch }, muM3PerS2: number, station: Station | null) {
  const { referenceEpoch: reference, frameId } = kernel
  const world: FlightWorld = { kernel, frameId, muM3PerS2 }
  const secondsAt = ({ day, nanos }: Epoch) => (day - reference.day) * 86_400 + (nanos - reference.nanos) * 1e-9

  const isStation = (id: string | undefined): id is string => station !== null && id === station.id
  /** The station's motion is published, so its port is known at any time. Nothing holds a port where no station is. */
  const portAt = (port: string | undefined, epochS: number) => stationNeighbour(station!, port!, epochS)
  const approach = (port: string | undefined, epochS: number): Course =>
    ({ now: portAt(port, epochS), after: ticks => approach(port, epochS + ticks / 60) })
  /** A ship at a port of the station, moving with it. */
  function mooredAt({ motion, program, spin, ...flight }: LiveFlight, port: string, { tick, epochS }: { readonly tick: string; readonly epochS: number }): LiveFlight {
    const { positionM, velocityMps, ...hull } = dockedAt(station!, port, epochS)
    return { ...flight, ...hull, tick, orbiting: true, moored: { stationId: station!.id, port }, motion: { ...motion, epochS, positionM, velocityMps } }
  }

  type Step = { readonly kind: FlightStep['kind']; readonly flight: LiveFlight; readonly speedMps?: number; readonly ended?: FreeStep['ended'] }
  function advance(flight: LiveFlight, step: () => Pick<Step, 'kind' | 'speedMps' | 'ended'> & { readonly flight: ShipFlight | MeetingFlight | FreeFlight }): Step {
    try {
      const next = step()
      return { ...next, flight: { ...next.flight, tick: flight.tick } }
    } catch (error) {
      // The terrain sweep gives up only on a grazing pass within its error bound of the ground.
      if (!(error instanceof VesperSweepUncertainError)) throw error
      return { kind: 'contact', flight, speedMps: length(flight.motion.velocityMps) }
    }
  }

  /** The ship that a program meets or aims at, as it coasts from tick to tick. */
  function track(ships: Ships, program: LiveFlight['program']) {
    const aim = aimOf(program), other = aim && aim.port === undefined ? ships[aim.targetId] : undefined, mark = markOf(program)
    let target = mark === undefined ? meetable(other) : drifting(ships[mark])
    return {
      /** What a free program aims at, at the time that the ship itself has reached. */
      markAt: (epochS: number) => isStation(mark) ? station!.poseAt(epochS) : target?.motion,
      /** Its owner no longer lets the ship come to the port. */
      closed: aim?.port === undefined && !(other && welcomes(other)),
      get target() { return target },
      /** Ticks that it is ahead of a tick. It coasts there first when it is behind. */
      lead(tick: bigint) {
        for (let behind; target && (behind = Number(tick - BigInt(target.tick))) > 0;) {
          const ticks = Math.min(behind, 60), { tick: from } = target
          const next = stepFlight(alone(target), world, ticks, () => false)
          target = next.kind === 'flying' ? { ...target, motion: next.flight.motion, tick: String(BigInt(from) + BigInt(ticks)) } : undefined
        }
        return target ? Number(BigInt(target.tick) - tick) : 0
      },
      /** What the program flies to, at the time that the ship itself has reached. */
      now: (epochS: number) => aim?.port !== undefined ? portAt(aim.port, epochS) : target && beside(target),
    }
  }

  /** Fly one ship up to a tick. Afterwards it is still away, back on its site, or down somewhere else. */
  function fly(ship: LandedShip, machines: ShipMachines | undefined, ships: Ships, { tick, epoch }: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep = 1) {
    let { flight, ...landed } = ship
    let quanta = 0, released = false
    let left = flight && !flight.down ? Number(BigInt(tick) - BigInt(flight.tick)) : 0
    // Wear is exact arithmetic, so a long recovery settles all of its thrust at once.
    const affordable = flight?.program && machines ? thrustLeft(machines) : 0
    const fund = (needed: number) => {
      if (needed > affordable - quanta) return false
      quanta += needed
      return true
    }
    const other = track(ships, flight?.program)
    let port: { readonly me: LiveFlight; readonly target: LiveFlight } | undefined
    while (flight && left > 0) {
      if (flight.program?.kind === 'docking' && other.closed) flight = { ...flight, program: { ...flight.program, kind: 'undocking' } }
      const now: LiveFlight = flight, { program } = now, spentQ = quanta
      let ticks: number, step: Step
      if (meets(program)) {
        // Ships that this outcome or checkpoint left at different ticks wait for each other without thrust.
        const lead = other.lead(BigInt(now.tick))
        ticks = Math.min(left, lead || Infinity, ticksPerStep === 1 ? 1 : meetingStepTicks(program))
        step = advance(now, () => {
          if (!lead) return stepMeeting(beside(now), other.now(now.motion.epochS), world, ticks, fund)
          const coasted = stepFlight(alone(now), world, ticks, fund)
          return { ...coasted, flight: { ...coasted.flight, program } as MeetingFlight }
        })
      } else if (flies(program)) {
        const free = freely(now), lead = other.lead(BigInt(now.tick))
        ticks = Math.min(left, lead || Infinity, ticksPerStep === 1 ? 1 : freeStepTicks(free))
        step = advance(now, () => {
          if (!lead) return stepFree(free, other.markAt(now.motion.epochS), world, ticks, fund)
          const coasted = stepFree({ ...free, program: undefined }, undefined, world, ticks, fund)
          return { ...coasted, flight: { ...coasted.flight, program } }
        })
      } else {
        ticks = Math.min(left, ticksWithoutThrust(alone(now), world, ticksPerStep))
        step = advance(now, () => stepFlight(alone(now), world, ticks, fund))
        // Nothing slows a turn in space.
        if (now.spin && step.kind === 'flying') step = { ...step, flight: { ...step.flight, ...spinOn(now as Turning, now.motion.massKg, ticks / 60) } }
      }
      left -= ticks
      // The universe clock is exact. Adding up steps would drift from it.
      const motion = { ...step.flight.motion, epochS: secondsAt(epoch) - left / 60 }
      if (!step.flight.program && flight.program) released = true
      const reached = String(BigInt(tick) - BigInt(left))
      if (now.run && flies(program)) {
        const { run: _, ...going } = step.flight, run = { ...now.run, usedQ: now.run.usedQ + quanta - spentQ }
        step = { ...step, flight: step.ended || step.kind === 'contact' ? going : { ...going, run } }
        // What it still had to do, at the moment when it ended.
        if (step.ended) landed = finish(landed, program, run, step.ended, reached)
      }
      if (step.kind === 'landed') {
        released = true
        // The ship stands on the site that it was sent to.
        if (flight.site) landed = { ...landed, frame: siteFrame(landed.frame, flight.site) }
        flight = undefined
      } else if (step.kind === 'contact') {
        released = true
        const { program, orbiting, site, spin, ...rest } = step.flight as LiveFlight
        // A ship that comes down elsewhere no longer holds the site that it was sent to.
        flight = { ...rest, motion: { ...motion, velocityMps: [0, 0, 0] }, tick: reached, down: { speedMps: step.speedMps ?? length(step.flight.motion.velocityMps) } }
        break
      } else {
        flight = { ...step.flight, motion, tick: reached }
        const stationPort: string | undefined = flight.program?.kind === 'docking' ? flight.program.port : undefined
        if (stationPort !== undefined && atPort(beside(flight), portAt(stationPort, motion.epochS))) {
          released = true
          flight = mooredAt(flight, stationPort, { tick, epochS: secondsAt(epoch) })
          break
        }
        if (flight.program?.kind === 'docking' && stationPort === undefined && !other.lead(BigInt(reached)) && other.target && atPort(beside(flight), beside(other.target))) {
          released = true
          port = { me: flight, target: other.target }
          break
        }
      }
    }
    return { ship: flight ? { ...landed, flight } : landed, port, machines: machines && repay(machines, { quanta, released }), quanta, released }
  }

  /** Drift with two docked ships as one body up to a tick. */
  function drift(ships: Ships, [one, two]: readonly [string, string], { tick, epoch }: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep = 1): Ships {
    let a = beside(ships[one]!.flight!) as LiveFlight & MeetingFlight, b = beside(ships[two]!.flight!) as LiveFlight & MeetingFlight
    for (let left; (left = Number(BigInt(tick) - BigInt(a.tick))) > 0;) {
      const ticks = Math.min(left, ticksPerStep)
      const step = stepFlight({ ...alone(a), motion: centreOf(a, b) }, world, ticks, () => false)
      if (step.kind !== 'flying') throw Error('Docked ships left their orbit')
      const now = { tick: String(BigInt(tick) - BigInt(left - ticks)) }
      const [first, second] = join(a, b, { ...step.flight.motion, epochS: secondsAt(epoch) - (left - ticks) / 60 })
      a = { ...first, ...now }
      b = { ...second, ...now }
    }
    return { ...ships, [one]: { ...ships[one]!, flight: a }, [two]: { ...ships[two]!, flight: b } }
  }

  function flyAll(state: OnlineState, at: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep?: number): OnlineState {
    let { machines, thrust } = state
    const before = hullsOf(state)
    let ships = before
    const ports: (readonly [shipId: string, port: { readonly me: LiveFlight; readonly target: LiveFlight }])[] = []
    for (const [shipId, ship] of Object.entries(ships)) {
      const { flight } = ship
      if (!flight || flight.down) continue
      if (flight.docked !== undefined) {
        // One of the two moves both.
        if (shipId < flight.docked) ships = drift(ships, [shipId, flight.docked], at, ticksPerStep)
        continue
      }
      if (flight.moored) {
        ships = { ...ships, [shipId]: { ...ship, flight: mooredAt(flight, flight.moored.port, { tick: at.tick, epochS: secondsAt(at.epoch) }) } }
        continue
      }
      const live = machines[shipId]
      if (!live && !Object.hasOwn(state.wrecks, shipId)) throw Error('Flying ship has no machines')
      // Every ship meets the others as they were before this tick, so their order never matters.
      const flown = fly(ship, live?.machines, before, at, ticksPerStep)
      ships = { ...ships, [shipId]: flown.ship }
      if (live && flown.machines && flown.machines !== live.machines) {
        machines = { ...machines, [shipId]: { ...live, machines: flown.machines } }
        const used = thrust[shipId]
        thrust = { ...thrust, [shipId]: { quanta: (used?.quanta ?? 0) + flown.quanta, released: Boolean(used?.released) || flown.released } }
      }
      if (flown.port) ports.push([shipId, flown.port])
    }
    for (const [shipId, { me: { program, ...me }, target }] of ports) {
      const targetId = (program as Extract<MeetingProgram, { kind: 'docking' }>).targetId
      const [there, here] = join(beside(target), beside(me))
      const docked = { ...ships, [shipId]: { ...ships[shipId]!, flight: { ...here, tick: me.tick, orbiting: true as const, docked: targetId } },
        [targetId]: { ...ships[targetId]!, flight: { ...there, tick: me.tick, orbiting: true as const, docked: shipId } } }
      ships = drift(docked, [targetId, shipId], at, ticksPerStep)
    }
    return { ...withHulls(state, ships), machines, thrust, epochS: secondsAt(at.epoch), ...(station && { stationM: station.poseAt(secondsAt(at.epoch)).positionM }) }
  }

  return {
    secondsAt,
    /** One live tick for every ship away from its site. */
    step: (state: OnlineState, tick: SimulationTick) => flyAll(state, tick),
    /** Physical flight continues while Core is down. Only thrust needs every tick. */
    recover: (state: OnlineState, through: SimulationTick) => ({ ...flyAll(state, through, 60), thrust: {} }),

    /** The flight that a program would start from here, or null when the ship is in no state for it.
     * A landing without a site returns to the one that the ship left. */
    prepare(ship: LandedShip, kind: FlightKind, goodsKg: number, { tick, epoch }: { readonly tick: string; readonly epoch: Epoch }, site?: Vec3): LiveFlight | null {
      const { flight, frame } = ship
      if (kind === 'takeoff') return flight ? null :
        { ...readyForTakeoff(frame.position as LifecycleFrame['position'] & [number, number, number], world, SCOUT_FLIGHT.dryMassKg + goodsKg, secondsAt(epoch)), tick }
      return flight?.orbiting && !flight.program && !flight.spin && !isDocked(flight) ? { ...readyForLanding(alone(flight), site ?? frame.position as Vec3, world), tick: flight.tick, ...(site && { site }) } : null
    },
    /** The same ship without its program, or null when it has none or needs it to stay whole. A ship between two orbits
     * first returns to a round one. */
    cancel(flight: LiveFlight): LiveFlight | null {
      if (flies(flight.program)) {
        // Wherever it stops, its orbit is safe. The hull goes on turning as it did.
        const { program, run, ...free } = flight
        return { ...free, ...(inOrbit(free.motion, world, free.plan) && { orbiting: true as const }) }
      }
      if (meets(flight.program)) {
        const { program, ...free } = flight
        if (program.kind === 'steadying') return free
        // Close to another ship the way back is part of the program.
        if (program.kind === 'undocking') return null
        if (program.kind === 'docking') return { ...free, program: { ...program, kind: 'undocking' } }
        if (isRound(free.motion, world, free.plan)) return { ...free, orbiting: true }
        return program.kind === 'settling' ? null : { ...free, program: { kind: 'settling' } }
      }
      const free = cancelFlight(alone(flight), world)
      if (!free) return null
      // Back in orbit it is free to go anywhere. A ship that settles on the site from here still keeps it.
      const { site, ...rest } = { ...free, tick: flight.tick } as LiveFlight
      return { ...rest, ...(!free.orbiting && site && { site }) }
    },
    /** The same ship after `cancel`. */
    stopped: ({ flight: before, ...ship }: LandedShip, flight: LiveFlight): LandedShip =>
      ({ ...before?.run && flies(before.program) ? finish(ship, before.program, before.run, 'cancelled', before.tick) : ship, flight }),
    /** Whether free programs can wait for their start: in an orbit, alone and on no other flight. */
    canQueue: ({ flight }: LandedShip) => !!flight && !flight.down && !isDocked(flight) && (!flight.program || flies(flight.program)),
    /** The ship as it would start a free program, and what that takes, or why it cannot. `known` names what its scanner shows.
     * With `when`, it starts after everything that the ship still has to fly, and not before that tick. */
    async free({ flight, units, autopilot }: LandedShip, program: FreeProgram, goodsKg: number, { ships = {}, known = [], id = '', when }: FreeStart = {}) {
      if (!flight || when === undefined && flight.program || flight.program && !flies(flight.program) || flight.down || isDocked(flight) || units?.length) return 'busy' as const satisfies FreeRefusal
      const massKg = SCOUT_FLIGHT.dryMassKg + goodsKg
      const others = known.flatMap((id): Bystander[] => {
        const other = ships[id]?.flight
        // The way of a ship with a program of its own is not known. It counts as if it coasted.
        return isStation(id) ? [{ id, at: epochS => station!.poseAt(epochS) }] : other && !other.down ? [coaster(id, other.motion, world)] : []
      })
      const targetOf = (program: FreeProgram) => {
        const mark = markOf(program)
        return mark === undefined || !isStation(mark) && !drifting(ships[mark]) ? undefined : others.find(({ id }) => id === mark)
      }
      const begun = (from: FreeFlight, program: FreeProgram): FreeFlight => ({ ...from, motion: { ...from.motion, massKg }, program })
      let free = freely(flight), queuedQ = 0
      if (when !== undefined) {
        // Fly everything that comes first.
        const { epochS } = flight.motion, until = async (startTick: string | undefined) => {
          const waitS = Number(BigInt(startTick ?? flight.tick) - BigInt(flight.tick)) / 60 - (free.motion.epochS - epochS)
          if (waitS > 0) free = await waitAhead(free, waitS, world, pause)
        }
        for (const { program, startTick } of [...flies(flight.program) ? [{ program: flight.program, startTick: undefined }] : [], ...autopilotOf({ autopilot }).entries]) {
          await until(startTick)
          const running = program === flight.program, flown = await flyAhead(running ? free : begun(free, program), world, pause, targetOf(program))
          if (flown?.ended !== 'done') return 'queue-unreachable' as const satisfies FreeRefusal
          free = flown.flight
          // A running program has its own energy.
          if (!running) queuedQ += flown.thrustQ
        }
        await until(when === 'next' ? undefined : when)
      }
      const ready = begun(free, program)
      if (program.kind !== 'capture' && !withinLimits(ready.motion, world, ready.plan)) return 'outside-limits' as const satisfies FreeRefusal
      const target = targetOf(program)
      if (markOf(program) !== undefined && !target) return 'no-target' as const satisfies FreeRefusal
      const forecast = await forecastFree(ready, world, pause, { target, others })
      if (typeof forecast === 'string' || 'inTheWay' in forecast) return forecast
      const tick = String(BigInt(flight.tick) + BigInt(Math.round((ready.motion.epochS - flight.motion.epochS) * 60)))
      return { flight: { ...ready, tick, run: { id, asked: program, startTick: tick, usedQ: 0 } } satisfies LiveFlight, forecast, queuedQ }
    },
    /** The flight to another ship or to a free port of the station, or why nobody can meet it now. */
    meet({ flight, shipId }: LandedShip, targetId: string | undefined, ships: Ships): LiveFlight | MeetingRefusal {
      if (!flight?.orbiting || flight.program || flight.spin || isDocked(flight)) throw Error('A meeting starts from a verified orbit')
      if (isStation(targetId)) {
        const port = station!.ports.find(({ id }) => !Object.values(ships).some(({ flight }) => flight && stationPort(flight) === id))
        return port ? { ...beside(flight, { kind: 'meeting', targetId, port: port.id, stage: 'wait' }), tick: flight.tick } : 'occupied'
      }
      if (targetId !== undefined && targetId !== shipId && ships[targetId]?.flight && isDocked(ships[targetId]!.flight!)) return 'occupied'
      if (targetId === undefined || targetId === shipId || !meetable(ships[targetId])) return 'unavailable'
      // Two ships would wait at the same place.
      if (Object.values(ships).some(({ flight: other }) => aimOf(other?.program)?.targetId === targetId)) {
        return 'occupied'
      }
      return { ...beside(flight, { kind: 'meeting', targetId, stage: 'wait' }), tick: flight.tick }
    },
    /** The last metres from the waiting place to the port, or why the other owner keeps it closed. */
    dock({ flight }: LandedShip, ships: Ships): LiveFlight | MeetingRefusal {
      const program = flight?.program
      if (flight && program?.kind === 'meeting' && program.port !== undefined && inPlace(beside(flight), portAt(program.port, flight.motion.epochS))) {
        return { ...flight, program: { ...program, kind: 'docking', stage: 'around' } }
      }
      const target = program?.kind === 'meeting' ? ships[program.targetId] : undefined
      if (!flight || !target || !meetable(target) || !inPlace(beside(flight), beside(target.flight!))) throw Error('Docking starts from the waiting place')
      return target.flight!.spin ? 'turning' : welcomes(target) ? { ...flight, program: { kind: 'docking', targetId: target.shipId, stage: 'around' } } : 'not-allowed'
    },
    /** A docked ship as it backs off to its waiting place, and the other ship when it leaves one. */
    undock(ship: LandedShip, ships: Ships, wreck = false): readonly [LiveFlight, LandedShip?] {
      if (ship.flight?.moored) {
        if (ship.door !== 'closed') throw Error('The entry door has to be closed')
        const { moored: { stationId: targetId, port }, ...flight } = ship.flight
        return [{ ...flight, program: { kind: 'undocking', targetId, port } }]
      }
      const targetId = ship.flight?.docked, other = targetId === undefined ? undefined : ships[targetId]
      if (!other?.flight || targetId === undefined) throw Error('This ship is not docked')
      // The opening of a wreck has no door. Only the one of this ship has to hold.
      if (ship.door !== 'closed' || !wreck && other.door !== 'closed') throw Error('Both entry doors have to be closed')
      const { docked, ...flight } = ship.flight!, { docked: _, ...freed } = other.flight
      return [{ ...flight, program: { kind: 'undocking', targetId } }, { ...other, flight: freed }]
    },
    /** The same ship as it stops its own turn. */
    steady({ flight }: LandedShip): LiveFlight {
      if (!flight?.orbiting || !flight.spin || flight.program || isDocked(flight)) throw Error('Only a ship that turns freely in orbit can stop turning')
      return { ...flight, program: { kind: 'steadying' } }
    },
    forecast(flight: LiveFlight, ships: Ships) {
      const { program } = flight
      if (!meets(program)) return forecastFlight(alone(flight), world, pause)
      const aim = aimOf(program)
      if (aim?.port !== undefined) return forecastMeeting(beside(flight), approach(aim.port, flight.motion.epochS), world, pause)
      const target = aim && meetable(ships[aim.targetId])
      return target || program.kind === 'steadying' ? forecastMeeting(beside(flight), target && coasting({ ...alone(target), aft: beside(target).aft }, world), world, pause) : null
    },
  }
}
