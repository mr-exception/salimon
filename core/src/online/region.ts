import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { lockGameplaySession } from '../accounts/gameplay-session'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { openDisconnectGrace, type DisconnectPorts } from '../characters/disconnect-grace'
import { openPodBinding } from '../characters/pod-binding'
import { TEN_DAY_TICKS } from '../characters/pod-power'
import { log } from '../log'
import { openPresence, operationalPod, type GameplayContext, type Presence, type Run } from '../characters/presence'
import type { Loot } from '../characters/loot-custody'
import { claimPlace, readyPlaces } from '../universe/pool'
import type { StarterAllocation } from '../characters/provisioning'
import { openPublishedStarterProvisioning } from '../characters/published-starter'
import { assertLifecycleFrame, type LifecycleFrame, type PodModule, type SpawnBinding,
  type TerminalOutcome } from '../characters/run-persistence'
import { openSafeLogout, type SafeLogoutPorts } from '../characters/safe-logout'
import { openStasisTransfer, type StasisTransferPorts } from '../characters/stasis-transfer'
import { openLiveDeath, openUnsafeLogout } from '../characters/unsafe-logout'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { applyGearCommand } from '../crafting/gear-command'
import { nextToolUpgrade } from '../crafting/gear-recipes'
import { GATHERING_REACH_M } from '../crafting/resourceGathering'
import { removeCountItem } from '../crafting/resourceInventory'
import { RATION_ID } from '../crafting/scoutFabricator'
import { isFreeProgram, type FreeProgram } from '../flight/free-flight'
import type { LifecycleIntent, Machine, PodView } from '../gameplay-network/protocol'
import { plotRoute } from '../exploration/chart'
import { openFieldJournals } from '../exploration/journal-custody'
import { openFieldMarkers } from '../exploration/marker-custody'
import { openStarterField } from '../exploration/starter-field'
import { liveLootRetention } from '../loot/scout-policy'
import { placeDropped, splitLoad } from '../loot/deliberate-drop'
import { openLootRetention } from '../loot/retention'
import { openLootRecovery } from '../loot/physical-recovery'
import { openItemCustody } from '../ship/item-custody'
import { installedPod, type LivePod } from '../ship/live-pod'
import { committedMachines, continuesCommitted, openMachineCustody, type LiveMachines } from '../ship/machine-custody'
import { aboardGrams, machineLoadPhases, storeUsable, type MachineRequest } from '../ship/machines'
import { energyLeft, SCOUT_MODULE_BALANCE } from '../ship/scout-modules'
import { lockerBuilt, lockerStoreId } from '../ship/utility-locker'
import { shipKey, type LiveTick } from '../ship/ship-custody'
import { liveStabilizers, openStabilizerCustody, type LiveStabilizer, type StabilizedShip } from '../ship/stabilizer-custody'
import { occupiesScoutEntry } from '../movement/walking'
import type { CheckpointedRegion } from '../simulation/checkpoint-runtime'
import { OperationRejected, type CriticalIdentity, type CriticalOutcome, type CriticalResult, type OutcomeElsewhere } from '../simulation/critical-operations'
import type { SimulationTick } from '../simulation/scheduler'
import { SCOUT_MOUNTS } from '../stabilization/scout-units'
import { openGround } from '../world/ground'
import { LANDING_SITE } from '../world/landing-pad'
import { arrivalSiteId, outcropDepletion } from '../world/outcrop-depletion'
import type { WorldPublicationReference } from '../world/catalog'
import { worldReference, type OpenedWorld } from '../world/registry'
import { scale, type Vec3 } from '../world/vector'
import { openCrashes } from './crashes'
import { hazardous, wornInventory } from './exposure'
import { openFieldwork } from './fieldwork'
import { openFlights, type FlightKind } from './flights'
import { openGathering, type PlacedDeposit } from './gathering'
import { openLandingSites } from './landing-sites'
import { openLifetimes } from './lifetimes'
import { lootEntityId, lootRecordId, openLiveLoot } from './loot'
import type { Held, JointTurns } from './joint'
import { dueOffer } from './offers'
import { AUTOPILOT, autopilotOf, dueProgram, holdView, programFrom, type Hold, type QueuedProgram, type QueueEdit } from './autopilot'
import { openOrbitalWrecks } from './orbital-wrecks'
import { applyChange, captureOnline, emptyWorld, hullsOf, inBerth, inWorld, isForecast, podReachM, restoreOnline, stepMachines, stepOnline, type Avatar,
  lifecycleScope, type ExpiryRequest, type ForecastIntent, type GatherRequest, type LandedShip, type LifecycleEffect, type LifecycleRequest, type LiveLoot, type OfferCheckRequest, type OnlineCommand, type OnlineState, type OrbitalWreckRequest, type QueuedStartRequest, type PodFailureEvent, type VisitRequest, type World, type WorldChange } from './region-state'
import { openLiveWrecks, openScanner, shipM } from './scanner'
import { besideShip, isStabilizerAction, linkedShips, openStabilizing, reachesMount } from './stabilizing'
import { decide, keepTrades, settleTrade } from './trades'
import { abilities, rested, stepVitals } from './vitals'
import { hullOf, openWalking, posture } from './walking'

type StarterShip = StabilizedShip & { readonly state: { readonly starter: { readonly landed: LifecycleFrame } } }
/** The units on a hull and their places. Their wear is newer in the live world. */
const fitted = (units: readonly LiveStabilizer[] = []) => units.map(({ id, mount, originId }) => [id, mount, originId].join()).sort().join(';')
type Intent = Extract<LifecycleRequest, { kind: 'intent' }>
type FlightIntent = Extract<LifecycleIntent, { kind: 'forecast-flight' | 'start-flight' | 'cancel-flight' }>
type FreeIntent = Extract<LifecycleIntent, { kind: 'forecast-free' | 'start-free' | 'queue-free' | 'drop-queued' | 'resume-queue' }>
type Result = Readonly<Record<string, unknown>>
type Point = LifecycleFrame['position']

interface Commit {
  readonly session: ClientSession
  readonly tick: LiveTick
  readonly epoch: SimulationTick['epoch']
  readonly effect: LifecycleEffect
  /** A second region that holds still until this is settled. */
  readonly partner?: Held<Partner>
  /** Ship admitted by this transaction's verified starter allocation. */
  allocatedShip?: string
}
/** What a flight is planned from: the facts of a settling request, or those of one tick for a forecast. */
type FlightFacts = Omit<LifecycleEffect, 'request'>
type Planning = Omit<Commit, 'effect' | 'allocatedShip'> & { readonly effect: FlightFacts }

/** What one outcome says and changes, here and in the region that took part in it. */
interface Settled { readonly result: Result; readonly change?: WorldChange; readonly elsewhere?: WorldChange }

/** What a region tells another one that decides for both. */
export interface Partner {
  readonly id: string
  facts(effect: LifecycleEffect): Facts
  arrived(avatar: Avatar, lootId: string | undefined, session: ClientSession): Promise<WorldChange>
}
/** The live world of one region, for the rules of the character lifecycle. */
interface Facts {
  /** A place where a character, a ship or things can be. */
  validFrame(frame: LifecycleFrame): boolean
  occupantOf(pod: PodModule): Avatar | undefined
  /** The record of a pod with the condition that its live ship gives it. */
  livePod(pod: PodModule): PodModule
  /** Whoever leaves the pod comes to harm outside. */
  unsafeOutside(pod: PodModule): boolean
}

export interface OnlineRegionOptions {
  readonly transferKey: Uint8Array
  /** Age of this region's last verified checkpoint, reported by its running owner. */
  readonly checkpointAgeMs: () => number
  /** Reports each lifecycle request after its outcome is durable and live, and each physical action at its tick. */
  readonly settled: (token: string, outcome: { readonly accepted: boolean; readonly result?: Result; readonly reason?: string }) => void
  /** Hands over the world at one tick. States never change, so it stays as it was. */
  readonly looked: (token: string, tick: SimulationTick, state: OnlineState) => void
  readonly published: (tick: LiveTick, state: OnlineState) => void
  readonly graceSeconds?: number
  readonly clock?: Clock
  /** The turns with the other regions, if there are any. */
  readonly joint?: JointTurns<Partner>
  /** The worlds of all regions, which a journal can come from. */
  readonly publications?: readonly WorldPublicationReference[]
}

const avatarRadiusM = 0.5
const surfaceToleranceM = 0.01
/** Where a ship's container is used. */
const fixtureOf = (containerId: string, shipId: string) => containerId === lockerStoreId(shipId) ? 'locker' : 'storage'
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const sameFrame = (a: LifecycleFrame, b: LifecycleFrame) =>
  a.kind === b.kind && a.regionId === b.regionId && a.supportId === b.supportId
const occupies = (avatar: Avatar, pod: PodModule) =>
  sameFrame(avatar.frame, pod.frame) && distance(avatar.frame.position, pod.frame.position) === 0

