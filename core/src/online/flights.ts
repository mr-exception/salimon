import type { LifecycleFrame } from '../characters/run-persistence'
import { cancelFlight, forecastFlight, readyForTakeoff, SCOUT_FLIGHT, stepFlight, type FlightStep, type FlightWorld, type ShipFlight } from '../flight/scout-flight'
import { VesperSweepUncertainError } from '../flight/vesper-flight-kernel'
import { allocatePowerTick, releaseFlight } from '../power/powerLedger'
import { THRUST_ID } from '../ship/machine-custody'
import type { ShipMachines } from '../ship/machines'
import { energyLeft, wearByEnergy } from '../ship/scout-modules'
import type { SimulationTick } from '../simulation/scheduler'
import { length } from '../world/vector'
import type { LandedShip, LiveFlight, Machines, OnlineState } from './region-state'

type Epoch = SimulationTick['epoch']
export type FlightKind = 'takeoff' | 'landing'

const noGeneration = { maxWatts: 0, availableQ: 0 }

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

/** Repeat what thrust used and gave back while an outcome settled, on the machines that the outcome holds. */
export function repay(machines: ShipMachines, { quanta, released }: OnlineState['thrust'][string]): ShipMachines {
  const paid = quanta ? pay(machines, quanta) : machines
  if (!paid) throw Error('Settled machines cannot pay for thrust that was already used')
  return released ? release(paid) : paid
}

/** A ship that hit the ground too fast. Its destruction is due and settles next. */
export const crashed = ({ flight }: LandedShip) => flight?.down !== undefined && flight.down.speedMps > SCOUT_FLIGHT.safeContactMps

/** What the snapshot says about a ship that is away from its site. */
export const flightStatus = ({ program, orbiting, down }: LiveFlight) =>
  down ? 'down' as const : program ? program.kind : orbiting ? 'orbit' as const : 'drifting' as const

/** Fly ships on the universe clock with the shared kernel and the energy set aside for them. */
export function openFlights(kernel: FlightWorld['kernel'] & { readonly frameId: string; readonly referenceEpoch: Epoch }, muM3PerS2: number) {
  const { referenceEpoch: reference, frameId } = kernel
  const world: FlightWorld = { kernel, frameId, muM3PerS2 }
  const secondsAt = ({ day, nanos }: Epoch) => (day - reference.day) * 86_400 + (nanos - reference.nanos) * 1e-9

  function advance(flight: ShipFlight, ticks: number, fund: (quanta: number) => boolean): FlightStep {
    try { return stepFlight(flight, world, ticks, fund) } catch (error) {
      // The terrain sweep gives up only on a grazing pass within its error bound of the ground.
      if (!(error instanceof VesperSweepUncertainError)) throw error
      return { kind: 'contact', flight, speedMps: length(flight.motion.velocityMps) }
    }
  }

  /** Fly one ship up to a tick. Afterwards it is still away, back on its site, or down somewhere else. */
  function fly(ship: LandedShip, machines: ShipMachines, { tick, epoch }: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep = 1) {
    let { flight, ...landed } = ship
    let quanta = 0, released = false
    let left = flight && !flight.down ? Number(BigInt(tick) - BigInt(flight.tick)) : 0
    const fund = (needed: number) => {
      const paid = pay(machines, needed)
      if (!paid) return false
      machines = paid
      quanta += needed
      return true
    }
    while (flight && left > 0) {
      const ticks = Math.min(left, flight.program ? 1 : ticksPerStep)
      left -= ticks
      const step = advance(flight, ticks, fund)
      // The universe clock is exact. Adding up steps would drift from it.
      const motion = { ...step.flight.motion, epochS: secondsAt(epoch) - left / 60 }
      if (!step.flight.program && flight.program) {
        machines = release(machines)
        released = true
      }
      const reached = String(BigInt(tick) - BigInt(left))
      if (step.kind === 'landed') {
        machines = release(machines)
        released = true
        flight = undefined
      } else if (step.kind === 'contact') {
        machines = release(machines)
        released = true
        const { program, orbiting, ...rest } = step.flight
        flight = { ...rest, motion: { ...motion, velocityMps: [0, 0, 0] }, tick: reached, down: { speedMps: step.speedMps } }
        break
      } else flight = { ...step.flight, motion, tick: reached }
    }
    return { ship: flight ? { ...landed, flight } : landed, machines, quanta, released }
  }

  function flyAll(state: OnlineState, at: Pick<SimulationTick, 'tick' | 'epoch'>, ticksPerStep?: number): OnlineState {
    let { ships, machines, thrust } = state
    for (const [shipId, ship] of Object.entries(ships)) {
      if (!ship.flight || ship.flight.down) continue
      const live = machines[shipId]
      if (!live) throw Error('Flying ship has no machines')
      const flown = fly(ship, live.machines, at, ticksPerStep)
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
    /** One live tick for every ship away from its site. */
    step: (state: OnlineState, tick: SimulationTick) => flyAll(state, tick),
    /** Physical flight continues while Core is down. Only a program under thrust needs every tick. */
    recover: (state: OnlineState, through: SimulationTick) => ({ ...flyAll(state, through, 60), thrust: {} }),

    /** The flight that a program would start from here, or null when the ship is in no state for it. */
    prepare(ship: LandedShip, kind: FlightKind, goodsKg: number, { tick, epoch }: { readonly tick: string; readonly epoch: Epoch }): LiveFlight | null {
      const { flight, frame } = ship
      if (kind === 'takeoff') return flight ? null :
        { ...readyForTakeoff(frame.position as LifecycleFrame['position'] & [number, number, number], world, SCOUT_FLIGHT.dryMassKg + goodsKg, secondsAt(epoch)), tick }
      return flight?.orbiting && !flight.program ? { ...flight, program: { kind: 'landing' } } : null
    },
    /** The same ship without its program, or null when it has none or needs it to stay whole. */
    cancel(flight: LiveFlight): LiveFlight | null {
      const free = cancelFlight(flight, world)
      return free && { ...free, tick: flight.tick }
    },
    forecast: (flight: ShipFlight) => forecastFlight(flight, world, () => new Promise(resolve => setImmediate(resolve))),
  }
}
