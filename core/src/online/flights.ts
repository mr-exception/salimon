import type { LifecycleFrame } from '../characters/run-persistence'
import { forecastMeeting, isRound, meetingStepTicks, stepMeeting, usualAft, type MeetingFlight, type MeetingProgram } from '../flight/meeting'
import { cancelFlight, forecastFlight, readyForLanding, readyForTakeoff, SCOUT_FLIGHT, stepFlight, ticksWithoutThrust, type FlightStep, type FlightWorld, type ShipFlight } from '../flight/scout-flight'
import { VesperSweepUncertainError } from '../flight/vesper-flight-kernel'
import type { MeetingRefusal } from '../gameplay-network/protocol'
import { allocatePowerTick, releaseFlight } from '../power/powerLedger'
import { THRUST_ID } from '../ship/machine-custody'
import type { ShipMachines } from '../ship/machines'
import { energyLeft, wearByEnergy } from '../ship/scout-modules'
import type { SimulationTick } from '../simulation/scheduler'
import { length, type Vec3 } from '../world/vector'
import { siteFrame } from './walking'
import type { LandedShip, LiveFlight, Machines, OnlineState } from './region-state'

type Epoch = SimulationTick['epoch']
export type FlightKind = 'takeoff' | 'landing'
type Ships = OnlineState['ships']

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
export const flightStatus = ({ program, orbiting, down }: LiveFlight) =>
  down ? 'down' as const : program ? meets(program) && program.kind === 'meeting' && program.stage === 'hold' ? 'holding' as const : program.kind
    : orbiting ? 'orbit' as const : 'drifting' as const

const meets = (program: LiveFlight['program']): program is MeetingProgram => !!program && program.kind !== 'takeoff' && program.kind !== 'landing'
/** The program that flies a ship by itself, or none beside another ship. */
const alone = ({ program, ...flight }: LiveFlight): ShipFlight => ({ ...flight, ...(program && !meets(program) && { program }) })
const beside = ({ program, ...flight }: LiveFlight, start?: MeetingProgram): MeetingFlight =>
  ({ ...flight, aft: flight.aft ?? usualAft(flight.heading), ...(start ? { program: start } : meets(program) && { program }) })

/** A ship that others can meet: it circles the planet and follows no program. */
const meetable = (ship: LandedShip | undefined) => ship?.flight?.orbiting && !ship.flight.program && !ship.flight.down ? ship.flight : undefined