/** Compose the durable character lifecycle with the fenced owner of one planet's region. */
export async function openOnlineRegion(db: Db, opened: OpenedWorld, options: OnlineRegionOptions) {
  const { bundle, source, environment, station, world: { resources }, flight: kernel } = opened
  const { regionId } = bundle, publication = worldReference(bundle)
  const planetId = source.arrival.bodyId
  const hullM = source.arrival.shipClearanceRadiusM
  const { radiusM, groundM } = source.terrain
  // The slopes around the authored cap are too steep to walk on.
  const ground = openGround({ radiusM, zoneLimitM: source.arrival.authoredCapRadiusM - surfaceToleranceM, outerLimitM: LANDING_SITE.closedRadiusM })
  const walking = openWalking({ regionId, planetId, station, ground, groundM })
  const gathering = openGathering(resources.outcrops.map(({ id }): PlacedDeposit => {
    const { material, initialGrams, positionM } = source.arrivalOutcrop(id)!
    if (!Object.hasOwn(GATHERING_REACH_M, material) || !Object.hasOwn(WHOLE_ITEM_CATALOG, material)) {
      throw Error('Published outcrop yields no known item')
    }
    return { id, itemId: material as PlacedDeposit['itemId'], initialGrams,
      frame: { version: 1, kind: 'planet-fixed', regionId, supportId: planetId, position: positionM } }
  }))
  const sites = openLandingSites({ ground, terrain: source.terrain, fixed: gathering.deposits })
  const { muM3PerS2 } = source.sampleTtOffsetS(0).bodies.find(({ id }) => id === planetId)!
  const flights = openFlights(kernel, muM3PerS2, station)
  const wrecks = openLiveWrecks(db, regionId)
  const policy = liveLootRetention()
  const lifetimes = openLifetimes(policy, walking)
  const items = openItemCustody(db, outcropDepletion(db, publication, arrivalSiteId(planetId)))
  const machinery = openMachineCustody(db), stabilizers = openStabilizerCustody(db, machinery), stabilizing = openStabilizing(station)
  const loot = openLiveLoot(db, regionId, policy)
  const orbital = openOrbitalWrecks(db, { regionId, planetId, frameId: kernel.frameId, station, radiusM, muM3PerS2 }, { loot, wrecks })
  const fieldwork = openFieldwork(openStarterField(opened))
  const journals = openFieldJournals(db, publication, options.publications)
  const markers = openFieldMarkers(db, regionId, publication)
  const presence = openPresence(db)
  const { clock = utcClock } = options
  const key = Buffer.from(options.transferKey)
  /** The frame of every position from the centre of the planet. The planet rests in it, and the star moves. */
  const planetFrameId = 'planet:' + regionId
  const scanner = openScanner(key, flights.secondsAt, epochS => {
    const { bodies, originVelocityMps } = source.sampleTtOffsetS(epochS)
    return bodies.map(body => ({ ...body, velocityMps: body.id === planetId ? [0, 0, 0] as const : scale(originVelocityMps, -1) }))
  }, station, publication.revision)
  const runs = db.collection<Run>('characters')
  const presences = db.collection<Presence>('presence_records')
  const pods = db.collection<PodModule>('stasis_pods')
  const bindings = db.collection<SpawnBinding>('spawn_bindings')
  const ships = db.collection<StarterShip>('ship_custody')
  const codes = new Map<string, string>()
  // The checkpoint owner settles one effect at a time and joins all of its writes in one transaction.
  let active: Commit | undefined

  function current() {
    if (!active) throw Error('Lifecycle facts are only available to the settling region owner')
    return active
  }
  const carrier = (run: Pick<Run, '_id' | 'actorId' | 'ownedShipId'>) =>
    ({ characterId: run._id, actorId: run.actorId, regionId, shipId: run.ownedShipId })
  const avatarOf = ({ _id }: Pick<Run, '_id'>) => current().effect.world.avatars[_id] ?? current().partner?.effect.world.avatars[_id]
  const own = () => facts(current().effect, current().allocatedShip)
  /** The live facts of a region that takes part in this outcome. */
  function factsIn(id: string): Facts | undefined {
    if (id === regionId) return own()
    const { partner } = current()
    return partner?.region.id === id ? partner.region.facts(partner.effect) : undefined
  }
  function needFacts(id: string) {
    const found = factsIn(id)
    if (!found) throw Error('This region does not take part')
    return found
  }
  const occupantOf = (pod: PodModule) => needFacts(pod.frame.regionId).occupantOf(pod)
  const livePod = (pod: PodModule) => factsIn(pod.frame.regionId)?.livePod(pod) ?? pod

  /** People, ships and their things can rest anywhere on the published ground. */
  function onSurface(position: Point) {
    const radius = Math.hypot(...position)
    return radius > 0 && Math.abs(radius - source.terrain.radiusM - source.terrain.elevationM(position)) <= surfaceToleranceM
  }

  /** The place where the ship that this outcome destroys came to rest. It can be anywhere on the planet. */
  function crashSite({ request, world }: LifecycleEffect, position: Point) {
    const flight = request.kind === 'crash' ? world.ships[request.shipId]?.flight : undefined
    return flight?.down !== undefined && distance(flight.motion.positionM, position) === 0
  }

  /** Conditions where a character is. A ship shelters everyone inside it. A wreck stands open and shelters nobody. */
  const climateOf = (world: World, { frame }: Avatar) => frame.kind !== 'ship-local' && outside(world, frame) || environment.shelter
  /** Conditions outside the hull of a ship on the ground, or at a place on the ground. Nothing is published for space. */
  function outside(world: World, frame: LifecycleFrame) {
    if (frame.kind === 'planet-fixed') return environment.climateAt(frame.position)
    const hull = hullOf(world, frame)
    return hull && !hull.flight ? environment.climateAt(hull.frame.position) : undefined
  }

  function facts(effect: LifecycleEffect, allocatedShip?: string): Facts {
    const { world, machines } = effect
    return {
      validFrame(frame) {
        if (frame.regionId !== regionId) return false
        if (frame.kind === 'planet-fixed') return frame.supportId === planetId && (onSurface(frame.position) || crashSite(effect, frame.position))
        if (frame.kind === 'station-local') return frame.supportId === station?.id && frame.position[1] === 0 && Math.max(...frame.position.map(Math.abs)) <= station.portM
        return Math.hypot(...frame.position) <= hullM &&
          (frame.kind === 'ship-local' && frame.supportId === allocatedShip || hullOf(world, frame) !== undefined)
      },
      occupantOf: pod => Object.values(world.avatars).find(avatar => occupies(avatar, pod)),
      livePod(pod) {
        const live = machines[pod.shipId]?.machines.pod
        return live?.power.podId === pod._id ? { ...pod, power: live.power } : pod
      },
      unsafeOutside(pod) {
        const climate = outside(world, pod.frame)
        return !climate || hazardous(climate)
      },
    }
  }

  /** An ended connection frees the chair. The character stays in it only while every spot beside it is taken. */
  function unseat(avatar: Avatar): Avatar {
    if (!avatar.seated) return avatar
    const { seated, ...rest } = avatar
    return { ...rest, frame: walking.rise(current().effect.world, avatar) ?? avatar.frame }
  }

  async function assignedPodOf(runId: string, session: ClientSession) {
    const binding = await bindings.findOne({ runId, active: true }, { session })
    return binding && pods.findOne({ _id: binding.podId, version: 1 }, { session })
  }

  const besidePod = (avatar: Avatar, { shipId }: PodModule) => posture(avatar) === 'standing' && walking.reaches(avatar, shipId, 'pod')

  /** Who sleeps offline in the pod that a character is assigned to, after this outcome changed its presence or binding. */
  async function resting(runId: string, session: ClientSession): Promise<Pick<WorldChange, 'pods'>> {
    const pod = await assignedPodOf(runId, session)
    if (!pod) return {}
    const row = await presences.findOne({ _id: runId }, { session })
    return { pods: [{ shipId: pod.shipId, sleeper: row?.state === 'offline' ? runId : null }] }
  }

  /** Read the pods of some ships and who sleeps in them from their committed records. */
  async function committedPods(shipIds: readonly string[], session: ClientSession): Promise<Record<string, LivePod>> {
    const found = await pods.find({ shipId: { $in: [...shipIds] }, version: 1, status: { $ne: 'destroyed' } }, { session }).toArray()
    const bound = await bindings.find({ podId: { $in: found.map(({ _id }) => _id) }, active: true }, { session }).toArray()
    const asleep = new Set((await presences.find({ _id: { $in: bound.map(({ runId }) => runId) }, state: 'offline' }, { session, projection: { _id: 1 } }).toArray()).map(({ _id }) => _id))
    return Object.fromEntries(found.flatMap(({ _id, shipId, power, upgrade }) => {
      const sleeper = bound.find(({ podId, runId }) => podId === _id && asleep.has(runId))
      return power ? [[shipId, installedPod({ power, ...(upgrade && { upgrade }) }, sleeper ? { runId: sleeper.runId, presence: 'offline' } : null)]] : []
    }))
  }

  const ports: DisconnectPorts & SafeLogoutPorts & StasisTransferPorts = {
    transaction: () => current().session,
    async authorize(command) {
      // The surrounding transaction already holds the owner fence at this causal tick.
      const { tick } = current()
      return command.regionId === regionId && command.tick.fence === tick.fence && command.tick.tick === tick.tick
    },
    // Both regions have the same owner, whose fence this transaction holds.
    async authorizeRelatedRegion(id) { return current().partner?.region.id === id },
    covers: id => factsIn(id) !== undefined,
    async validateFrame(frame) {
      assertLifecycleFrame(frame)
      return factsIn(frame.regionId)?.validFrame(frame) ?? false
    },
    livePod,
    async liveClock(tick) {
      return { clockId: 'core-owner:' + tick.fence, tick, verifiedCheckpointAgeMs: Math.ceil(options.checkpointAgeMs()) }
    },
    async networkLoss(run, row) {
      const { request } = current().effect
      return request.kind === 'disconnect' && request.avatar.runId === run._id && request.avatar.sessionId === row.sessionId
    },
    async authorityInterrupted(run, _row, tick) {
      const avatar = avatarOf(run)
      return avatar !== undefined && !inWorld(avatar, tick.fence)
    },
    async avatarFrame(run) {
      const avatar = avatarOf(run)
      return avatar ? unseat(avatar).frame : null
    },
    async departure(run, _presence, tick) {
      const avatar = avatarOf(run)
      // A crash also reaches people whose connection an earlier owner lost.
      return avatar && (inWorld(avatar, tick.fence) || current().effect.request.kind === 'crash') ? { frame: avatar.frame, tick, proofId: 'avatar:' + run._id + ':' + tick.tick } : null
    },
    async atAssignedPod(run, pod, context) {
      const avatar = avatarOf(run)
      return inWorld(avatar, context.tick.fence) && occupies(avatar, pod)
    },
    async podSpawn(run, pod) {
      const occupant = occupantOf(pod)
      return !occupant || occupant.runId === run._id ? pod.frame : null
    },
    async forecastInputs(pod) {
      const live = current().effect.machines[pod.shipId]
      if (!live?.machines.pod) return null
      // Flight only uses energy that was set aside for it. The D1 warning threshold is still an owner decision,
      // so only a forecast that exhausts the reserve is reported as low.
      return { power: live.machines.power, loads: [{ pod: live.machines.pod.power, occupant: null }], phases: machineLoadPhases(live.machines, TEN_DAY_TICKS), warningReserveQ: 0 }
    },
    async assignAccess(host, pod, tick, session) {
      const avatar = avatarOf(host)
      const ship = await ships.findOne({ _id: shipKey(pod.frame.regionId, pod.shipId) }, { session })
      const account = await db.collection<{ _id: string; username?: string }>('accounts').findOne({ _id: host.accountId }, { session })
      if (!ship || !account?.username || pod.shipId !== host.ownedShipId || !inWorld(avatar, tick.fence) ||
          !sameFrame(avatar.frame, pod.frame) || distance(avatar.frame.position, pod.frame.position) > podReachM) return null
      return { revision: ship.revision, hostName: account.username, shipName: account.username + '’s Scout',
        physicalOccupantRunId: occupantOf(pod)?.runId ?? null }
    },
    // No live system can start combat yet. Its owner must supply that fact when it is composed.
    async combat(run) {
      const avatar = avatarOf(run)
      return avatar ? { active: false, lastDamageTick: avatar.damagedAt ?? null } : null
    },
    async arrival(_run, pod, tick) {
      return { frame: pod.frame, proofId: 'pod:' + pod._id + ':' + tick.tick, ready: !occupantOf(pod),
        habitable: operationalPod(pod), outsideUnsafe: needFacts(pod.frame.regionId).unsafeOutside(pod) }
    },
    async offlineLootAnchor(_run, pod, tick) { return { frame: pod.frame, proofId: 'pod:' + pod._id + ':' + tick.tick } },
    async exitHazard(_run, pod) { return needFacts(pod.frame.regionId).unsafeOutside(pod) },
    async equipmentGift() { return false },
  }

  const provision = openPublishedStarterProvisioning(db, opened, {
    pool: { ready: (regionId, session) => readyPlaces(db, regionId, session), claim: (place, run, session) => claimPlace(db, place, { ...run, at: clock.now() }, session) },
    authorize: ports.authorize, validateFrame: ports.validateFrame, transaction: ports.transaction,
    async verifyClearance(allocation: StarterAllocation) {
      const commit = current()
      const { avatars, ships } = commit.effect.world
      const clear = Object.values(ships).flatMap(({ frame, flight }) => [frame.position, ...flight?.site ? [flight.site] : []]).every(position =>
        distance(position, allocation.landedScout.position) > 2 * hullM &&
        distance(position, allocation.exteriorAvatar.position) > hullM + avatarRadiusM) &&
        Object.values(avatars).every(({ frame }) => frame.kind !== 'planet-fixed' ||
          distance(frame.position, allocation.landedScout.position) > hullM + avatarRadiusM &&
          distance(frame.position, allocation.exteriorAvatar.position) > 2 * avatarRadiusM) &&
        !await db.collection('wreck_custody').findOne({ regionId, 'pose.kind': 'planet-fixed', ...Object.fromEntries(allocation.landedScout.position.map((at, axis) =>
          ['pose.position.' + axis, { $gt: at - 2 * hullM, $lt: at + 2 * hullM }])), expiry: { $exists: false } }, { session: commit.session, projection: { _id: 1 } })
      if (clear) commit.allocatedShip = allocation.supportedPod.supportId
      return clear
    },
  }, clock)
  const safe = openSafeLogout(db, ports, clock)
  const unsafe = openUnsafeLogout(db, ports, clock)
  const die = openLiveDeath(db, ports)
  const crash = openCrashes(db, ports, { lockPresence: safe.lockPresence, die, machinery, loot, wrecks }, kernel.frameId)
  const podLoss = openPodBinding(db, { ...ports, lockPresence: safe.lockPresence,
    /** Whoever stands next to a pod can claim it or end its assignment, on any ship. Nothing else that this checks is live. */
    async verifyInteraction({ kind }, pod, actor, { fence }) {
      const avatar = actor ? avatarOf(actor) : undefined
      return (kind === 'claim' || kind === 'unassign') && inWorld(avatar, fence) && besidePod(avatar, pod) ? { physicalOccupantRunId: occupantOf(pod)?.runId ?? null } : null
    },
    async settlePower(pod, _assigned, { tick }) {
      const { request } = current().effect
      if (request.kind !== 'pod-failure' || request.podId !== pod._id || !pod.power) return null
      const failure = { podId: pod._id, runId: request.runId, tick, cause: pod.power.durability ? 'power' as const : 'wear' as const }
      return { failure, pod: { ...pod.power, operational: false, failure } }
    },
    async validateLoot(_run, _loot, { tick }) {
      const { request, machines } = current().effect
      const podId = request.kind === 'pod-failure' && machines[request.shipId] ? request.podId
        : request.kind === 'intent' && (request.intent.kind === 'confirm-claim' || request.intent.kind === 'confirm-unassign') ? request.intent.podId : undefined
      const pod = podId !== undefined && await pods.findOne({ _id: podId }, { session: current().session })
      return pod ? { frame: pod.frame, proofId: 'pod:' + pod._id + ':' + tick } : null
    },
  })
  const recovery = openLootRecovery(db, { ...ports, retention: policy,
    async resolveReach(run, { _id }, { tick }) {
      const avatar = avatarOf(run), container = current().effect.loot[lootEntityId(_id)]
      return avatar && container && loot.reaches(avatar, container) ? { frame: container.frame, actor: avatar.frame, tick } : null
    } }, clock)
  const retention = openLootRetention(db, policy, ports)
  const grace = openDisconnectGrace(db, ports, options.graceSeconds, clock)
  const transfer = openStasisTransfer(db, ports, key, clock)
  const { invitations } = transfer

  async function latestDeath(accountId: string, session: ClientSession) {
    const dead = await runs.find({ accountId, version: 1, status: 'dead' }, { session, projection: { _id: 1 } }).toArray()
    const outcomes = await db.collection<TerminalOutcome>('character_terminal_outcomes')
      .find({ _id: { $in: dead.map(run => run._id) } }, { session }).toArray()
    return outcomes.reduce<TerminalOutcome | null>((latest, outcome) =>
      !latest || BigInt(outcome.tick.tick) > BigInt(latest.tick.tick) ? outcome : latest, null)
  }

  async function enter(request: Intent, context: GameplayContext, { session, effect }: Commit) {
    const { accountId, sessionId, connectionId } = request
    const run = await runs.findOne({ accountId, version: 1, status: 'alive' }, { session })
    if (!run) {
      const outcome = await latestDeath(accountId, session)
      return { result: outcome ? { kind: 'terminal', outcome } : { kind: 'no-run' } }
    }
    const row = await presences.findOne({ _id: run._id }, { session })
    if (run.frame.regionId !== regionId) throw Error('Character is in another region')
    const avatar = effect.world.avatars[run._id]
    let entered
    if (row?.state !== 'online') entered = await safe.admit(context, run._id, row?.revision ?? null)
    else {
      const observed = { runId: run._id, presenceRevision: row.revision }
      if (avatar && !inWorld(avatar, context.tick.fence)) entered = await grace.resume(context, observed)
      else if (avatar?.grace) entered = await grace.reconnect(context, observed)
      else throw Error('Character already has a live connection')
    }
    if (entered.kind === 'terminal') throw Error('Living run has a terminal outcome')
    const { presenceRevision, frame } = entered
    await items.issueTool(carrier(run), session)
    const pod = await assignedPodOf(run._id, session)
    const meters = avatar ? avatar.exposure?.meters : run.exposure, { damagedAt } = avatar ?? run
    return { result: { ...entered, shipId: run.ownedShipId, podId: pod?._id ?? null },
      change: { ...await resting(run._id, session), assigned: { runId: run._id, pod: pod && { podId: pod._id, shipId: pod.shipId } }, cargo: [{ runId: run._id, ...await items.carried(carrier(run), session) }],
        access: { runId: run._id, storage: await items.stored(regionId, run.actorId, session) },
        journal: { runId: run._id, ...await journals.read(run, session) },
        avatars: [{ runId: run._id, accountId, actorId: run.actorId, sessionId, connectionId, presenceRevision,
          fence: context.tick.fence, frame, ownedShipId: run.ownedShipId, vitals: rested(avatar ?? run, context.tick.tick), ...(meters && { exposure: { meters } }), ...(damagedAt !== undefined && { damagedAt }) }] } }
  }

  async function perform(request: Intent, context: GameplayContext, commit: Commit): Promise<Settled> {
    const { session, partner, effect: { world, machines, loot: lying } } = commit
    const { intent, accountId, connectionId, operationId } = request
    const avatar = Object.values(world.avatars).find(entry => entry.accountId === accountId)
    if (intent.kind === 'enter') return enter(request, context, commit)
    if (intent.kind === 'provision') {
      const provisioned = await provision(context, { operationId: request.runName ?? operationId })
      const ship = await ships.findOne({ _id: shipKey(regionId, provisioned.shipId) }, { session })
      if (!ship) throw Error('Provisioned Scout is unavailable')
      return { result: { kind: 'provisioned', ...provisioned },
        change: { ships: [{ shipId: provisioned.shipId, frame: ship.state.starter.landed }], machines: [committedMachines(ship, (await committedPods([provisioned.shipId], session))[provisioned.shipId])] } }
    }
    if (!inWorld(avatar, context.tick.fence) || avatar.grace || avatar.connectionId !== connectionId) {
      throw Error('This connection has no character in the world')
    }
    // Its death is due and settles next.
    if (avatar.vitals?.health === 0) throw Error('Character is dying')
    const { runId, presenceRevision } = avatar
    const withoutRequest = (runId: string): WorldChange => {
      const invitee = world.avatars[runId]
      if (!invitee) return {}
      const { transferRequest, ...rest } = invitee
      return { avatars: [rest] }
    }
    /** Change a character of either region. */
    const changed = (avatar: Avatar): Pick<Settled, 'change' | 'elsewhere'> =>
      ({ [Object.hasOwn(world.avatars, avatar.runId) ? 'change' : 'elsewhere']: { avatars: [avatar] } })
    const podExit = async () => {
      const binding = await bindings.findOne({ runId, active: true }, { session })
      if (!binding) throw Error('Safe logout requires an assigned pod')
      return { runId, podId: binding.podId, presenceRevision }
    }
    switch (intent.kind) {
      case 'interact': {
        const { action, targetId } = intent
        if (action === 'enter-pod') {
          const pod = await assignedPodOf(runId, session)
          if (pod?._id !== targetId) return claimPod(avatar, targetId, undefined, context, session)
          if (!operationalPod(livePod(pod))) throw Error('Only an operational pod can be entered')
          if (avatar.seated || !walking.reaches(avatar, pod.shipId, 'pod')) throw Error('Pod is out of reach')
          if ((occupantOf(pod)?.runId ?? runId) !== runId) throw Error('Pod is occupied')
          return { result: { kind: 'in-pod', podId: pod._id }, change: { avatars: [{ ...avatar, frame: pod.frame }] } }
        }
        const shipId = avatar.ownedShipId
        if (action !== 'sit' || !shipId || targetId !== shipId + ':cockpit') throw Error('Only the owner can take the pilot chair')
        requireAwake(avatar)
        if (posture(avatar) !== 'standing' || !walking.reaches(avatar, shipId, 'cockpit')) throw Error('Cockpit is out of reach')
        const live = machines[shipId]
        // One owner and one living character per ship, so the chair cannot hold anyone else.
        // The emergency reserve never powers the cockpit.
        if (!live?.machines.power.freeQ) throw Error('Cockpit has no power')
        return { result: { kind: 'seated', shipId }, change: { avatars: [{ ...avatar, seated: true, frame: walking.seat(shipId) }] } }
      }
      case 'confirm-claim':
        return claimPod(avatar, intent.podId, intent.confirmationId, context, session)
      case 'unassign-pod':
        return unassignPod(avatar, intent.podId, undefined, context, session)
      case 'confirm-unassign':
        return unassignPod(avatar, intent.podId, intent.confirmationId, context, session)
      case 'cancel-claim':
      case 'cancel-unassign': {
        const { sessionId, ...command } = context
        await requireLive(avatar, session)
        return { result: await podLoss.cancel(command, intent.confirmationId) }
      }
      case 'leave': {
        const run = await runs.findOne({ _id: runId }, { session })
        const result = await unsafe(context, { runId, presenceRevision, carriedRevision: run!.carried.revision })
        await retire(avatar, session)
        return { result: { ...result, exit: 'unsafe-logout' }, change: { removed: [runId], ...await resting(runId, session), ...await loot.read([result.lootId], session) } }
      }
      case 'prepare-logout':
        return { result: { kind: 'confirm-logout', ...await safe.prepare(context, await podExit()) } }
      case 'confirm-logout': {
        const result = await safe.confirm(context, await podExit(), intent.confirmationId, true)
        await retire(avatar, session)
        return { result, change: { removed: [runId], ...await resting(runId, session) } }
      }
      case 'cancel-logout':
        return { result: await safe.cancel(context, runId, intent.confirmationId) }
      case 'issue-transfer-code': {
        const { code, ...issued } = await invitations.generate(context, runId, presenceRevision)
        // Only the live reply carries the code. Receipts and recovery records never contain it.
        if (code) codes.set(request.token, code)
        return { result: { kind: 'transfer-code', ...issued }, change: withoutRequest(runId) }
      }
      case 'revoke-transfer-code':
        return { result: await invitations.revoke(context, runId), change: withoutRequest(runId) }
      case 'submit-transfer': {
        const result = await invitations.submit(context, runId, intent.podId, intent.code, presenceRevision)
        const invitee = result.kind === 'pending' ? avatarOf({ _id: result.request.runId }) : undefined
        if (result.kind !== 'pending' || !invitee) return { result }
        const { request: { proposalId }, expiresAt, offlineDeath } = result, leftMs = Math.max(0, expiresAt.getTime() - clock.now().getTime())
        return { result, ...changed({ ...invitee, transferRequest: { proposalId, expiresAt: expiresAt.toISOString(),
          expiresAtTick: String(BigInt(context.tick.tick) + BigInt(Math.floor(leftMs * 60 / 1000))), hostRunId: runId, podId: intent.podId, shipId: avatar.frame.supportId,
          ...(invitee.frame.regionId !== regionId && { hostRegionId: regionId }), ...(offlineDeath !== null && { offlineDeath }) } }) }
      }
      case 'review-transfer': {
        const result = await invitations.review(context, { runId, proposalId: intent.proposalId }, intent.decision)
        return { result, ...(['rejected', 'unavailable'].includes(result.kind) &&
          avatar.transferRequest?.proposalId === intent.proposalId && { change: withoutRequest(runId) }) }
      }
      case 'confirm-transfer-death': {
        const { runId: invitee, proposalId, offlineRunId } = intent
        const result = await invitations.confirmOfflineDeath(context, { runId: invitee, proposalId }, offlineRunId, true)
        const offered = avatarOf({ _id: invitee }), offer = offered?.transferRequest
        if (result.kind !== 'confirmed' || offer?.proposalId !== proposalId) return { result }
        const { offlineDeath, ...confirmed } = offer
        return { result, ...changed({ ...offered!, transferRequest: confirmed }) }
      }
      case 'move-items':
      case 'move-gear': {
        const { kind, ...request } = intent
        const shipId = avatar.frame.supportId, live = commit.effect.machines[shipId]
        requireAwake(avatar)
        if (posture(avatar) !== 'standing' || !walking.reaches(avatar, shipId, fixtureOf(request.containerId, shipId))) throw Error('Storage is out of reach')
        if (!live || !storeUsable(live.machines, request.containerId, shipId)) throw Error('Storage is out of use')
        const run = await requireLive(avatar, session)
        const { carried, stored } = await items.transfer(carrier(run), shipId, { ...request,
          carriedRevision: Number(request.carriedRevision), storedRevision: Number(request.storedRevision) }, session)
        return { result: { ...request, kind: kind === 'move-items' ? 'items-moved' : 'gear-moved', carriedRevision: String(carried.revision), storedRevision: String(stored.revision) },
          change: { cargo: [{ runId, ...carried }], stored: [stored] } }
      }
      case 'take-loot':
      case 'take-loot-gear': {
        const { kind, lootId, lootRevision, carriedRevision, ...item } = intent
        requireAwake(avatar)
        if (!Object.hasOwn(lying, lootId)) throw Error('Nothing lies here')
        const run = await requireLive(avatar, session)
        const taken = await refusing(() => recovery.take(context, { lootId: lootRecordId(lootId), runId, presenceRevision, lootRevision: Number(lootRevision),
          carriedRevision: Number(carriedRevision), item: 'gearId' in item ? { instanceId: item.gearId } : { definitionId: item.itemId, count: item.count } }))
        return { result: { kind: 'loot-taken', lootId, ...item, lootRevision: String(taken.lootRevision), carriedRevision: String(taken.carriedRevision) },
          change: { cargo: [{ runId, ...await items.carried(carrier(run), session) }], ...await loot.read([taken.lootId], session) } }
      }
      case 'invite-trade':
      case 'accept-trade':
      case 'offer-trade':
      case 'confirm-trade':
      case 'cancel-trade': {
        const run = await requireLive(avatar, session)
        const trading = { ...commit.effect.trading!, avatars: world.avatars }
        const step = await refusing(async () => decide(trading, context.tick.fence, runId, intent, () => 'trade:' + randomUUID()))
        if ('ended' in step) return { result: { kind: 'trade-ended', tradeId: step.ended.tradeId }, change: { tradeEnd: { trade: step.ended, outcome: 'ended' } } }
        if ('trade' in step) return { result: { kind: 'trade-changed', tradeId: step.trade.tradeId, tradeRevision: String(step.trade.revision) }, change: { trade: step.trade } }
        const { agreed } = step, otherId = agreed.between.find(id => id !== runId)!
        const other = await requireLive(world.avatars[otherId]!, session)
        const [inviter, invited] = agreed.between[0] === runId ? [run, other] : [other, run]
        const [first, second] = await settleTrade(items, agreed, [carrier(inviter), carrier(invited)], session)
        return { result: { kind: 'traded', tradeId: agreed.tradeId, carriedRevision: String((run === inviter ? first : second).revision) },
          change: { cargo: [{ runId: inviter._id, ...first }, { runId: invited._id, ...second }], tradeEnd: { trade: agreed, outcome: 'completed' } } }
      }
      case 'drop-items':
      case 'drop-gear': {
        const { kind, carriedRevision, ...item } = intent
        const { frame } = avatar, { tick } = context
        requireAwake(avatar)
        if (posture(avatar) !== 'standing') throw Error('Only a standing character can drop things')
        if (!await ports.validateFrame(frame, tick, session)) throw Error('Nothing can lie here')
        let dropped: Loot | undefined
        const { result, change } = await rearrange(avatar, 'dropped', carriedRevision, session, ({ inventory }) => {
          const split = splitLoad(inventory, item)
          dropped = split.dropped
          return { inventory: split.inventory }
        })
        const id = await placeDropped(db, dropped!, { runId, operationId, tick, frame, proofId: 'avatar:' + runId + ':' + tick.tick }, session)
        return { result: { ...result, ...item, lootId: lootEntityId(id) }, change: { ...change, ...await loot.read([id], session) } }
      }
      case 'load-fuel':
      case 'take-fuel': {
        const { slot } = intent
        return useMachines(avatar, 'core', intent.kind === 'load-fuel' ? { kind: 'load', slot, itemId: intent.itemId } : { kind: 'take', slot },
          intent, commit)
      }
      case 'plan-locker':
      case 'supply-locker':
      case 'cancel-locker': {
        const { carriedRevision, shipRevision, ...request } = intent
        return useMachines(avatar, 'locker', request, intent, commit)
      }
      case 'start-job': {
        const { machine, recipeId } = intent
        return useMachines(avatar, machine, { kind: 'start', machine, recipeId }, intent, commit)
      }
      case 'repair-suit': {
        const { gearId, amount } = intent
        return useMachines(avatar, 'bench', { kind: 'repair', gearId, amount }, intent, commit)
      }
      case 'repair-module': {
        const { module, minerals } = intent
        // The Core pauses for the repair. Coasting uses no thrust, so only a flight program keeps the thrusters busy.
        if (module === 'thruster' && commit.effect.world.ships[avatar.frame.supportId]?.flight?.program) throw Error('Thrusters are in use')
        return useMachines(avatar, module === 'thruster' ? 'cockpit' : module, { kind: 'repair-module', module, minerals }, intent, commit)
      }
      case 'upgrade-module': {
        const { module, property, level } = intent
        // Thrusters are out of use during the work, so a ship that is away from its site keeps them.
        if (module === 'thruster' && commit.effect.world.ships[avatar.frame.supportId]?.flight) throw Error('Thrusters are in use')
        return useMachines(avatar, module === 'thruster' ? 'cockpit' : module, { kind: 'upgrade-module', module, property, level }, intent, commit)
      }
      case 'place-gear':
      case 'switch-suit': {
        const { gearId, carriedRevision } = intent
        requireAwake(avatar)
        if (posture(avatar) !== 'standing' || avatar.frame.kind !== 'ship-local') throw Error('Gear can only be changed standing inside a Scout')
        return rearrange(avatar, intent.kind, carriedRevision, session, ({ inventory }) => {
          const { equipment } = inventory
          const from = equipment?.instances.find(({ id }) => id === gearId)?.location
          if (!equipment || !from) throw Error('Equipment is not carried')
          return { inventory: { ...inventory, equipment: applyGearCommand(equipment, intent.kind === 'place-gear'
            ? { kind: 'move', id: gearId, from, to: intent.to }
            : { kind: 'switch', id: gearId, from, equippedId: intent.wornId, unequipTo: { kind: 'inventory' } }) } }
        })
      }
      case 'send-stabilizer':
      case 'take-stabilizer': return moveStabilizer(avatar, intent, commit)
      case 'start-flight':
      case 'cancel-flight': return planFlight(avatar, intent, commit)
      case 'start-free':
      case 'queue-free':
      case 'drop-queued':
      case 'resume-queue': return flyFree(avatar, intent, operationId, commit)
      case 'eat': {
        const { itemId, carriedRevision } = intent
        if (itemId !== RATION_ID) throw Error('Item is not food')
        const { result, change } = await rearrange(avatar, intent.kind, carriedRevision, session, ({ inventory }) =>
          ({ inventory: removeCountItem(inventory, itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }))
        return { result, change: { ...change, fed: runId } }
      }
      case 'record-mark': {
        const { name, note, landmarkId } = intent
        const mark = fieldwork.mark(avatar, name, note, landmarkId)
        const revision = await journals.keep(await requireLive(avatar, session), mark, session)
        return { result: { kind: 'marked', mark, revision: String(revision) }, change: { noted: { runId, revision, mark } } }
      }
      case 'record-route': {
        const { routesRevision, kind: _, ...request } = intent
        const ship = avatar.ownedShipId === undefined ? undefined : commit.effect.world.ships[avatar.ownedShipId]
        if (!avatar.seated || !ship || avatar.frame.supportId !== ship.shipId) throw Error('Only the seated owner can plot a route')
        const plotted = plotRoute(request, { scan: commit.effect.sensed!.scans[ship.shipId], shipM: shipM(ship), tick: context.tick.tick,
          frameId: planetFrameId, catalogRevision: publication.revision })
        const { revision, route } = await journals.route(await requireLive(avatar, session), Number(routesRevision), plotted, session)
        return { result: { kind: 'route-recorded', route, revision: String(revision) }, change: { noted: { runId, revision, route } } }
      }
      case 'deploy-marker': {
        const { name, placeId, carriedRevision } = intent
        requireAwake(avatar)
        const spot = fieldwork.spot(avatar, placeId)
        const { result, change } = await rearrange(avatar, 'marker-deployed', carriedRevision, session, fieldwork.spendKit)
        const marker = await markers.place({ runId, name, ...spot }, context.tick, session)
        return { result: { ...result, markerId: marker.markerId, name: marker.name }, change: { ...change, marker } }
      }
      case 'rename-marker': {
        const { markerId, name, markerRevision } = intent
        await requireLive(avatar, session)
        const marker = await markers.rename(runId, markerId, name, Number(markerRevision), session)
        return { result: { kind: 'marker-renamed', markerId, name: marker.name, markerRevision: String(marker.revision) }, change: { marker } }
      }
      case 'upgrade-tool': {
        const { recipeId, carriedRevision } = intent
        const shipId = avatar.frame.supportId
        requireAwake(avatar)
        if (posture(avatar) !== 'standing' || !walking.reaches(avatar, shipId, 'bench') ||
            !await ships.findOne({ _id: shipKey(regionId, shipId), 'craftingGrants.actorId': avatar.actorId }, { session })) {
          throw Error('Gear Bench is out of reach')
        }
        return rearrange(avatar, intent.kind, carriedRevision, session, ({ inventory, toolUpgrades = [] }) => {
          const recipe = nextToolUpgrade(toolUpgrades)
          if (recipe?.id !== recipeId) throw Error('Tool upgrade is unavailable')
          return { toolUpgrades: [...toolUpgrades, recipeId], inventory: Object.entries(recipe.ingredients).reduce((load, [itemId, count]) =>
            removeCountItem(load, itemId, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), inventory) }
        })
      }
      case 'claim-output': {
        const { machine, jobId } = intent
        return useMachines(avatar, machine, { kind: 'claim', machine, jobId }, intent, commit)
      }
      case 'commit-transfer': {
        const result = await transfer.commit(context, { runId, proposalId: intent.proposalId })
        const { transferRequest, seated, ...rest } = avatar
        const moved: Avatar = { ...rest, frame: result.frame, presenceRevision: result.presenceRevision }
        if (result.frame.regionId !== regionId) return { result, change: { removed: [runId], ...await loot.read([result.lootId], session) },
          elsewhere: await partner!.region.arrived(moved, result.offlineOutcome?.lootId, session) }
        const run = (await runs.findOne({ _id: runId }, { session }))!
        const pod = (await assignedPodOf(runId, session))!
        return { result, change: { ...await resting(runId, session), assigned: { runId, pod: { podId: pod._id, shipId: pod.shipId } }, ...await loot.read([result.lootId, result.offlineOutcome?.lootId], session), cargo: [{ runId, ...await items.carried(carrier(run), session) }],
          avatars: [moved] } }
      }
    }
  }

  /** What this region learns of a character that a transfer brought here from another one. Like an entry, it reads everything again. */
  async function arrived(avatar: Avatar, lootId: string | undefined, session: ClientSession): Promise<WorldChange> {
    const { runId } = avatar
    const run = (await runs.findOne({ _id: runId, version: 1, status: 'alive' }, { session }))!
    const { _id: podId, shipId } = (await assignedPodOf(runId, session))!
    return { ...await resting(runId, session), assigned: { runId, pod: { podId, shipId } }, ...await loot.read([lootId], session),
      cargo: [{ runId, ...await items.carried(carrier(run), session) }], access: { runId, storage: await items.stored(regionId, run.actorId, session) },
      journal: { runId, ...await journals.read(run, session) }, avatars: [avatar] }
  }

  /** Inventory rules refuse what does not fit, or does not exist, with a RangeError. */
  async function refusing<Taken>(take: () => Promise<Taken>) {
    try { return await take() } catch (error) {
      throw error instanceof RangeError ? new OperationRejected(error.message, { cause: error }) : error
    }
  }

  /** An exhausted character can still walk, use doors and rest in its pod. */
  function requireAwake(avatar: Avatar) {
    if (!abilities(avatar).canWork) throw Error('Character is too exhausted to work')
  }

  /** Keep the condition of a character that leaves the world alive, so that its time away counts as rest. */
  async function retire({ runId, vitals, exposure: { meters } = {}, damagedAt }: Avatar, session: ClientSession) {
    if (vitals) await runs.updateOne({ _id: runId, version: 1, status: 'alive' },
      { $set: { vitals, ...(meters && { exposure: meters }), ...(damagedAt !== undefined && { damagedAt }) }, ...(!meters && { $unset: { exposure: '' } }) }, { session })
  }

  /** Commit the module wear of everyone whose inventory this outcome can move, before it does. */
  async function settleWear({ request, world, trading }: LifecycleEffect, session: ClientSession) {
    // Both loads change when a trade settles.
    const traders = request.kind === 'intent' && request.intent.kind === 'confirm-trade' ? trading?.trades[request.intent.tradeId]?.between : undefined
    for (const { runId, actorId, accountId, ownedShipId, frame, exposure } of Object.values(world.avatars)) {
      const involved = request.kind === 'crash' ? frame.supportId === request.shipId
        : request.kind !== 'hold' && request.kind !== 'pod-failure' && request.kind !== 'expire-loot' && request.kind !== 'orbital-wreck' && request.kind !== 'check-offer' && request.kind !== 'start-queued' && accountId === ('avatar' in request ? request.avatar : request).accountId
      if (!(involved || traders?.includes(runId)) || !exposure?.wear || !ownedShipId) continue
      await items.wear({ characterId: runId, actorId, regionId, shipId: ownedShipId }, inventory => wornInventory(inventory, exposure.wear), session)
    }
  }

  /** Settle one change that only concerns the character's own load. */
  async function rearrange(avatar: Avatar, kind: string, carriedRevision: string, session: ClientSession,
    change: Parameters<typeof items.rearrange>[3]): Promise<{ result: Result; change: WorldChange }> {
    const { runId } = avatar
    const run = await requireLive(avatar, session)
    const carried = await items.rearrange(carrier(run), Number(carriedRevision), session, change)
    return { result: { kind, carriedRevision: String(carried.revision) }, change: { cargo: [{ runId, ...carried }] } }
  }

  /** Machines pay for flight, so a recovered outcome of a flying ship holds both. So do ships that stabilizers link. */
  const flownWith = ({ world, machines }: FlightFacts, shipId: string): Pick<WorldChange, 'flown' | 'powered'> => {
    const ships = hullsOf(world), ship = ships[shipId], docked = ship?.flight?.docked, linked = linkedShips(ships, shipId)
    return ship?.flight ? { flown: [ship, ...docked === undefined ? [] : [ships[docked]!], ...linked],
      ...(linked.length && { powered: linked.flatMap(({ shipId }) => machines[shipId] ?? []) }) } : {}
  }

  /** Settle one request to a machine of the ship the character stands in, together with the live progress it builds on. */
  async function useMachines(avatar: Avatar, fixture: 'core' | 'cockpit' | 'storage' | 'locker' | 'pod' | Machine, request: MachineRequest,
    { kind, carriedRevision, shipRevision }: { readonly kind: string; readonly carriedRevision: string; readonly shipRevision: string },
    { session, tick, effect }: Commit): Promise<{ result: Result; change: WorldChange }> {
    const { runId, frame: { supportId } } = avatar
    requireAwake(avatar)
    if (posture(avatar) !== 'standing' || !walking.reaches(avatar, supportId, fixture)) throw Error('Ship machine is out of reach')
    const live = effect.machines[supportId]
    if (!live) throw Error('Ship machines are unavailable')
    const run = await requireLive(avatar, session)
    const settled = await machinery.settle(carrier(run), live, request,
      { carriedRevision: Number(carriedRevision), shipRevision: Number(shipRevision) }, tick, session)
    return { result: { kind, shipId: supportId, carriedRevision: String(settled.carried.revision), shipRevision: String(settled.revision) },
      change: { cargo: [{ runId, ...settled.carried }], stored: settled.stored, machines: [settled.live], ...flownWith(effect, supportId) } }
  }

  /** What lies on the deck of a ship flies along like its cargo. */
  const deckGrams = ({ loot }: FlightFacts, shipId: string) => Object.values(loot).reduce((grams, { frame, contents }) =>
    frame.kind === 'ship-local' && frame.supportId === shipId ? grams + contents.grams : grams, 0)

  /** Only the seated owner of a closed, powered Scout can plan or start its flight. */
  function pilotedShip(avatar: Avatar, effect: FlightFacts) {
    const shipId = avatar.ownedShipId
    const ship = shipId === undefined ? undefined : effect.world.ships[shipId], live = shipId === undefined ? undefined : effect.machines[shipId]
    if (!avatar.seated || !ship || !live || avatar.frame.supportId !== ship.shipId) throw Error('Only the seated owner can fly a Scout')
    requireAwake(avatar)
    if (ship.door !== 'closed') throw Error('Close the entry door first')
    return { shipId: ship.shipId, ship, live }
  }

  /** A ship's record, and what is aboard. */
  async function loadedShip(effect: FlightFacts, shipId: string, session: ClientSession) {
    const committed = await ships.findOne({ _id: shipKey(regionId, shipId) }, { session })
    if (!committed) throw Error('Ship is unavailable')
    return { committed, goodsKg: (aboardGrams({ stores: committed.state.stores, machines: effect.machines[shipId]!.machines }) + deckGrams(effect, shipId)) / 1000 }
  }

  /** A change of what a ship still has to fly, together with the ship and its machines as the change found them. */
  const requeued = (effect: FlightFacts, shipId: string, edit: QueueEdit): WorldChange => {
    const { powered = [], ...flown } = flownWith(effect, shipId), live = effect.machines[shipId]
    return { queues: [{ shipId, edit }], ...flown, powered: live && flown.flown ? [...powered, live] : powered }
  }

  /** Look ahead at a free program. What the ship still has must pay for it and for the way back to the default orbit. */
  async function prepareFree(ship: LandedShip, program: FreeProgram, id: string, when: string | undefined, { session, effect }: Planning) {
    const { machines } = effect.machines[ship.shipId]!, { goodsKg } = await loadedShip(effect, ship.shipId, session)
    const known = scanner.shown(effect.sensed!, ship.shipId).map(({ shipId: subject }) => subject)
    const ready = await flights.free(ship, program, goodsKg, { ships: hullsOf(effect.world), known, id, when })
    if (typeof ready === 'string' || 'inTheWay' in ready) return ready
    const { reserveQ, returnQ } = ready.forecast
    return Math.min(machines.power.freeQ, energyLeft(machines.modules, 'thruster')) < ready.queuedQ + reserveQ + returnQ ? 'no-way-back' : ready
  }
  type Ready = Exclude<Awaited<ReturnType<typeof prepareFree>>, string | { inTheWay: string }>

  /** Set the energy of a program aside and start it. */
  async function startFree(run: Run, ship: LandedShip, live: LiveMachines, { flight, forecast: { reserveQ } }: Ready, shipRevision: number | null, { session, tick, effect }: Planning) {
    const reserved = reserveQ ? await machinery.setAside(carrier(run), live, reserveQ, shipRevision, tick, session)
      : await machinery.giveBack(carrier(run), live, shipRevision, false, tick, session)
    return { shipRevision: String(reserved.revision),
      change: { ...flownWith(effect, ship.shipId), ships: [{ ...ship, flight }], machines: [reserved.live], stored: reserved.stored } satisfies WorldChange }
  }

  /** The character that wants to fly. A forecast changes nothing, so it does not need the lock that ties a change to the session. */
  async function pilot(avatar: Avatar, intent: FlightIntent | FreeIntent, session: ClientSession) {
    if (!isForecast(intent)) return requireLive(avatar, session)
    const run = await runs.findOne({ _id: avatar.runId, version: 1, status: 'alive' }, { session })
    if (!run) throw Error('Live character is unavailable')
    return run
  }

  /** Answer a forecast from the world at one tick. Nothing is written, and starting the flight decides everything again. */
  async function forecast(intent: ForecastIntent, avatar: Avatar, tick: SimulationTick, state: OnlineState): Promise<Result | null> {
    const { connectionId } = avatar
    const { avatars, ships, wrecks, stationM, machines, loot, scans, sightings } = state
    const operationId = 'forecast'
    try {
      if (avatar.vitals?.health === 0) throw Error('Character is dying')
      const effect = { world: { avatars, ships, wrecks, ...(stationM && { stationM }) }, machines, loot, sensed: { scans, sightings } }
      return await db.client.withSession({ snapshot: true }, async session => {
        const facts = { session, tick: { fence: tick.fence, tick: tick.tick }, epoch: tick.epoch, effect }
        return (await (intent.kind === 'forecast-free' ? flyFree(avatar, intent, operationId, facts) : planFlight(avatar, intent, facts))).result
      })
    } catch (error) {
      if (!(error instanceof Error) || error.constructor !== Error && !(error instanceof OperationRejected)) throw error
      log('info', 'core.request_denied', { connectionId, intent: intent.kind, tick: tick.tick }, error)
      return null
    }
  }

  /** Forecast or start a free program, or change the queue of those that start later. */
  async function flyFree(avatar: Avatar, intent: FreeIntent, operationId: string, commit: Planning): Promise<{ result: Result; change?: WorldChange }> {
    const { session, tick, effect } = commit, { shipId, ship, live } = pilotedShip(avatar, effect)
    const run = await pilot(avatar, intent, session), { revision, entries } = autopilotOf(ship)
    if ('queueRevision' in intent && Number(intent.queueRevision) !== revision) throw Error('Stale flight queue revision')
    const changed = (edit: QueueEdit) => ({ result: { kind: intent.kind, queueRevision: String(revision + 1) }, change: requeued(effect, shipId, edit) })
    if (intent.kind === 'resume-queue') {
      if (autopilotOf(ship).held === undefined) throw Error('The queue is not held')
      return changed({ kind: 'resume' })
    }
    if (intent.kind === 'drop-queued') {
      const { programId } = intent
      if (programId === undefined ? !entries.length : !entries.some(({ id }) => id === programId)) throw Error('This program is not queued')
      return changed({ kind: 'drop', ...(programId !== undefined && { id: programId }) })
    }

    const shown = scanner.shown(effect.sensed!, shipId)
    const refuse = (reason: Hold) => {
      const why = holdView(reason, subject => shown.find(({ shipId }) => shipId === subject)!.id)
      if (intent.kind !== 'forecast-free') throw Error('This program cannot start: ' + why.reason)
      return { result: { kind: 'free-refused', ...why } as const }
    }
    let hidden = false
    // Players know others only as contacts of their scanner.
    const program = programFrom(intent.program, targetId => {
      const target = shown.find(({ id, unknown }) => id === targetId && !unknown)
      hidden ||= !target
      return target?.shipId ?? targetId
    })
    if (!isFreeProgram(program)) throw Error('This program is not possible')
    if (hidden) return refuse('no-target')
    const start = intent.kind === 'queue-free' ? intent.start : intent.kind === 'forecast-free' ? intent.when : undefined
    if (start !== undefined && start !== 'next') {
      const at = BigInt(start), now = BigInt(tick.tick), last = entries.reduce((last, { startTick }) => startTick ?? last, '0')
      if (at <= now || at > now + BigInt(AUTOPILOT.farthestTicks)) throw Error('A program starts within the next seven days')
      if (at < BigInt(last)) throw Error('Queued programs start in their order')
    }
    if (start !== undefined && entries.length >= AUTOPILOT.mostPrograms) throw Error('The queue is full')
    if (intent.kind === 'queue-free') {
      if (!flights.canQueue(ship)) return refuse('busy')
      const entry: QueuedProgram = { id: operationId, runId: run._id, program, ...(start !== 'next' && { startTick: start }) }
      const { result, change } = changed({ kind: 'add', entry })
      return { result: { ...result, id: operationId }, change }
    }
    const ready = await prepareFree(ship, program, operationId, start, commit)
    if (typeof ready === 'string' || 'inTheWay' in ready) return refuse(ready)
    const { seconds, thrustQ, reserveQ, returnQ, ended, path, lap } = ready.forecast
    const quoted = { program: program.kind, startTick: ready.flight.tick, seconds, energyJ: Math.ceil(thrustQ / 60), reserveJ: Math.ceil(reserveQ / 60), returnJ: Math.ceil(returnQ / 60), ended,
      freeJ: Math.floor((live.machines.power.freeQ - ready.queuedQ) / 60), thrusterWear: thrustQ / 60 / SCOUT_MODULE_BALANCE.thrusterLifeJ * SCOUT_MODULE_BALANCE.points }
    if (intent.kind === 'forecast-free') {
      // Whole metres from the planet's centre, and seconds after the start.
      const places = (way: typeof path) => way.map(([seconds, at]) => [Math.round(seconds * 10) / 10, ...at.map(Math.round)])
      return { result: { kind: 'free-forecast', ...quoted, path: places(path), lap: places(lap) } }
    }
    const { shipRevision, change } = await startFree(run, ship, live, ready, Number(intent.shipRevision), commit)
    return { result: { kind: 'free-started', id: operationId, ...quoted, shipRevision }, change }
  }

  /** Start the next queued program with the mass, energy, target and traffic of now. Its owner need not be there. What cannot start
   * holds the queue. */
  async function startQueued({ shipId, programId }: QueuedStartRequest, commit: Commit): Promise<{ result: Result; change: WorldChange }> {
    const { session, effect } = commit, ship = effect.world.ships[shipId]!, live = effect.machines[shipId], [entry] = autopilotOf(ship).entries
    const settled = (kind: string, edit: QueueEdit) => ({ result: { kind, shipId, programId }, change: requeued(effect, shipId, edit) })
    const run = await runs.findOne({ _id: entry!.runId, version: 1, status: 'alive', ownedShipId: shipId }, { session })
    if (!run) return settled('queue-dropped', { kind: 'drop' })
    const hold = (why: Hold) => settled('queue-held', { kind: 'hold', why })
    if (ship.door !== 'closed') return hold('door-open')
    if (!live) return hold('busy')
    const ready = await prepareFree(ship, entry!.program, programId, undefined, commit)
    if (typeof ready === 'string' || 'inTheWay' in ready) return hold(ready)
    const { change } = await startFree(run, ship, live, ready, null, commit)
    return { result: { kind: 'queued-started', shipId, programId }, change: { ...change, queues: [{ shipId, edit: { kind: 'drop', id: programId } }] } }
  }

  /** Forecast, start or cancel a flight between the ground, the default orbit, other ships and the station. Cancelling also ends a free program. */
  async function planFlight(avatar: Avatar, intent: FlightIntent, { session, tick, epoch, effect }: Planning): Promise<{ result: Result; change?: WorldChange }> {
    const { shipId, ship, live } = pilotedShip(avatar, effect)
    const run = await pilot(avatar, intent, session)
    if (intent.kind === 'cancel-flight') {
      const flight = ship.flight && flights.cancel(ship.flight)
      if (!flight) throw Error('This flight cannot stop safely now')
      const settled = await machinery.giveBack(carrier(run), live, Number(intent.shipRevision), !!flight.program, tick, session)
      return { result: { kind: 'flight-cancelled', shipRevision: String(settled.revision) },
        change: { ...flownWith(effect, shipId), ships: [flights.stopped(ship, flight)], machines: [settled.live], stored: settled.stored } }
    }
    const { program } = intent
    // Both would fly the ship.
    if (autopilotOf(ship).entries.length && !['undocking', 'steadying'].includes(program)) throw Error('Take the queued programs out first')
    // The units would hold on to a hull that flies away, or be crushed at a port.
    if (ship.units?.length && !['undocking', 'steadying'].includes(program)) throw Error('Take the stabilizers off the hull first')
    const { committed, goodsKg } = await loadedShip(effect, shipId, session)
    let site: Vec3 | undefined
    if (intent.site && program !== 'landing') throw Error('Only a landing has a site')
    if (intent.site) {
      const home = committed.state.starter.landed.position, chosen = intent.site === 'home' ? home : source.terrain.groundM(intent.site)
      // The site that the ship left still belongs to it.
      if (distance(chosen, ship.frame.position) > 0) {
        const lying = Object.values(await wrecks(session)).map(({ frame }) => frame.position)
        const reason = sites.refuse(effect.world, effect.loot, tick.fence, shipId, chosen, lying, intent.site === 'home')
        if (reason && intent.kind === 'forecast-flight') return { result: { kind: 'site-refused', reason, site: intent.site } }
        if (reason) throw Error('This site is not suitable for landing')
        site = chosen
      }
    }
    const { targetId } = intent
    // The other one of two ships that come apart starts to drift by itself.
    const hulls = hullsOf(effect.world), { docked } = ship.flight ?? {}
    // The opening of a wreck has no door that would keep people out of it.
    if (program === 'undocking' && Object.values(effect.world.avatars).some(({ frame: { kind, supportId, position: [x, , z] } }) =>
      kind === 'wreck-local' && supportId === docked && occupiesScoutEntry([x, z]))) throw Error('Someone stands in the opening of the wreck')
    const [apart, freed] = program === 'undocking' ? flights.undock(ship, hulls, docked !== undefined && Object.hasOwn(effect.world.wrecks, docked)) : []
    const around = freed ? { ...hulls, [freed.shipId]: freed } : hulls
    if ((targetId === undefined) !== (program !== 'meeting')) throw Error('Exactly a meeting has a target')
    const flight = apart ?? (program === 'steadying' ? flights.steady(ship) : program === 'docking' ? flights.dock(ship, around) : program === 'meeting' ? flights.meet(ship, scanner.subjectOf(effect.world, ship.shipId, targetId!), around)
      : flights.prepare(ship, program as FlightKind, goodsKg, { ...tick, epoch }, site))
    if (!flight) throw Error(program === 'takeoff' ? 'Ship is already away' : 'Landing starts from a verified orbit')
    if (typeof flight === 'string') {
      if (intent.kind === 'forecast-flight') return { result: { kind: 'meeting-refused', reason: flight, ...(targetId !== undefined && { targetId }) } }
      throw Error('Nobody can fly there now')
    }
    const forecast = await flights.forecast(flight, around)
    if (!forecast) throw Error('No safe flight was found')
    const { seconds, thrustQ, reserveQ, touchdownMps } = forecast
    const quoted = { program, ...(intent.site && { site: intent.site }), ...(targetId !== undefined && { targetId }), seconds, energyJ: Math.ceil(thrustQ / 60), reserveJ: Math.ceil(reserveQ / 60),
      thrusterWear: thrustQ / 60 / SCOUT_MODULE_BALANCE.thrusterLifeJ * SCOUT_MODULE_BALANCE.points, ...(touchdownMps !== undefined && { touchdownMps }) }
    if (intent.kind === 'forecast-flight') return { result: { kind: 'flight-forecast', ...quoted, freeJ: Math.floor(live.machines.power.freeQ / 60) } }
    if (energyLeft(live.machines.modules, 'thruster') < reserveQ) throw Error('The thrusters are too worn for this flight')
    const reserved = await machinery.setAside(carrier(run), live, reserveQ, Number(intent.shipRevision), tick, session)
    return { result: { kind: 'flight-started', ...quoted, shipRevision: String(reserved.revision) },
      change: { ...flownWith(effect, shipId), ships: [{ ...ship, flight }, ...freed ? [freed] : []], machines: [reserved.live], stored: reserved.stored } }
  }

  /** Send a stored stabilizer to the hull beside the own ship, or take one off that hull or the own one. */
  async function moveStabilizer(avatar: Avatar, intent: Extract<Intent['intent'], { kind: 'send-stabilizer' | 'take-stabilizer' }>, { session, tick, effect }: Commit):
    Promise<{ result: Result; change: WorldChange }> {
    const { gearId } = intent, shipRevision = Number(intent.shipRevision), ships = hullsOf(effect.world), shipId = avatar.ownedShipId
    const ship = shipId === undefined ? undefined : ships[shipId], live = shipId === undefined ? undefined : effect.machines[shipId]
    if (!avatar.seated || !ship || !live || avatar.frame.supportId !== shipId) throw Error('Only the seated owner can move stabilizers')
    requireAwake(avatar)
    const beside = besideShip(ships, shipId), hull = intent.kind === 'take-stabilizer' && ship.units?.some(({ id }) => id === gearId) ? ship : beside
    if (!hull) throw Error('Nothing is beside this ship')
    const mount = intent.kind === 'send-stabilizer' ? intent.mount : hull.units?.find(({ id }) => id === gearId)?.mount
    if (mount === undefined || !Object.hasOwn(SCOUT_MOUNTS, mount) || hull !== ship && !reachesMount(ship, hull, mount)) throw Error('This place on the hull is out of reach')
    if (intent.kind === 'send-stabilizer' && hull.stabilizers !== 'allowed') throw Error('The owner of the other ship does not allow stabilizers')
    const run = await requireLive(avatar, session), hullId = hull.shipId, units = hull.units ?? []
    const custody = { hullId, gearId, shipRevision, wreck: Object.hasOwn(effect.world.wrecks, hullId) }
    const moved = intent.kind === 'send-stabilizer' ? await stabilizers.send(carrier(run), live, { ...custody, mount }, units, tick, session)
      : await stabilizers.take(carrier(run), live, custody, units, tick, session)
    return { result: { kind: intent.kind === 'send-stabilizer' ? 'stabilizer-sent' : 'stabilizer-taken', gearId, mount, shipRevision: String(moved.revision) },
      change: { ...flownWith(effect, shipId), machines: [moved.live], stored: moved.stored, hulls: [{ shipId: hullId, units: moved.hull }] } }
  }

  /** Join this transaction to the account's live session and the character's current presence. */
  async function requireLive({ runId, accountId, sessionId, presenceRevision }: Avatar, session: ClientSession) {
    if (!await lockGameplaySession(db, session, accountId, sessionId, clock.now())) throw new OperationRejected('Live session required')
    const run = await runs.findOne({ _id: runId, version: 1, status: 'alive' }, { session })
    if (!run) throw Error('Live character is unavailable')
    await presence.requireOnline(run, session, sessionId, presenceRevision)
    return run
  }

  /** The character that a pod is assigned to, and whether it sleeps there offline. */
  async function holderOf(podId: string, session: ClientSession) {
    const runId = (await bindings.findOne({ podId, active: true }, { session }))?.runId
    return { runId, asleep: runId !== undefined && (await presences.findOne({ _id: runId }, { session }))?.state === 'offline' }
  }

  /** Enter a pod that is not the character's own, which makes it so. If someone sleeps in it offline, that kills them,
   * so the first request changes nothing and only returns a confirmation to give. */
  async function claimPod(avatar: Avatar, podId: string, confirmationId: string | undefined, { sessionId, ...context }: GameplayContext, session: ClientSession):
    Promise<{ result: Result; change?: WorldChange }> {
    const { runId } = avatar
    await requireLive(avatar, session)
    const pod = await pods.findOne({ _id: podId, version: 1 }, { session })
    if (!pod || !operationalPod(livePod(pod))) throw Error('Only an operational pod can be claimed')
    const { shipId, frame, revision } = pod
    const claim = { kind: 'claim' as const, podId, expectedPodRevision: revision }
    if (confirmationId === undefined && (await holderOf(podId, session)).asleep) {
      const { confirmationId } = await podLoss.prepare(context, claim)
      return { result: { kind: 'confirm-claim', podId, confirmationId } }
    }
    const { terminalRunId } = await podLoss.commit(context, claim, confirmationId)
    return { result: { kind: 'in-pod', podId, claimed: true }, change: { avatars: [{ ...avatar, frame }], assigned: { runId, pod: { podId, shipId } },
      ...(terminalRunId && { pods: [{ shipId, sleeper: null }], ...await loot.read([terminalRunId], session) }) } }
  }

  /** End the assignment of a pod, so that nobody has it. It also works on a pod that is broken or in use. The same warning as for a claim comes first. */
  async function unassignPod(avatar: Avatar, podId: string, confirmationId: string | undefined, { sessionId, ...context }: GameplayContext, session: ClientSession):
    Promise<{ result: Result; change?: WorldChange }> {
    await requireLive(avatar, session)
    const pod = await pods.findOne({ _id: podId, version: 1 }, { session })
    if (!pod) throw Error('Pod is unavailable')
    const { shipId, revision } = pod, { runId, asleep } = await holderOf(podId, session)
    const release = { kind: 'unassign' as const, podId, expectedPodRevision: revision }
    if (asleep && confirmationId === undefined) {
      const { confirmationId } = await podLoss.prepare(context, release)
      return { result: { kind: 'confirm-unassign', podId, confirmationId } }
    }
    const { terminalRunId } = await podLoss.commit(context, release, confirmationId)
    return { result: { kind: 'pod-unassigned', podId }, change: { assigned: { runId: runId!, pod: null },
      ...(terminalRunId && { pods: [{ shipId, sleeper: null }], ...await loot.read([terminalRunId], session) }) } }
  }

  /** An offline character dies with its pod, even if the pod could work again at the next tick. */
  async function failPod({ podId, shipId, runId }: PodFailureEvent, { sessionId, ...context }: GameplayContext, session: ClientSession):
    Promise<{ result: Result; change: WorldChange }> {
    const { revision } = (await pods.findOne({ _id: podId, version: 1 }, { session }))!
    const { terminalRunId } = await podLoss.commit(context, { kind: 'power', podId, expectedPodRevision: revision })
    if (terminalRunId !== runId) throw Error('Pod failure did not end its occupant')
    const { power } = (await pods.findOne({ _id: podId, version: 1 }, { session }))!
    return { result: { kind: 'pod-failed', podId, runId }, change: { pods: [{ shipId, sleeper: null, power }], ...await loot.read([runId], session) } }
  }

  async function settleGathered({ avatar, depositId, remaining, carriedRevision, work }: GatherRequest,
    session: ClientSession): Promise<{ result: Result; change: WorldChange }> {
    const { runId } = avatar
    const run = await requireLive(avatar, session)
    const deposit = gathering.deposits.find(({ id }) => id === depositId)!
    const settled = await items.gather(carrier(run), deposit, { remaining, carriedRevision }, session)
    return { result: { kind: 'gathered', runId, depositId, itemId: deposit.itemId, remaining: settled.remaining },
      change: { cargo: [{ runId, ...settled.carried }], gathered: { runId, depositId, remaining: settled.remaining, work } } }
  }

  /** Where the character is comes from this region's own state, so no session has to vouch for it. */
  async function settleVisit({ avatar: { runId, accountId }, revision, visit }: VisitRequest, session: ClientSession): Promise<{ result: Result; change: WorldChange }> {
    const next = await journals.visit({ _id: runId, accountId }, revision, visit, session)
    return { result: { kind: 'visited', runId, regionId: visit.regionId }, change: { noted: { runId, revision: next, visit } } }
  }

  async function settleAvatar(kind: 'disconnect' | 'expire' | 'die', avatar: Avatar, context: GameplayContext, session: ClientSession):
    Promise<{ result: Result; change: WorldChange }> {
    const { runId, presenceRevision } = avatar
    if (kind === 'die') {
      const result = await die(context, { runId, presenceRevision }, avatar.exposure?.harm ? 'hazard' : 'starvation')
      return { result, change: { removed: [runId], ...await loot.read([result.lootId], session) } }
    }
    if (kind === 'expire') {
      const result = await grace.expire(context, { runId, presenceRevision })
      await retire(avatar, session)
      return { result, change: { removed: [runId], ...await resting(runId, session), ...await loot.read([result.kind === 'terminal' ? result.outcome.lootId : result.lootId], session) } }
    }
    const result = await grace.disconnect(context, { runId, presenceRevision })
    const { transferRequest, ...rest } = unseat(avatar)
    return { result, change: { avatars: [{ ...rest, presenceRevision: result.presenceRevision,
      grace: { expiresAtTick: result.expiresAtTick } }] } }
  }

  /** End loot or a wreck whose lifetime is over. Nobody in the world is near, but someone whose connection an earlier
   * owner lost can still be in a wreck on the ground. They stay where they are. A ship that was left at a wreck in orbit drifts on alone. */
  async function expire(request: ExpiryRequest, { sessionId, ...context }: GameplayContext, { session, effect: { world } }: Commit):
    Promise<{ result: Result; change: WorldChange }> {
    const policyDigest = policy.digest
    if ('lootId' in request) {
      const { lootId, revision } = request
      const result = await retention.expire(context, { lootId: lootRecordId(lootId), revision, policyDigest })
      return { result: { kind: 'expired', ...result }, change: await loot.read([result.lootId], session) }
    }
    const { wreckId } = request
    const result = await retention.expireWreck(context, { wreckId, policyDigest })
    const inside = Object.values(world.avatars).filter(({ frame }) => frame.kind === 'wreck-local' && frame.supportId === wreckId)
    const left = Object.values(world.ships).flatMap(({ flight, ...ship }) => {
      if (flight?.docked !== wreckId) return []
      const { docked, ...free } = flight
      return [{ ...ship, flight: free }]
    })
    return { result: { kind: 'expired', ...result }, change: { gone: wreckId, ...(left.length && { ships: left }),
      avatars: inside.map(avatar => ({ ...avatar, frame: walking.outdoors(world, avatar.frame) })) } }
  }

  /** Keep or end an open pod offer after something that it depends on changed. */
  async function checkOffer({ avatar, proposalId, expired, witness, tick }: OfferCheckRequest, context: GameplayContext): Promise<{ result: Result; change: WorldChange }> {
    const result = await invitations.recheck(context, { runId: avatar.runId, proposalId }, { expired, tick })
    // A check that waited for another region can come after the offer has ended or the character has left.
    const now = avatarOf({ _id: avatar.runId })
    if (now?.transferRequest?.proposalId !== proposalId) return { result, change: {} }
    const { transferRequest, ...rest } = now
    return { result, change: { avatars: [result.kind === 'pending' ? { ...rest, transferRequest: { ...transferRequest!, witness } } : rest] } }
  }

  /** An abandoned Scout comes into view. */
  async function appear(request: OrbitalWreckRequest, { session, tick, epoch }: Commit): Promise<{ result: Result; change: WorldChange }> {
    const { operationId } = identify({ request })
    const change = await orbital.place(request, { operationId, tick, epochS: flights.secondsAt(epoch) }, session)
    return { result: { kind: 'orbital-wreck', wreckId: change.wreck!.wreckId }, change }
  }

  function identify({ request }: Pick<LifecycleEffect, 'request'>) {
    if (request.kind === 'hold') throw Error('A region that holds still decides nothing')
    if (request.kind === 'crash') {
      // A ship crashes once, so the ship itself identifies the outcome.
      return { accountId: request.shipId, operationId: 'crash:' + request.shipId, facts: { ...request } }
    }
    if (request.kind === 'pod-failure') {
      // A character dies once.
      return { accountId: request.shipId, operationId: 'pod-failure:' + request.runId, facts: { ...request } }
    }
    if (request.kind === 'expire-loot') {
      // Everything disappears once.
      const id = 'lootId' in request ? request.lootId : request.wreckId
      return { accountId: id, operationId: 'expire:' + id, facts: { ...request } }
    }
    if (request.kind === 'orbital-wreck') {
      const id = 'orbital-wreck:' + request.period
      return { accountId: id, operationId: id, facts: { ...request } }
    }
    if (request.kind === 'start-queued') {
      // Every try after a hold sees another revision.
      const { shipId, programId, revision } = request
      return { accountId: shipId, facts: { ...request }, operationId: 'start-queued:' + createHash('sha256').update(JSON.stringify([shipId, programId, revision])).digest('hex') }
    }
    if (request.kind === 'intent') {
      return { accountId: request.accountId, operationId: request.operationId, facts: request.intent }
    }
    const { accountId, runId, presenceRevision, connectionId } = request.avatar
    if (request.kind === 'check-offer') {
      const { proposalId, expired, tick } = request
      return { accountId, facts: { kind: request.kind, proposalId, expired, tick }, operationId: 'check-offer:' + proposalId + ':' + tick }
    }
    if (request.kind === 'gather') {
      const { depositId, remaining, carriedRevision } = request
      // Each item advances both balances, so one finished item can only ever settle under one identity.
      const facts = { kind: request.kind, connectionId, runId, depositId, remaining, carriedRevision }
      return { accountId, facts, operationId: 'gather:' + createHash('sha256').update(JSON.stringify(Object.values(facts))).digest('hex') }
    }
    if (request.kind === 'visit') {
      const { revision, visit: { regionId: visited } } = request
      const facts = { kind: request.kind, runId, revision, visited }
      return { accountId, facts, operationId: 'visit:' + createHash('sha256').update(JSON.stringify(Object.values(facts))).digest('hex') }
    }
    return { accountId, facts: { kind: request.kind, runId, presenceRevision },
      operationId: 'presence:' + createHash('sha256').update(JSON.stringify([request.kind, runId, presenceRevision])).digest('hex') }
  }

  async function commit(tick: SimulationTick, effect: LifecycleEffect, session: ClientSession): Promise<CriticalOutcome> {
    const { request } = effect
    const { accountId, operationId } = identify(effect)
    const live = { fence: tick.fence, tick: tick.tick }
    const context: GameplayContext = { accountId, operationId, regionId, tick: live,
      actorId: request.kind === 'intent' ? 'actor:' + accountId : 'avatar' in request ? request.avatar.actorId : accountId,
      sessionId: request.kind === 'intent' ? request.sessionId : 'avatar' in request ? request.avatar.sessionId : accountId }
    if (active) throw Error('Overlapping lifecycle settlement')
    const joint = 'joint' in request ? request.joint : undefined, partner = joint === undefined ? undefined : options.joint!.partner(joint)
    if (joint !== undefined && !partner) {
      if (request.kind === 'intent') throw new OperationRejected('The other region did not wait long enough')
      // The check comes again as long as there is a reason for it.
      return { kind: 'committed', receipt: '{}', recovery: '{}' }
    }
    active = { session, tick: live, epoch: tick.epoch, effect, ...(partner && { partner }) }
    try {
      await settleWear(effect, session)
      const settled: Settled = request.kind === 'hold' ? { result: {} } : request.kind === 'intent' ? await perform(request, context, active) :
        request.kind === 'crash' ? await crash(request.shipId, effect, context, session) :
        request.kind === 'pod-failure' ? await failPod(request, context, session) :
        request.kind === 'expire-loot' ? await expire(request, context, active) :
        request.kind === 'orbital-wreck' ? await appear(request, active) :
        request.kind === 'start-queued' ? await startQueued(request, active) :
        request.kind === 'check-offer' ? await checkOffer(request, context) :
        request.kind === 'gather' ? await settleGathered(request, session) :
        request.kind === 'visit' ? await settleVisit(request, session) :
        await settleAvatar(request.kind, request.avatar, context, session)
      const { result, change = {}, elsewhere } = settled
      return { kind: 'committed', receipt: JSON.stringify(result), recovery: recordOf(change, effect),
        ...(elsewhere && { elsewhere: elsewhereOf(partner!, effect, elsewhere) }) }
    } catch (error) {
      // Lifecycle rules refuse a player's request with a plain Error. Anything else, and any refusal of
      // the server's own presence events, suspends the owner instead of leaving the world undecided.
      if (request.kind === 'intent' && error instanceof Error && (error.constructor === Error || error instanceof OperationRejected)) {
        log('info', 'core.request_denied', { connectionId: request.connectionId, intent: request.intent.kind, tick: tick.tick }, error)
        throw error instanceof OperationRejected ? error : new OperationRejected(error.message)
      }
      throw error
    } finally { active = undefined }
  }

  /** The durable record of a change, which tells who was not moved by it. */
  function recordOf(change: WorldChange, { world }: LifecycleEffect) {
    const inPlace = (change.avatars ?? []).filter(({ runId, frame, seated }) => {
      const before = world.avatars[runId]
      return before?.frame === frame && before.seated === seated
    }).map(({ runId }) => runId)
    return JSON.stringify(inPlace.length ? { ...change, inPlace } : change)
  }

  /** The part of the other region, at its own tick and under a name of its own. The receipt stays here. */
  function elsewhereOf({ region, tick, effect: theirs }: Held<Partner>, effect: LifecycleEffect, change: WorldChange): OutcomeElsewhere {
    const { scope, operationId, intentDigest } = identity(effect)
    return { regionId: region.id, tick: tick.tick, identity: { scope, operationId: 'from-elsewhere:' + operationId, intentDigest }, recovery: recordOf(change, theirs) }
  }

  function identity(effect: LifecycleEffect): CriticalIdentity {
    const { accountId, operationId, facts } = identify(effect)
    const ordered = Object.entries(facts).sort(([a], [b]) => a < b ? -1 : 1)
    // Keyed so that a stored digest cannot be searched for a short transfer code.
    return { scope: accountId, operationId, intentDigest: createHmac('sha256', key).update(JSON.stringify(ordered)).digest('hex'),
      ...(effect.request.kind === 'intent' && effect.request.replayOnly && { replayOnly: true }) }
  }

  const region: CheckpointedRegion<OnlineState, OnlineCommand, LifecycleEffect> = {
    id: regionId,
    publication,
    domain: {
      step(state, tick, commands, blocked) {
        // Machines run first, so a request at this tick builds on the work that this tick paid for.
        const powered = stepMachines(state, tick.tick)
        const flown = scanner.pulse(stabilizing.step(powered, flights.step(powered, tick), tick.tick, blocked.has(lifecycleScope)), tick)
        // Trades follow the loads that the last outcome left before anyone sees or answers them.
        const traded = keepTrades(flown, tick.fence)
        const next = stepOnline(stepVitals(traded, tick.fence, tick.tick, avatar => climateOf(traded, avatar)), tick, commands, blocked, (state, at) => {
          const offer = dueOffer(state, tick.fence, at)
          const due = offer ?? dueProgram(state.ships, at)
          if (due) return { state, request: due }
          const work = gathering.complete(state, at)
          return work.request ? work : { state: work.state, request: fieldwork.arrival(work.state, tick) ?? lifetimes.due(work.state, tick) ?? orbital.due(work.state, tick.tick) }
        })
        let world = walking.walk(next.state, tick.fence, tick.tick, gathering.placeOf)
        for (const { command } of commands) {
          if (command.kind !== 'act') continue
          const acted = isStabilizerAction(command.action) ? stabilizing.act(world, tick.fence, command) : (['open', 'close', 'stand', 'allow-docking', 'refuse-docking'].includes(command.action) ? walking : gathering)
            .act(world, tick.fence, command)
          world = acted ?? world
          options.settled(command.token, { accepted: acted !== null })
        }
        for (const { command } of commands) if (command.kind === 'look') options.looked(command.token, tick, world)
        return { ...next, state: gathering.work(world, tick.fence) }
      },
    },
    checkpoint: {
      initialState: emptyWorld,
      capture: captureOnline,
      restore: (chunks, { tick }) => restoreOnline(chunks, tick),
      clearTransient: state => ({ ...state, queue: [], walks: {}, tools: {}, cargo: {}, storage: {}, assigned: {}, journals: {}, trades: {}, tradeEnds: {}, thrust: {}, machineTick: undefined }),
      apply: (state, recovery) => applyChange(state, JSON.parse(recovery) as WorldChange),
      /** Every recovered avatar belongs to an earlier owner and stays withdrawn. Ships in flight fly on through
       * the downtime, and machines earn no progress for it. */
      async advance(state, _from, through, session) {
        // Checkpoints from before live machines or live pods hold none. Their committed state is still current.
        const missing = Object.keys(state.ships).filter(shipId => !Object.hasOwn(state.machines, shipId))
        const committed = missing.length ? await ships.find({ regionId, shipId: { $in: missing } }, { session }).toArray() : []
        const machines = { ...state.machines, ...Object.fromEntries(committed.map(ship => [ship.shipId, committedMachines(ship)])) }
        const podless = Object.keys(machines).filter(shipId => !machines[shipId]!.machines.pod)
        for (const [shipId, pod] of Object.entries(podless.length ? await committedPods(podless, session) : {})) {
          machines[shipId] = { ...machines[shipId]!, machines: { ...machines[shipId]!.machines, pod } }
        }
        // Ships from before the live scanner have one from now on.
        for (const [shipId, live] of Object.entries(machines)) {
          if (!live.machines.scanner) machines[shipId] = { ...live, machines: { ...live.machines, scanner: { pulsed: false } } }
        }
        return scanner.recover(flights.recover({ ...state, machines, loot: await loot.all(session), markers: await markers.all(session),
          wrecks: orbital.recovered(state, await wrecks(session)) }, through), through.tick)
      },
      async validate(state, _tick, session) {
        const online = await presences.find({ regionId, state: 'online' }, { session }).toArray()
        const landed = await ships.find({ regionId }, { session, projection: { shipId: 1, 'state.funding.clock': 1, 'state.stabilizers': 1 } }).toArray()
        if (online.length !== Object.keys(state.avatars).length || landed.length !== Object.keys(state.ships).length ||
            online.some(row => state.avatars[row._id]?.presenceRevision !== row.revision) ||
            landed.some(ship => !Object.hasOwn(state.ships, ship.shipId) || !continuesCommitted(state.machines[ship.shipId], ship) ||
              fitted(state.ships[ship.shipId]!.units) !== fitted(liveStabilizers(ship.state.stabilizers))) ||
            await runs.countDocuments({ _id: { $in: online.map(row => row._id) }, status: 'alive' }, { session }) !== online.length) {
          throw Error('Online region disagrees with canonical character presence or ships')
        }
        const lying = await loot.all(session)
        if (Object.keys(lying).length !== Object.keys(state.loot).length ||
            Object.values(lying).some(({ lootId, revision }) => state.loot[lootId]?.revision !== revision)) {
          throw Error('Online region disagrees with canonical loot')
        }
        const standing = await markers.all(session)
        if (Object.keys(standing).length !== Object.keys(state.markers).length ||
            Object.values(standing).some(({ markerId, revision }) => state.markers[markerId]?.revision !== revision)) {
          throw Error('Online region disagrees with canonical markers')
        }
        const known = Object.values(await wrecks(session))
        if (known.length !== Object.keys(state.wrecks).length || known.some(({ wreckId, units }) =>
          !Object.hasOwn(state.wrecks, wreckId) || fitted(state.wrecks[wreckId]!.units) !== fitted(units))) {
          throw Error('Online region disagrees with canonical wrecks')
        }
        for (const deposit of gathering.deposits) {
          if (await items.remaining(deposit, session) !== gathering.remaining(state, deposit)) {
            throw Error('Online region disagrees with canonical outcrop depletion')
          }
        }
      },
    },
    identity,
    commit,
    joint({ request }) { return 'joint' in request && request.joint !== undefined ? options.joint?.claim(request.joint) : undefined },
    held(tick, effect) { return effect.request.kind === 'hold' ? options.joint?.held(effect.request.joint, tick, effect) : undefined },
    async publish() {},
    published: (tick, state) => options.published(tick, state),
    settled({ request }, result: CriticalResult) {
      if (request.kind !== 'intent') return
      const code = codes.get(request.token)
      codes.delete(request.token)
      options.settled(request.token, result.kind === 'committed'
        ? { accepted: true, result: { ...JSON.parse(result.receipt) as Result, ...(code && { code }) } } : { accepted: false, ...(result.kind === 'rejected' && { reason: result.receipt }) })
    },
  }
  /** Storage that a character may use from where it stands. */
  const storageInReach = ({ storage, machines }: OnlineState, avatar: Avatar) => posture(avatar) !== 'standing' ? [] :
    (storage[avatar.runId] ?? []).filter(({ containerId, shipId }) => walking.reaches(avatar, shipId, fixtureOf(containerId, shipId)) &&
      (containerId !== lockerStoreId(shipId) || lockerBuilt(machines[shipId]?.machines.locker)))
  /** The ship that a character is aboard and may use. */
  const shipInUse = ({ storage, machines }: OnlineState, { runId, frame }: Avatar) => {
    const stores = frame.kind === 'ship-local' ? (storage[runId] ?? []).filter(({ shipId }) => shipId === frame.supportId) : []
    const live = machines[frame.supportId]
    return stores.length && live ? { stores, machines: live.machines } : undefined
  }
  /** The pod that a character stands next to, and what entering it would mean. */
  const podInReach = ({ machines, avatars, assigned }: OnlineState, avatar: Avatar): PodView | undefined => {
    const { runId, frame: { supportId } } = avatar, pod = machines[supportId]?.machines.pod
    if (!pod || posture(avatar) !== 'standing' || !walking.reaches(avatar, supportId, 'pod')) return undefined
    const { podId: id, operational } = pod.power
    const held = pod.occupant?.presence === 'offline' || Object.values(assigned).some(({ podId }) => podId === id)
    return { id, ...(held && { assigned: true }), state: !operational ? 'broken' : Object.values(avatars).some(({ frame }) => frame.supportId === supportId && inBerth(frame)) ? 'occupied'
      : assigned[runId]?.podId === id ? 'own' : 'foreign' }
  }
  const lootInReach = (lying: readonly LiveLoot[], avatar: Avatar) => lying.filter(container => loot.reaches(avatar, container))
  /** The ship whose scanner a character reads: its own, from the pilot seat. */
  const scannerInUse = ({ ownedShipId, seated, frame }: Avatar) => seated && frame.supportId === ownedShipId ? ownedShipId : undefined
  return { ...region, facts, arrived, forecast, gathering, fieldwork, lifetimes, scanner, scannerInUse, lootInReach, podInReach, storageInReach, shipInUse, planetFrameId, outside, nearby: walking.nearby, nearest: walking.nearest, way: walking.way }
}
