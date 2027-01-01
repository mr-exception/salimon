import { decode, number } from '../crafting/exact'
import type { LifecycleFrame } from '../characters/run-persistence'
import type { ShipMachines } from '../ship/machines'
import { METER, type SurvivalState } from '../survival/survival'
import { flightStatus } from './flights'
import type { OnlineState } from './region-state'

type Exposure = { readonly radiation: string; readonly poison: string }

/** The condition of a character. `hunger` and `fatigue` are 1 when it is fed and rested, `radiation` and `poison` go from 0 to 100. */
export const conditionOf = ({ health, hunger, fatigue }: Pick<SurvivalState, 'health' | 'hunger' | 'fatigue'>, exposure?: Exposure) => ({ health, hunger: hunger / METER, fatigue: fatigue / METER,
  // Nothing is stored as long as no hazard has left a trace.
  radiation: exposure ? number(decode(exposure.radiation)) : 0, poison: exposure ? number(decode(exposure.poison)) : 0 })

/** A place in meters from the origin of its frame: the centre of a planet, or the origin of a ship, station or wreck. */
export const placeOf = ({ kind, regionId, supportId, position }: LifecycleFrame, at: readonly number[] = position) => ({ kind, regionId, supportId, position: [...at] })

/** The live world for readers outside of it, as of its last publication. It only answers questions, so nobody gets hold of the state or its tick. */
export interface LiveWorld {
  readonly observedAt: Date
  /** How many characters are in the world with a player who is connected now. */
  readonly connected: number
  /** Nothing if the character is not in the world. */
  character(runId: string): { readonly connected: boolean; readonly place: ReturnType<typeof placeOf>; readonly condition?: ReturnType<typeof conditionOf> } | undefined
  /** Nothing if the owner of the region does not run this ship. */
  ship(shipId: string): { readonly place: ReturnType<typeof placeOf>; readonly motion: { readonly status: string; readonly velocityMps: readonly number[] }
    readonly door: 'open' | 'closed'; readonly machines?: ShipMachines } | undefined
}

/** The live worlds of several regions as one. A character and a ship are in one of them. */
export function liveUniverse(worlds: readonly LiveWorld[]): LiveWorld {
  const first = <T>(read: (world: LiveWorld) => T | undefined) => {
    for (const world of worlds) {
      const found = read(world)
      if (found) return found
    }
    return undefined
  }
  return {
    observedAt: new Date(Math.min(...worlds.map(({ observedAt }) => observedAt.getTime()))),
    get connected() { return worlds.reduce((sum, { connected }) => sum + connected, 0) },
    character: runId => first(world => world.character(runId)),
    ship: shipId => first(world => world.ship(shipId)),
  }
}

export function liveWorld({ avatars, ships, machines }: OnlineState, fence: number, observedAt: Date): LiveWorld {
  // After a restart nobody is connected to what an earlier owner attached.
  const isConnected = (avatar: OnlineState['avatars'][string]) => !avatar.grace && avatar.fence === fence
  return {
    observedAt,
    get connected() { return Object.values(avatars).filter(isConnected).length },
    character(runId) {
      const avatar = Object.hasOwn(avatars, runId) ? avatars[runId] : undefined
      return avatar && { connected: isConnected(avatar), place: placeOf(avatar.frame), ...(avatar.vitals && { condition: conditionOf(avatar.vitals, avatar.exposure?.meters) }) }
    },
    ship(shipId) {
      const ship = Object.hasOwn(ships, shipId) ? ships[shipId] : undefined
      if (!ship) return undefined
      const { frame, flight, door = 'open' } = ship, live = machines[shipId]?.machines
      // The planet does not turn, so flight uses the same axes as the ground, from its centre.
      return { place: placeOf(frame, flight?.motion.positionM), motion: flight ? { status: flightStatus(flight), velocityMps: [...flight.motion.velocityMps] } : { status: 'landed', velocityMps: [0, 0, 0] },
        door, ...(live && { machines: live }) }
    },
  }
}
