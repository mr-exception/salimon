import { createHmac } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { NOTEBOOK_PAGE, type ChartPage, type ScannerContact } from '../gameplay-network/protocol'
import { pulsesAt } from '../ship/machine-custody'
import { liveStabilizers } from '../ship/stabilizer-custody'
import type { SimulationTick } from '../simulation/scheduler'
import type { Station } from '../world/station'
import { length, sub, type Vec3 } from '../world/vector'
import { gradePart, type Wreck } from '../wrecks/terminal-conversion'
import { observe, type BodySighting } from '../exploration/chart'
import { hullsOf, type LandedShip, type LiveWreck, type OnlineState, type Sighting } from './region-state'

/** The approved live scanner. Its power belongs to the ship machines. */
export const SCANNER = {
  /** Planets and stars. */
  bodyRangeM: 5e11,
  shipRangeM: 2e11,
  /** Farther away a ship, or a wreck on the ground, is only an unknown object. The station and the wreck in orbit are on every chart. */
  detailRangeM: 1e6,
  memoryTicks: 3 * 3600 * 60,
} as const

/** Most contacts that one snapshot shows, nearest first. It bounds the message and is no rule of the game. */
const maxContacts = 32

interface Body { readonly id: string; readonly centerM: Vec3; readonly velocityMps?: Vec3 }

export interface Contact {
  readonly id: string
  readonly positionM: Vec3
  readonly contact: ScannerContact
}

/** Where a ship is, from the centre of the planet. */
export const shipM = ({ flight, frame }: LandedShip): Vec3 => flight?.motion.positionM ?? frame.position

const away = (a: Vec3, b: Vec3) => length(sub(a, b))

/** A wreck on the ground rests, so only its place counts. */
const placed = ({ regionId, supportId, position, ...pose }: Wreck['pose']): LiveWreck['frame'] =>
  pose.kind === 'planet-fixed' ? { version: 1, kind: 'planet-fixed', regionId, supportId, position } : { ...pose, regionId, supportId, position }

/** The wrecks of one region, or one of them. Their records are canonical, except for the motion of those that circle the planet. */
export function openLiveWrecks(db: Db, regionId: string) {
  const records = db.collection<Wreck>('wreck_custody')
  return async (session: ClientSession, only?: string): Promise<OnlineState['wrecks']> => {
    const rows = await records.find({ regionId, 'pose.kind': { $in: ['planet-fixed', 'open-space'] }, expiry: { $exists: false }, ...(only !== undefined && { _id: only }) },
      { session, projection: { shipId: 1, pose: 1, parts: 1, tick: 1, stabilizers: 1 } }).toArray()
    return Object.fromEntries(rows.map(({ _id, shipId, pose, parts, tick, stabilizers }): [string, LiveWreck] =>
      [_id, { wreckId: _id, shipId, frame: placed(pose), createdAt: tick.tick, structure: parts.map(gradePart),
        ...(stabilizers?.length && { units: liveStabilizers(stabilizers) }) }]))
  }
}

function circling(station: Station, epochS: number): Sighting {
  const { positionM, velocityMps } = station.poseAt(epochS)
  return { shipId: station.id, as: 'station', positionM, velocityMps }
}

/** Drop what nobody remembers any more. */
function forget({ scans, sightings }: OnlineState, tick: bigint): OnlineState['sightings'] {
  const held = new Set(Object.values(scans).map(({ pulsedAt }) => pulsedAt))
  return Object.fromEntries(Object.entries(sightings).filter(([at]) => held.has(at) && tick - BigInt(at) < BigInt(SCANNER.memoryTicks)))
}

/** What each ship's scanner found. The range holds everything that flies around the planet, so a pulse always replaces
 * all ships and wrecks of the one before, and one list of them per tick serves every scanner. */