/** Fly ships on the universe clock with the shared kernel and the energy set aside for them. */
export function openFlights(kernel: FlightWorld['kernel'] & { readonly frameId: string; readonly referenceEpoch: Epoch }, muM3PerS2: number) {
  const { referenceEpoch: reference, frameId } = kernel
  const world: FlightWorld = { kernel, frameId, muM3PerS2 }
  const secondsAt = ({ day, nanos }: Epoch) => (day - reference.day) * 86_400 + (nanos - reference.nanos) * 1e-9

  type Step = { readonly kind: FlightStep['kind']; readonly flight: LiveFlight; readonly speedMps?: number }
  function advance(flight: LiveFlight, step: () => Pick<Step, 'kind' | 'speedMps'> & { readonly flight: ShipFlight | MeetingFlight }): Step {
    try {
      const next = step()
      return { ...next, flight: { ...next.flight, tick: flight.tick } }
    } catch (error) {
      // The terrain sweep gives up only on a grazing pass within its error bound of the ground.
      if (!(error instanceof VesperSweepUncertainError)) throw error
      return { kind: 'contact', flight, speedMps: length(flight.motion.velocityMps) }
    }
  }

  /** The ship that a program meets, as it coasts from tick to tick. */
  function track(ships: Ships, program: LiveFlight['program']) {
    let target = meets(program) && program.kind !== 'settling' ? meetable(ships[program.targetId]) : undefined
    return {
      /** Ticks that it is ahead of a tick. It coasts there first when it is behind. */
      lead(tick: bigint) {
        for (let behind; target && (behind = Number(tick - BigInt(target.tick))) > 0;) {
          const ticks = Math.min(behind, 60), { tick: from } = target
          const next = stepFlight(alone(target), world, ticks, () => false)
          target = next.kind === 'flying' ? { ...target, motion: next.flight.motion, tick: String(BigInt(from) + BigInt(ticks)) } : undefined
        }
        return target ? Number(BigInt(target.tick) - tick) : 0
      },
      now: () => target && beside(target),
    }
  }

  /** Fly one ship up to a tick. Afterwards it is still away, back on its site, or down somewhere else. */
  function fly(ship: LandedShip, machines: ShipMachines, ships: Ships, { tick, epoch }: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep = 1) {
    let { flight, ...landed } = ship
    let quanta = 0, released = false
    let left = flight && !flight.down ? Number(BigInt(tick) - BigInt(flight.tick)) : 0
    // Wear is exact arithmetic, so a long recovery settles all of its thrust at once.
    const affordable = flight?.program ? thrustLeft(machines) : 0
    const fund = (needed: number) => {
      if (needed > affordable - quanta) return false
      quanta += needed
      return true
    }
    const other = track(ships, flight?.program)
    while (flight && left > 0) {
      const now: LiveFlight = flight, { program } = now
      let ticks: number, step: Step
      if (meets(program)) {
        // Ships that this outcome or checkpoint left at different ticks wait for each other without thrust.
        const lead = other.lead(BigInt(now.tick))
        ticks = Math.min(left, lead || Infinity, ticksPerStep === 1 ? 1 : meetingStepTicks(program))
        step = advance(now, () => {
          if (!lead) return stepMeeting(beside(now), other.now(), world, ticks, fund)
          const coasted = stepFlight(alone(now), world, ticks, fund)
          return { ...coasted, flight: { ...coasted.flight, program } as MeetingFlight }
        })
      } else {
        ticks = Math.min(left, ticksWithoutThrust(alone(now), world, ticksPerStep))
        step = advance(now, () => stepFlight(alone(now), world, ticks, fund))
      }
      left -= ticks
      // The universe clock is exact. Adding up steps would drift from it.
      const motion = { ...step.flight.motion, epochS: secondsAt(epoch) - left / 60 }
      if (!step.flight.program && flight.program) released = true
      const reached = String(BigInt(tick) - BigInt(left))
      if (step.kind === 'landed') {
        released = true
        // The ship stands on the site that it was sent to.
        if (flight.site) landed = { ...landed, frame: siteFrame(landed.frame, flight.site) }
        flight = undefined
      } else if (step.kind === 'contact') {
        released = true
        const { program, orbiting, site, ...rest } = step.flight
        // A ship that comes down elsewhere no longer holds the site that it was sent to.
        flight = { ...rest, motion: { ...motion, velocityMps: [0, 0, 0] }, tick: reached, down: { speedMps: step.speedMps ?? length(step.flight.motion.velocityMps) } }
        break
      } else flight = { ...step.flight, motion, tick: reached }
    }
    return { ship: flight ? { ...landed, flight } : landed, machines: repay(machines, { quanta, released }), quanta, released }
  }

  function flyAll(state: OnlineState, at: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep?: number): OnlineState {
    let { ships, machines, thrust } = state
    for (const [shipId, ship] of Object.entries(ships)) {
      if (!ship.flight || ship.flight.down) continue
      const live = machines[shipId]
      if (!live) throw Error('Flying ship has no machines')
      // Every ship meets the others as they were before this tick, so their order never matters.
      const flown = fly(ship, live.machines, state.ships, at, ticksPerStep)
      ships = { ...ships, [shipId]: flown.ship }
      if (flown.machines !== live.machines) {
        machines = { ...machines, [shipId]: { ...live, machines: flown.machines } }
        const before = thrust[shipId]
        thrust = { ...thrust, [shipId]: { quanta: (before?.quanta ?? 0) + flown.quanta, released: Boolean(before?.released) || flown.released } }
      }
    }
    return { ...state, ships, machines, thrust }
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
      return flight?.orbiting && !flight.program ? { ...readyForLanding(alone(flight), site ?? frame.position as Vec3, world), tick: flight.tick, ...(site && { site }) } : null
    },
    /** The same ship without its program, or null when it has none or needs it to stay whole. A ship between two orbits
     * first returns to a round one. */
    cancel(flight: LiveFlight): LiveFlight | null {
      if (meets(flight.program)) {
        const { program, ...free } = flight
        if (isRound(free.motion, world, free.plan)) return { ...free, orbiting: true }
        return program.kind === 'settling' ? null : { ...free, program: { kind: 'settling' } }
      }
      const free = cancelFlight(alone(flight), world)
      if (!free) return null
      // Back in orbit it is free to go anywhere. A ship that settles on the site from here still keeps it.
      const { site, ...rest } = { ...free, tick: flight.tick } as LiveFlight
      return { ...rest, ...(!free.orbiting && site && { site }) }
    },
    /** The flight to another ship, or why nobody can meet it now. */
    meet({ flight, shipId }: LandedShip, targetId: string | undefined, ships: Ships): LiveFlight | MeetingRefusal {
      if (!flight?.orbiting || flight.program) throw Error('A meeting starts from a verified orbit')
      if (targetId === undefined || targetId === shipId || !meetable(ships[targetId])) return 'unavailable'
      // Two ships would wait at the same place.
      if (Object.values(ships).some(({ flight: other }) => meets(other?.program) && other.program.kind !== 'settling' && other.program.targetId === targetId)) {
        return 'occupied'
      }
      return { ...beside(flight, { kind: 'meeting', targetId, stage: 'wait' }), tick: flight.tick }
    },
    forecast(flight: LiveFlight, ships: Ships) {
      const pause = () => new Promise(resolve => setImmediate(resolve)), { program } = flight
      if (!meets(program)) return forecastFlight(alone(flight), world, pause)
      const target = program.kind === 'settling' ? undefined : meetable(ships[program.targetId])
      return target ? forecastMeeting(beside(flight), alone(target), world, pause) : null
    },
  }
}