export function openScanner(key: Uint8Array, secondsAt: (epoch: SimulationTick['epoch']) => number, bodiesAt: (epochS: number) => readonly Body[], station: Station | null, catalogRevision: string) {
  function everything({ ships, wrecks }: OnlineState, epochS: number): Sighting[] {
    return [...Object.values(ships).map((ship): Sighting => ({ shipId: ship.shipId, as: 'ship',
      positionM: shipM(ship), ...(ship.flight && !ship.flight.down && { velocityMps: ship.flight.motion.velocityMps }) })),
    ...Object.values(wrecks).map(({ shipId, frame, flight }): Sighting => ({ shipId, as: 'wreck',
      positionM: flight?.motion.positionM ?? frame.position, ...(flight && !flight.down && { velocityMps: flight.motion.velocityMps }) })),
    ...station ? [circling(station, epochS)] : []]
  }

  const contactId = (shipId: string, subject: string) =>
    'contact:' + createHmac('sha256', key).update(JSON.stringify(['scanner-contact', shipId, subject])).digest('hex').slice(0, 32)

  /** What the latest pulse of one ship found, nearest first. */
  function found({ scans, sightings }: Pick<OnlineState, 'scans' | 'sightings'>, shipId: string) {
    const pulsedAt = scans[shipId]?.pulsedAt
    const seen = pulsedAt === undefined ? undefined : sightings[pulsedAt]
    const from = seen?.find(other => other.shipId === shipId)?.positionM
    if (pulsedAt === undefined || !seen || !from) return undefined
    return { pulsedAt, sightings: seen.map(other => ({ other, distanceM: away(other.positionM, from) }))
      .filter(({ other, distanceM }) => other.shipId !== shipId && distanceM <= SCANNER.shipRangeM)
      .sort((a, b) => a.distanceM - b.distanceM).slice(0, maxContacts)
      .map(({ other, distanceM }) => ({ ...other, id: contactId(shipId, other.shipId),
        unknown: distanceM > SCANNER.detailRangeM && (other.as === 'ship' || !other.velocityMps) })) }
  }

  return {
    /** What one ship's scanner calls a ship, wreck or station. */
    contactId,

    /** Everything that one ship's scanner shows, by the name of its contact. */
    shown: (state: Pick<OnlineState, 'scans' | 'sightings'>, shipId: string) => found(state, shipId)?.sightings ?? [],

    /** The ship, station or wreck in orbit behind a contact of one scanner. */
    subjectOf: (world: Pick<OnlineState, 'ships' | 'wrecks'>, shipId: string, contact: string) =>
      [...station ? [station.id] : [], ...Object.keys(hullsOf(world))].find(subject => subject !== shipId && contactId(shipId, subject) === contact),

    /** Send the pulses of this tick, after the machines paid for them and the ships flew on. */
    pulse(state: OnlineState, { tick, epoch }: Pick<SimulationTick, 'tick' | 'epoch'>): OnlineState {
      if (!pulsesAt(BigInt(tick))) return state
      const paid = Object.keys(state.ships).filter(shipId => state.machines[shipId]?.machines.scanner?.pulsed)
      if (!paid.length) return { ...state, sightings: forget(state, BigInt(tick)) }
      const epochS = secondsAt(epoch), seen = everything(state, epochS), bodies = bodiesAt(epochS), at = new Map(seen.map(({ shipId, positionM }) => [shipId, positionM]))
      const scans = { ...state.scans }
      for (const shipId of paid) {
        const found = bodies.filter(({ centerM }) => away(centerM, at.get(shipId)!) <= SCANNER.bodyRangeM)
        scans[shipId] = observe(scans[shipId], found.map(({ id, centerM, velocityMps }): BodySighting => ({ id, positionM: centerM, ...(velocityMps && { velocityMps }) })), tick, catalogRevision)
      }
      const next = { ...state, scans, sightings: { ...state.sightings, [tick]: seen } }
      return { ...next, sightings: forget(next, BigInt(tick)) }
    },

    /** What a new owner of the region still remembers. */
    recover: (state: OnlineState, tick: string): OnlineState => ({ ...state, sightings: forget(state, BigInt(tick)) }),

    /** The planets and stars that a ship's scanner ever found, whether its latest pulse went out, and when it last measured something. */
    chart({ scans, machines }: Pick<OnlineState, 'scans' | 'machines'>, shipId: string) {
      return { bodies: scans[shipId]?.bodies ?? [], powered: Boolean(machines[shipId]?.machines.scanner?.pulsed), measured: scans[shipId]?.pulsedAt ?? '0' }
    },

    /** Part of what a ship's scanner measured of planets and stars, in the order of discovery. */
    measured({ scans }: Pick<OnlineState, 'scans'>, shipId: string, frameId: string, from: number): ChartPage {
      const { pulsedAt = '0', bodies = [], observed = {} } = scans[shipId] ?? {}
      return { kind: 'chart', section: 'bodies', revision: pulsedAt, from, total: bodies.length, entries: bodies.slice(from, from + NOTEBOOK_PAGE).map(id => {
        const seen = Object.hasOwn(observed, id) ? observed[id] : undefined
        if (!seen) return { id, observed: null }
        const { firstTick, lastTick, catalogRevision, positionM, velocityMps } = seen
        return { id, observed: { source: 'own-scanner', catalogRevision, frameId, positionM, ...(velocityMps && { velocityMps }), firstTick, lastTick } }
      }) }
    },

    /** Ships, wrecks and the station as the latest pulse of one ship found them. The ID of a contact stays the same between pulses,
     * and differs from the ID of the ship and from what other scanners call it. */
    contacts(state: OnlineState, shipId: string): { readonly pulsedAt: string; readonly contacts: readonly Contact[] } | undefined {
      const pulse = found(state, shipId)
      return pulse && { pulsedAt: pulse.pulsedAt, contacts: pulse.sightings.map(({ id, as, positionM, velocityMps, unknown }): Contact => ({ id, positionM,
        contact: unknown ? { as: 'unknown' } : { as, ...(velocityMps && { velocity: velocityMps }) } })) }
    },
  }
}
