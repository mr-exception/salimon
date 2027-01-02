import { HAZARD_TYPES, type HazardType } from '../survival/hazards.ts'
import type { ObservedRoute } from '../exploration/chart.ts'
import { validMarkText } from '../exploration/field-marks.ts'
import type { FieldMark, RegionVisit } from '../exploration/surface-field.ts'
import type { Vec3 } from '../world/vector.ts'
import { MAX_WAYPOINTS } from '../movement/routing.ts'
import { MAX_HEALTH } from '../survival/survival.ts'
import type { Climate, EnvironmentPublication } from '../world/environment.ts'

/** Browser and Core share this codec. Coordinate components and revisions remain strings on the wire. */
export const gameplayVersion = 23
export const gameplaySubprotocol = 'salimon.gameplay.v23'
/** Core closes a signed-in page of another version with 1008 and this reason. Every version must keep it. */
export const unsupportedVersion = 'Unsupported version'
export const gameplayPath = '/api/v1/gameplay'

/** Parts of a Scout that one can walk to. */
export const approachParts = ['entry', 'pod', 'cockpit', 'storage', 'core', 'fabricator', 'bench', 'locker'] as const
export type ApproachPart = typeof approachParts[number]

/** Steps of a direct trade with someone in reach. Nothing changes hands before both confirmed the same revision. */
export type TradeIntent =
  | { readonly kind: 'invite-trade'; readonly characterId: string }
  | { readonly kind: 'accept-trade'; readonly tradeId: string }
  /** Reject an invitation, or stop at any time before the exchange. */
  | { readonly kind: 'cancel-trade'; readonly tradeId: string }
  /** Replace the character's own offer: whole items by count, and loose gear by identity. A suit brings its modules. */
  | { readonly kind: 'offer-trade'; readonly tradeId: string; readonly tradeRevision: string;
      readonly items: Readonly<Record<string, number>>; readonly gear: readonly string[] }
  /** Agree to the terms of this revision. The second confirmation exchanges the offers. */
  | { readonly kind: 'confirm-trade'; readonly tradeId: string; readonly tradeRevision: string }

/** Durable character requests. The server resolves the character and physical facts. */
export type LifecycleIntent =
  | { readonly kind: 'provision' | 'leave' | 'prepare-logout' | 'issue-transfer-code' | 'revoke-transfer-code' }
  | { readonly kind: 'confirm-logout' | 'cancel-logout'; readonly confirmationId: string }
  /** Answer the warning that entering a pod kills the character asleep in it. Confirming claims the pod and enters it. */
  | { readonly kind: 'confirm-claim'; readonly podId: string; readonly confirmationId: string }
  | { readonly kind: 'cancel-claim'; readonly confirmationId: string }
  /** End the assignment of the pod in reach, whoever has it. Nobody has it afterwards, and it stays where it is.
   * If its character sleeps in it, this only returns the warning `confirm-unassign`, which the other two answer. */
  | { readonly kind: 'unassign-pod'; readonly podId: string }
  | { readonly kind: 'confirm-unassign'; readonly podId: string; readonly confirmationId: string }
  | { readonly kind: 'cancel-unassign'; readonly confirmationId: string }
  | { readonly kind: 'submit-transfer'; readonly podId: string; readonly code: string }
  | { readonly kind: 'review-transfer'; readonly proposalId: string; readonly decision: 'read' | 'approve' | 'reject' }
  | { readonly kind: 'confirm-transfer-death'; readonly runId: string; readonly proposalId: string;
      readonly offlineRunId: string }
  | { readonly kind: 'commit-transfer'; readonly proposalId: string }
  /** Move whole items between the character's own load and storage in reach. Both revisions are the ones
   * the player saw, so a transfer never settles against contents that changed meanwhile. */
  | { readonly kind: 'move-items'; readonly containerId: string; readonly direction: 'store' | 'take';
      readonly itemId: string; readonly count: number; readonly carriedRevision: string; readonly storedRevision: string }
  /** Take whole items, or one loose piece of gear with its modules, out of a container in reach. */
  | LootRevisions & { readonly kind: 'take-loot'; readonly itemId: string; readonly count: number }
  | LootRevisions & { readonly kind: 'take-loot-gear'; readonly gearId: string }
  /** Put whole carried items, or one loose piece of gear with its modules, down where the character stands. Anyone may take them. */
  | { readonly kind: 'drop-items'; readonly itemId: string; readonly count: number; readonly carriedRevision: string }
  | { readonly kind: 'drop-gear'; readonly gearId: string; readonly carriedRevision: string }
  /** Move one whole fuel item between the character's own load and a Core position in reach. */
  | MachineRevisions & { readonly kind: 'load-fuel'; readonly slot: number; readonly itemId: string }
  | MachineRevisions & { readonly kind: 'take-fuel'; readonly slot: number }
  /** Build the utility locker at its marked mount in the cabin: plan it, supply whole carried items, or cancel it and take back what
   * it holds. It assembles by itself once it has everything, and then there is no way back. */
  | MachineRevisions & { readonly kind: 'plan-locker' | 'cancel-locker' }
  | MachineRevisions & { readonly kind: 'supply-locker'; readonly itemId: string; readonly count: number }
  /** Ingredients come from the character's own load first, then from the ship storage it may use. */
  | MachineRevisions & { readonly kind: 'start-job'; readonly machine: Machine; readonly recipeId: string }
  /** Take a loose suit or stabilizer into the bench and restore an exact amount of its durability, written as a reduced fraction. */
  | MachineRevisions & { readonly kind: 'repair-suit'; readonly gearId: string; readonly amount: string }
  /** Restore the Core at the Core, the thrusters at the cockpit or an empty pod at the pod, at once with whole carried minerals. */
  | MachineRevisions & { readonly kind: 'repair-module'; readonly module: WearingModule; readonly minerals: number }
  /** Buy the next level of a module with carried materials. The Core has it at once. The thrusters, at the cockpit, and
   * the storage are out of use until the ship has paid for the work. A pod stays usable and is only worked on while it is empty. */
  | MachineRevisions & { readonly kind: 'upgrade-module'; readonly module: UpgradedModule; readonly property: UpgradedProperty; readonly level: number }
  /** Improve the character's own gathering tool at a bench, with carried materials only. */
  | { readonly kind: 'upgrade-tool'; readonly recipeId: string; readonly carriedRevision: string }
  /** Fly the character's own Scout from its pilot chair. A forecast changes nothing. Starting sets aside the forecast energy and a margin.
   * The target of a meeting is a contact of the ship's scanner. */
  | { readonly kind: 'forecast-flight'; readonly program: FlightProgramKind; readonly site?: LandingSite; readonly targetId?: string }
  | { readonly kind: 'start-flight'; readonly program: FlightProgramKind; readonly site?: LandingSite; readonly targetId?: string; readonly shipRevision: string }
  /** Also ends a free program. The ship keeps its motion, and the queue waits. */
  | { readonly kind: 'cancel-flight'; readonly shipRevision: string }
  /** What a free program would do now, `next` after everything queued, or from a tick on. Nothing changes. */
  | { readonly kind: 'forecast-free'; readonly program: FreeFlightProgram; readonly when?: 'next' | string }
  | { readonly kind: 'start-free'; readonly program: FreeFlightProgram; readonly shipRevision: string }
  /** Let a free program start by itself, `next` after everything queued or not before a tick, even while its owner is away. */
  | { readonly kind: 'queue-free'; readonly program: FreeFlightProgram; readonly start: 'next' | string; readonly queueRevision: string }
  /** Take one waiting program out of the queue, or all of them. */
  | { readonly kind: 'drop-queued'; readonly programId?: string; readonly queueRevision: string }
  /** Let a held queue go on. */
  | { readonly kind: 'resume-queue'; readonly queueRevision: string }
  /** From the pilot chair, send a stabilizer out of the ship's storage to a free place on the hull of the ship beside, whose owner allows it. */
  | { readonly kind: 'send-stabilizer'; readonly gearId: string; readonly mount: string; readonly shipRevision: string }
  /** From the pilot chair, take one's own stabilizer off the hull beside, or any off one's own hull, into the storage. */
  | { readonly kind: 'take-stabilizer'; readonly gearId: string; readonly shipRevision: string }
  /** Write down the spot the character stands on, or a feature within 12 m of it. The same thing again updates its mark. */
  | { readonly kind: 'record-mark'; readonly name: string; readonly note: string; readonly landmarkId: string | null }
  /** From the pilot chair, write down a route between two places that the ship's scanner measured. A null origin is the place of the ship itself.
   * It copies what Core knows and never flies the ship. `frameId` is the frame that the chart showed. */
  | { readonly kind: 'record-route'; readonly name: string; readonly note: string; readonly frameId: string; readonly originId: string | null;
      readonly destinationId: string; readonly routesRevision: string }
  /** Put one carried marker kit into the ground for good, at the spot that the player reviewed. */
  | { readonly kind: 'deploy-marker'; readonly name: string; readonly placeId: string; readonly carriedRevision: string }
  /** Rename one of the character's own markers. */
  | { readonly kind: 'rename-marker'; readonly markerId: string; readonly name: string; readonly markerRevision: string }
  /** Eat one carried ration. What does not fit in the stomach is wasted. */
  | { readonly kind: 'eat'; readonly itemId: string; readonly carriedRevision: string }
  /** Move one loose suit, with its modules, or one loose module. */
  | { readonly kind: 'move-gear'; readonly containerId: string; readonly direction: 'store' | 'take'; readonly gearId: string;
      readonly carriedRevision: string; readonly storedRevision: string }
  /** Wear, install or take off the character's own gear inside a Scout. An occupied place refuses it. */
  | { readonly kind: 'place-gear'; readonly gearId: string; readonly to: GearPlace; readonly carriedRevision: string }
  /** Wear one carried suit and carry the named worn one, together. */
  | { readonly kind: 'switch-suit'; readonly gearId: string; readonly wornId: string; readonly carriedRevision: string }
  | MachineRevisions & { readonly kind: 'claim-output'; readonly machine: Machine; readonly jobId: number }
  | TradeIntent

const flightPrograms = ['takeoff', 'landing', 'meeting', 'docking', 'undocking', 'steadying'] as const
/** `takeoff` ends in the default orbit, and `landing` returns from there to a site. `meeting` flies from there to another
 * ship in orbit, or to a free port of the station, and waits beside it. `docking` goes on from there to the port, and
 * `undocking` comes back to the waiting place. `steadying` stops the ship's own spin. */
export type FlightProgramKind = typeof flightPrograms[number]

/** The axes of a free program. `planet` is fixed to the planet. `orbit` points ahead, up and to the side, and moves like a round orbit.
 * `target` points towards a contact of the ship's scanner, up and to the side, and moves with it. */
export type FreeFlightFrame = { readonly kind: 'planet' | 'orbit' } | { readonly kind: 'target'; readonly targetId: string }
/** One step of free flight. A running or interrupted burn or coast names the ticks that it had left. */
export type FreeFlightProgram =
  /** Turn the hull to a unit direction. */
  | { readonly kind: 'orient'; readonly frame: FreeFlightFrame; readonly direction: Direction }
  | { readonly kind: 'burn'; readonly mode: 'ahead' | 'reverse'; readonly percent: number; readonly ticks: number }
  | { readonly kind: 'coast'; readonly ticks: number }
  /** Reach a velocity in the frame. Zero brakes, or matches a target. */
  | { readonly kind: 'velocity'; readonly frame: FreeFlightFrame; readonly velocityMps: Direction }
  /** Return to the default orbit. */
  | { readonly kind: 'capture' }
const freeRefusals = ['busy', 'outside-limits', 'unreachable', 'no-target', 'no-way-back', 'queue-unreachable', 'in-the-way'] as const
/** Why a free program cannot start: the ship is on the ground, docked or busy; its orbit is outside the limits; the program would leave
 * them or not get there; the scanner does not show its target coasting; the energy or the thrusters do not last for it and the way
 * back; nobody can tell where the queue before it ends; or it would come within 500 m of a contact. */
export type FreeFlightRefusal = typeof freeRefusals[number]
const interruptions = ['limits', 'unfunded', 'target-lost', 'not-reached', 'cancelled'] as const
/** How a program ended: as planned, at the limits, without energy, without its target, too late, or by its owner. */
export type FreeFlightEnd = 'done' | typeof interruptions[number]
/** Why a queue waits for its owner. */
export interface FreeFlightHold { readonly reason: Exclude<FreeFlightEnd, 'done'> | FreeFlightRefusal | 'door-open'; readonly contactId?: string }

/** The free flight of a ship. Its programs run one after the other, also while their owner is away. */
export interface AutopilotView {
  readonly revision: string
  readonly active?: { readonly id: string; readonly program: FreeFlightProgram; readonly startTick: string; readonly usedJ: number }
  readonly queue: readonly { readonly id: string; readonly program: FreeFlightProgram; readonly startTick?: string }[]
  readonly held?: FreeFlightHold
  /** The last ones, oldest first. */
  readonly outcomes: readonly { readonly id: string; readonly program: FreeFlightProgram; readonly why: FreeFlightEnd;
    readonly startTick: string; readonly endTick: string; readonly usedJ: number }[]
}

/** The direction of a site from the planet's centre, or `home` for the ship's own place in the starting zone.
 * A landing without one returns to the site that the ship left. */
export type LandingSite = 'home' | Direction
/** Why a ship cannot be met. Only one that circles the planet without a program can, and by one other ship at a time.
 * Docking also needs that its owner allows it. */
export type MeetingRefusal = 'unavailable' | 'occupied' | 'not-allowed' | 'turning'
/** Why a forecast refuses a site: it is in the closed starting area, too close to a ship or wreck, taken by people or
 * things, too steep, too uneven, or on a line where the axes of the ground change. */
export type SiteRefusal = 'closed' | 'ship' | 'wreck' | 'occupied' | 'slope' | 'rough' | 'seam'

export type GearPlace = { readonly kind: 'inventory' | 'equipped' } |
  { readonly kind: 'installed'; readonly suitId: string; readonly slot: 0 | 1 }

/** One suit or module. Its identity stays the same wherever it goes. */
export interface GearView {
  readonly id: string
  readonly definitionId: string
  /** Exact durability as a reduced fraction. */
  readonly remaining: string
  readonly location: GearPlace
}

const machines = ['fabricator', 'bench'] as const
export type Machine = typeof machines[number]

/** The load and ship that the player saw. A request never settles against anything newer. */
interface MachineRevisions {
  readonly carriedRevision: string
  readonly shipRevision: string
}

/** The container and load that the player saw. */
interface LootRevisions {
  readonly lootId: string
  readonly lootRevision: string
  readonly carriedRevision: string
}

const physicalActions = ['open', 'close', 'stand', 'allow-docking', 'refuse-docking', 'allow-stabilizers', 'refuse-stabilizers',
  'stabilizers-stop', 'stabilizers-match', 'stabilizers-align', 'stabilizers-maintain', 'stabilizers-idle', 'equip-tool', 'stow-tool', 'gather', 'stop-gathering'] as const
/** Actions that settle at their tick without a durable transaction. */
export type PhysicalAction = typeof physicalActions[number]
export const isPhysicalAction = (action: string): action is PhysicalAction => physicalActions.includes(action as PhysicalAction)

export type GameplayIntent =
  | LifecycleIntent
  /** Bound to this connection. A new connection always enters again. */
  | { readonly kind: 'enter' }
  /** Walking direction in ground axes, held until the next move. The server owns speed and position.
   * Aboard two docked ships it uses the axes of the ship whose ID comes first, so that it keeps its meaning from one to the other. */
  | { readonly kind: 'move'; readonly x: number; readonly y: number }
  /** Walk around obstacles to a spot, given by its x and z offsets in a visible frame. */
  | { readonly kind: 'walk-to'; readonly frameId: string; readonly x: number; readonly y: number }
  /** Walk to where something can be used, and do nothing there. `targetId` names an outcrop, dropped belongings, a character, or a part
   * of a Scout as `<ship>:<part>` with one of `approachParts`. It is answered like `walk-to`. */
  | { readonly kind: 'approach'; readonly targetId: string }
  /** `open` and `close` use `<shipId>:entry`, `sit`, `stand`, `allow-docking`, `refuse-docking` and everything about stabilizers use `<shipId>:cockpit`, `enter-pod` uses the pod ID.
   * Entering a pod that is not the character's own claims it, or asks first with `confirm-claim` when that would kill someone.
   * `equip-tool` and `stow-tool` use `gathering-tool`, `gather` and `stop-gathering` use the outcrop's entity ID.
   * Actions name the wanted state, so a repeated request never undoes itself. */
  | { readonly kind: 'interact'; readonly action: PhysicalAction | 'sit' | 'enter-pod'; readonly targetId: string }
  /** Read part of the character's own notebook, starting at one entry. */
  | { readonly kind: 'read-notebook'; readonly section: NotebookSection; readonly from: number }
  /** From the pilot chair, read part of the navigation chart, starting at one entry. */
  | { readonly kind: 'read-chart'; readonly section: ChartSection; readonly from: number }
  /** Show the way to one of the character's own markers in every snapshot of this connection, or stop with null. */
  | { readonly kind: 'follow-marker'; readonly markerId: string | null }
  | { readonly kind: 'sync' }

const notebookSections = ['marks', 'visits', 'markers'] as const
export type NotebookSection = typeof notebookSections[number]
/** Most entries that one answer holds. A full notebook in one message would exceed what a slow connection may have waiting. */
export const NOTEBOOK_PAGE = 32

/** Revision of each section. A new one means that the section changed. */
export type NotebookView = Readonly<Record<NotebookSection, string>>

/** One of the character's own physical markers. Its position is from the centre of the planet, in the planet's axes. */
export interface OwnMarker {
  readonly id: string
  readonly revision: string
  readonly name: string
  readonly position: Vec3
}

interface Page<Section extends NotebookSection | ChartSection, Entry, Kind = 'notebook'> {
  readonly kind: Kind
  readonly section: Section
  readonly revision: string
  readonly from: number
  readonly total: number
  readonly entries: readonly Entry[]
}
/** The result of `read-notebook`. Pages of different revisions do not belong together. */
export type NotebookPage = Page<'marks', FieldMark> | Page<'visits', RegionVisit> | Page<'markers', OwnMarker>

const chartSections = ['bodies', 'routes'] as const
export type ChartSection = typeof chartSections[number]
/** A planet or star that the scanner of the character's own ship found. `observed` is null for one that is only known from before Core
 * kept measurements. Its values are a sample from `lastTick`, not where the body is now. */
export interface ChartBody {
  readonly id: string
  readonly observed: null | {
    readonly source: 'own-scanner'
    readonly catalogRevision: string
    readonly frameId: string
    readonly positionM: Vec3
    readonly velocityMps?: Vec3
    /** Null when it was already known before Core kept measurements. */
    readonly firstTick: string | null
    readonly lastTick: string
  }
}
/** The result of `read-chart`, in pages of the same size as the notebook. Pages of different revisions do not belong together. */
export type ChartPage = Page<'bodies', ChartBody, 'chart'> | Page<'routes', ObservedRoute, 'chart'>

/** The way to the followed marker in a straight line, with a direction in ground axes that is zero right above or below it.
 * There is none from aboard a ship or beyond 384 m. */
export type GuidanceView = { readonly markerId: string } &
  ({ readonly distanceM: number; readonly direction: readonly [number, number] } | { readonly unavailable: true })

export interface GameplayCommand {
  readonly version: typeof gameplayVersion
  readonly kind: 'command'
  readonly sequence: string
  readonly intent: GameplayIntent
  /** The latest window of this connection, a colon and a name that is new in it. A retry repeats all of it. */
  readonly operationId?: string
}

type Triple = readonly [string, string, string]
type Direction = readonly [number, number, number]
const flightStatuses = ['takeoff', 'orbit', 'landing', 'meeting', 'holding', 'docking', 'docked', 'undocking', 'settling', 'steadying', 'drifting', 'down',
  'orient', 'burn', 'coast', 'velocity', 'capture'] as const
/** A ship that is `holding` waits beside the ship or station it met. A `settling` ship lost the one it was meeting and returns to a round orbit.
 * A drifting ship only follows gravity. A ship in a free program shows its kind. A ship that is down hit the ground away from its site. */
export type FlightStatus = typeof flightStatuses[number]

/** What a pulse found. A ship, or a wreck on the ground, beyond the detail range is `unknown`. */
export interface ScannerContact {
  readonly as: 'ship' | 'wreck' | 'station' | 'unknown'
  /** Flying ships, wrecks in orbit and stations only, in m/s along the planet's axes. */
  readonly velocity?: Direction
}

export interface VisibleEntity {
  readonly id: string
  readonly kind: 'character' | 'ship' | 'object' | 'scanner-contact'
  readonly revision: string
  readonly position: {
    readonly frameId: string
    readonly cells: Triple
    readonly offsets: Triple
  }
  /** Characters only. */
  readonly posture?: 'standing' | 'seated' | 'in-pod'
  /** Ships only: the aft boarding door. */
  readonly door?: 'open' | 'closed'
  /** Ships only: a planned locker is no obstacle yet. Absent while its mount is empty. */
  readonly locker?: 'planned' | 'built'
  /** Ships away from their site and wrecks in orbit only. Position, velocity in m/s and heading use the planet's axes. */
  readonly flight?: { readonly status: FlightStatus; readonly velocity: Direction; readonly heading: Direction
    /** The ship or wreck that it is docked to, aft to aft and with the same heading. */
    readonly dockedTo?: string
    /** The port of the station that is kept for it, from the start of its way there until it has left the station again. */
    readonly port?: string
    /** How it turns, in rad/s about the planet's axes. Absent while it holds its direction. */
    readonly spin?: Direction }
  /** Gatherable objects only. A spent outcrop stays visible with nothing remaining. */
  readonly deposit?: { readonly itemId: string; readonly remaining: number }
  /** Objects that hold what someone dropped. The contents show within reach. */
  readonly loot?: true
  /** Field markers in the ground. Whose they are and what they are called is not public. */
  readonly marker?: true
  /** What is left of a crashed or abandoned ship. */
  readonly wreck?: true
  /** Scanner contacts only, for the owner in the pilot seat. The revision is the tick of the pulse that found it there. */
  readonly contact?: ScannerContact
}

/** Committed contents. Usage includes loose gear, and worn gear adds nothing to it. */
export interface CargoView {
  readonly revision: string
  readonly items: Readonly<Record<string, number>>
  readonly grams: number
  readonly slots: number
  readonly capacityGrams: number
  readonly capacitySlots: number
  /** Present when there is any. */
  readonly gear?: readonly GearView[]
}

/** Storage in reach that this character may use. */
export interface StorageView extends CargoView {
  readonly id: string
}

const lootGrades = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'exceptional'] as const
export type LootGrade = typeof lootGrades[number]
/** How long Core keeps a container or a wreck, by its current contents and its original age. */
export interface LifetimeView {
  /** Null while something in it has no known value. */
  readonly grade: LootGrade | null
  /** Null while it never disappears. After this tick it still stays for as long as anyone is near it. */
  readonly expiresAtTick: string | null
}

/** Dropped things within reach. Anyone may take them. A worn suit keeps its place in the list, with its modules.
 * What lies in a wreck has the grade and lifetime of the whole wreck. */
export interface LootView extends Pick<CargoView, 'revision' | 'items' | 'grams' | 'gear'>, LifetimeView {
  readonly id: string
}

/** One job at a time. Finished output stays in the machine until someone claims it by its job. */
export interface MachineView {
  readonly job?: { readonly id: number; readonly recipeId: string; readonly progress: number; readonly paused: boolean }
  readonly output?: { readonly jobId: number; readonly recipeId: string }
}

const wearingModules = ['core', 'thruster', 'pod'] as const
export type WearingModule = typeof wearingModules[number]
const moduleStatuses = ['normal', 'warning', 'critical', 'broken'] as const

const upgradedModules = [...wearingModules, 'storage'] as const
const upgradedProperties = ['capacity', 'generation', 'durability'] as const
type UpgradedModule = typeof upgradedModules[number]
type UpgradedProperty = typeof upgradedProperties[number]

/** Levels bought so far, and the work on the next one. */
export interface UpgradeView {
  readonly levels: Readonly<Partial<Record<UpgradedProperty, number>>>
  readonly upgrading?: { readonly property: UpgradedProperty; readonly progress: number }
}

/** Whole points of condition left. Only thrusters warn before they break. */
export interface ModuleView extends UpgradeView {
  readonly condition: number
  readonly maximum: number
  readonly status: typeof moduleStatuses[number]
}

const stabilizerPrograms = ['stop', 'match', 'align', 'maintain'] as const
/** `stop` ends every turn, `match` turns a ship along with the station, `align` turns it like the ship that sent the units,
 * and `maintain` keeps it so until someone ends it. */
export type StabilizerProgram = typeof stabilizerPrograms[number]
/** One stabilizer on a hull. */
export interface StabilizerView {
  readonly id: string
  readonly mount: string
  /** Exact durability as a reduced fraction. */
  readonly remaining: string
  /** The viewer's own ship sent it. */
  readonly own: boolean
}

/** A ship that this character is aboard and may use. */
export interface ShipView {
  readonly id: string
  readonly revision: string
  /** Whole joules. */
  readonly chargeJ: number
  readonly capacityJ: number
  /** Core positions. Waiting fuel has 1 remaining and can be taken. The item being converted has less. */
  readonly fuel: readonly (null | { readonly itemId: string; readonly remaining: number })[]
  /** Whole items in all storage that jobs may draw from. The character's own load is not included. */
  readonly stock: Readonly<Record<string, number>>
  readonly fabricator: MachineView
  readonly bench: MachineView
  readonly modules: Readonly<Record<WearingModule, ModuleView>> & { readonly storage: UpgradeView }
  /** Absent until the first free program. */
  readonly autopilot?: AutopilotView
  /** Whether other ships may dock. */
  readonly docking: 'allowed' | 'refused'
  readonly stabilizers: {
    /** Whether the ship beside may put stabilizers on this hull and run them. */
    readonly allowed: boolean
    /** Units in the storage of this ship, ready to be sent. */
    readonly stored: readonly Pick<StabilizerView, 'id' | 'remaining'>[]
    readonly hull: readonly StabilizerView[]
    /** The ship that this one waits beside, and what its stabilizers there do. */
    readonly beside?: { readonly shipId: string; readonly allowed: boolean; readonly hull: readonly StabilizerView[]; readonly program?: StabilizerProgram }
  }
  /** What the utility locker holds of its materials, and how far its assembly is. The end waits while someone stands at the mount. */
  readonly locker?: { readonly items: Readonly<Record<string, number>>; readonly progress: number }
}

/** The pod within reach. Entering a `foreign` one claims it. A `broken` one has no power or no condition left. */
export interface PodView {
  readonly id: string
  readonly state: typeof podStates[number]
  /** Some character has this pod, awake or asleep. It does not say who. */
  readonly assigned?: true
}
const podStates = ['own', 'foreign', 'occupied', 'broken'] as const

export interface TransferRequestView {
  readonly proposalId: string
  readonly expiresAt: string
}

/** What one side of a trade offers. */
export interface TradeSideView {
  readonly items: Readonly<Record<string, number>>
  readonly gear?: readonly GearView[]
  /** Its player agreed to this revision. */
  readonly confirmed: boolean
  /** Its load would be too full after the exchange. */
  readonly overfull: boolean
}

export interface TradeView {
  readonly tradeId: string
  readonly revision: string
  /** The other character. */
  readonly characterId: string
  /** `inviting` waits for the answer of the other one, and `invited` for one's own. */
  readonly state: typeof tradeStates[number]
  readonly own: TradeSideView
  readonly other: TradeSideView
}
const tradeStates = ['inviting', 'invited', 'open'] as const

export interface TradeEndView {
  readonly tradeId: string
  readonly outcome: 'completed' | 'ended'
}

export interface PodOfferView extends TransferRequestView {
  readonly podId: string
  /** Present while the owner still has to confirm with `confirm-transfer-death` that a character asleep in the pod dies. */
  readonly confirm?: { readonly runId: string; readonly offlineRunId: string }
}

export type ClimateView = Climate
export interface ExposureView {
  readonly radiation: number
  readonly poison: number
  readonly harm: readonly HazardType[]
}

/** The turns that a walk still takes, in order. The last one is where it ends, which is beside the chosen spot if that is
 * inside something solid. */
export interface WayView {
  /** A visible ship, wreck or station, or a ground chart, as in `walk-to`. Points can lie outside the hull that gives the axes. */
  readonly frameId: string
  readonly points: readonly (readonly [number, number])[]
}

export interface VisibleSnapshot {
  readonly tick: string
  /** The universe clock at this tick, in seconds from the reference epoch of the published motion. It goes on at the speed of real time. */
  readonly epochS: number
  readonly catalogRevision: string
  readonly entities: readonly VisibleEntity[]
  /** Present while this connection controls a character in the world. */
  readonly self?: {
    readonly characterId: string
    /** Sequence of the latest move applied at this tick, or 0. Clients replay only later input. */
    readonly lastProcessedInputSequence: string
    /** Progress of the latest walk-to, which `lastProcessedInputSequence` names. */
    readonly route?: 'planning' | 'moving' | 'arrived' | 'failed'
    /** What is left of its way. Present only while the character walks it, and nobody else sees it. */
    readonly way?: WayView
    readonly cargo?: CargoView
    /** Upgrades of the character's own gathering tool, when it has any. */
    readonly toolUpgrades?: readonly string[]
    readonly storage?: readonly StorageView[]
    readonly loot?: readonly LootView[]
    /** The wreck that the character is in. */
    readonly wreck?: LifetimeView & { readonly id: string }
    readonly ship?: ShipView
    /** The pod that the character is assigned to, anywhere. Absent without one. */
    readonly podId?: string
    /** Present while the character stands next to a pod. */
    readonly pod?: PodView
    /** Present while the gathering tool is in hand. Work that ends by itself says why. */
    readonly gathering?: { readonly targetId?: string; readonly progress?: number;
      readonly stopped?: 'moved' | 'depleted' | 'full' | 'refused' | 'exhausted' | 'no-tool' }
    /** Health in HP out of 200. Hunger is the food left and fatigue the rest left, from 0 to 1. */
    readonly vitals?: { readonly health: number; readonly hunger: number; readonly fatigue: number }
    /** Conditions outside the hull, or where the character stands on the ground. Radiation and toxicity are in HP/s.
     * Absent where nothing is published, such as in space. */
    readonly climate?: ClimateView
    /** Present while hazards still act on the character. Buildup goes from 0 to 100, and `harm` names what takes health now. */
    readonly exposure?: ExposureView
    /** Present for the owner in the pilot seat: the planets and stars that the scanner ever found, whether its latest pulse had power,
     * and the revision of each section that `read-chart` reads. That of the bodies is the tick of the latest paid pulse. */
    readonly scanner?: { readonly bodies: readonly string[]; readonly powered: boolean; readonly chart: Readonly<Record<ChartSection, string>> }
    /** Read the sections with `read-notebook`. */
    readonly notebook?: NotebookView
    /** Present while this connection follows a marker. */
    readonly guidance?: GuidanceView
    /** A pod that someone offers this character. It is absent as soon as the offer ended or could not settle any more. */
    readonly transferRequest?: TransferRequestView
    /** The open offer that this character made as the owner of a Scout. */
    readonly podOffer?: PodOfferView
    /** Characters near enough to trade with. */
    readonly partners?: readonly string[]
    /** The character's one trade. Nobody else sees it. */
    readonly trade?: TradeView
    /** How its last trade ended, until the next one starts. */
    readonly tradeEnd?: TradeEndView
  }
}

/** `limited` means that Core did not take the request, because this account asked for too much in a short time. */
const receiptStatuses = ['accepted', 'rejected', 'unavailable', 'limited'] as const
export type GameplayReceipt = typeof receiptStatuses[number]
export type GameplayResult = Readonly<Record<string, unknown>>

/** What a client needs to draw a planet and to foresee steps and flights on it. It has neither the outcrops nor the starting places. */
export interface WorldDefinition {
  readonly revision: string
  readonly bodyId: string
  readonly starId: string
  readonly regionId: string
  readonly recipe: string
  readonly radiusM: number
  readonly landingCapM: number
  readonly ridgeFrequency: number
  /** From 0 to 1. The seed of the ground stays with Core. */
  readonly ridgePhase: number
  readonly motion: { readonly starMassKg: number; readonly planetMassKg: number; readonly starRadiusM: number; readonly orbitM: number; readonly periodS: number; readonly axes: readonly [Vec3, Vec3, Vec3] }
  readonly environment: EnvironmentPublication
}

export type GameplayMessage =
  | { readonly version: typeof gameplayVersion; readonly kind: 'connected'; readonly connectionId: string }
  /** New operations are named in the latest window. It replaces the one before, whose operations can still be asked for. */
  | { readonly version: typeof gameplayVersion; readonly kind: 'window'; readonly window: string }
  | ({ readonly version: typeof gameplayVersion; readonly kind: 'snapshot' } & VisibleSnapshot)
  | { readonly version: typeof gameplayVersion; readonly kind: 'receipt'; readonly sequence: string;
      readonly status: GameplayReceipt; readonly operationId?: string; readonly result?: GameplayResult }
  | { readonly version: typeof gameplayVersion; readonly kind: 'unavailable' }
  /** Comes before the first snapshot of a planet that is not part of the client, because its owner opened it later. Nobody hears of a planet where the own character is not. */
  | { readonly version: typeof gameplayVersion; readonly kind: 'world'; readonly definition: WorldDefinition }

type Fields = Record<string, unknown>
/** Text that a player wrote. Half of a surrogate pair is no text and would not survive storage. */
const written = (name: unknown, note: unknown) => validMarkText(name, note) && !/\p{Surrogate}/u.test(`${name as string}\n${note as string}`)
const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(value)
/** Published bodies are named with dots. */
const bodyId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9:._-]{1,128}$/.test(value)
const counter = (value: unknown) => typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value)
const cell = (value: unknown) => typeof value === 'string' && /^-?(0|[1-9][0-9]{0,39})$/.test(value) && value !== '-0'
const coordinate = (value: unknown) => typeof value === 'string' &&
  /^-?(0|[1-9][0-9]{0,39})(\.[0-9]{1,40})?([eE][+-]?[0-9]{1,3})?$/.test(value)
const metres = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e6
const amount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0
const axis = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1

function fields(value: unknown): Fields | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
}

function exact(value: Fields, expected: readonly string[]) {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key))
}

const durability = (value: unknown) => typeof value === 'string' && /^[0-9]{1,2048}\/[1-9][0-9]{0,2047}$/.test(value)
function gearPlace(value: unknown) {
  const place = fields(value)
  return place !== null && (place.kind === 'installed'
    ? exact(place, ['kind', 'suitId', 'slot']) && id(place.suitId) && (place.slot === 0 || place.slot === 1)
    : exact(place, ['kind']) && (place.kind === 'inventory' || place.kind === 'equipped'))
}
const vector = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
function validFrame(value: unknown) {
  const frame = fields(value)
  return frame !== null && (frame.kind === 'target' ? exact(frame, ['kind', 'targetId']) && id(frame.targetId) : exact(frame, ['kind']) && (frame.kind === 'planet' || frame.kind === 'orbit'))
}
/** The shape only. Core owns the approved bounds of the values. */
function validProgram(value: unknown) {
  const program = fields(value)
  switch (program?.kind) {
    case 'orient': return exact(program, ['kind', 'frame', 'direction']) && validFrame(program.frame) && vector(program.direction)
    case 'velocity': return exact(program, ['kind', 'frame', 'velocityMps']) && validFrame(program.frame) && vector(program.velocityMps)
    case 'burn': return exact(program, ['kind', 'mode', 'percent', 'ticks']) && (program.mode === 'ahead' || program.mode === 'reverse') && amount(program.percent) && amount(program.ticks)
    case 'coast': return exact(program, ['kind', 'ticks']) && amount(program.ticks)
    case 'capture': return exact(program, ['kind'])
    default: return false
  }
}
const freeStart = (value: unknown) => value === 'next' || counter(value)
const lootRevisions = { lootId: id, lootRevision: counter, carriedRevision: counter }
const machineRevisions = { carriedRevision: counter, shipRevision: counter }
const lifecycle = new Map<unknown, Readonly<Record<string, (value: unknown) => boolean>>>([
  ...['provision', 'leave', 'prepare-logout', 'issue-transfer-code', 'revoke-transfer-code'].map(kind => [kind, {}] as const),
  ['confirm-logout', { confirmationId: id }],
  ['cancel-logout', { confirmationId: id }],
  ['confirm-claim', { podId: id, confirmationId: id }],
  ['cancel-claim', { confirmationId: id }],
  ['unassign-pod', { podId: id }],
  ['confirm-unassign', { podId: id, confirmationId: id }],
  ['cancel-unassign', { confirmationId: id }],
  ['submit-transfer', { podId: id, code: value => typeof value === 'string' && value.length <= 64 }],
  ['review-transfer', { proposalId: id, decision: value => ['read', 'approve', 'reject'].includes(value as string) }],
  ['confirm-transfer-death', { runId: id, proposalId: id, offlineRunId: id }],
  ['commit-transfer', { proposalId: id }],
  ['move-items', { containerId: id, direction: value => ['store', 'take'].includes(value as string), itemId: id,
    count: value => amount(value) && value !== 0, carriedRevision: counter, storedRevision: counter }],
  ['move-gear', { containerId: id, direction: value => ['store', 'take'].includes(value as string), gearId: id,
    carriedRevision: counter, storedRevision: counter }],
  ['invite-trade', { characterId: id }],
  ['accept-trade', { tradeId: id }],
  ['cancel-trade', { tradeId: id }],
  ['offer-trade', { tradeId: id, tradeRevision: counter, items: value => validItems(value),
    gear: value => Array.isArray(value) && value.every(id) && new Set(value).size === value.length }],
  ['confirm-trade', { tradeId: id, tradeRevision: counter }],
  ['take-loot', { itemId: id, count: value => amount(value) && value !== 0, ...lootRevisions }],
  ['take-loot-gear', { gearId: id, ...lootRevisions }],
  ['drop-items', { itemId: id, count: value => amount(value) && value !== 0, carriedRevision: counter }],
  ['drop-gear', { gearId: id, carriedRevision: counter }],
  ['place-gear', { gearId: id, to: gearPlace, carriedRevision: counter }],
  ['switch-suit', { gearId: id, wornId: id, carriedRevision: counter }],
  ['forecast-flight', { program: value => flightPrograms.includes(value as FlightProgramKind), site: landingSite, targetId: id }],
  ['start-flight', { program: value => flightPrograms.includes(value as FlightProgramKind), site: landingSite, targetId: id, shipRevision: counter }],
  ['cancel-flight', { shipRevision: counter }],
  ['forecast-free', { program: validProgram, when: freeStart }],
  ['start-free', { program: validProgram, shipRevision: counter }],
  ['queue-free', { program: validProgram, start: freeStart, queueRevision: counter }],
  ['drop-queued', { programId: id, queueRevision: counter }],
  ['resume-queue', { queueRevision: counter }],
  ['send-stabilizer', { gearId: id, mount: id, shipRevision: counter }],
  ['take-stabilizer', { gearId: id, shipRevision: counter }],
  ['record-mark', { name: value => written(value, ''), note: value => written('', value), landmarkId: value => value === null || id(value) }],
  ['record-route', { name: value => written(value, ''), note: value => written('', value), frameId: id, originId: value => value === null || bodyId(value),
    destinationId: bodyId, routesRevision: counter }],
  ['deploy-marker', { name: value => written(value, ''), placeId: id, carriedRevision: counter }],
  ['rename-marker', { markerId: id, name: value => written(value, ''), markerRevision: counter }],
  ['eat', { itemId: id, carriedRevision: counter }],
  ['upgrade-tool', { recipeId: id, carriedRevision: counter }],
  ['repair-suit', { gearId: id, amount: durability, ...machineRevisions }],
  ['repair-module', { module: value => wearingModules.includes(value as WearingModule), minerals: value => amount(value) && value !== 0, ...machineRevisions }],
  ['upgrade-module', { module: value => upgradedModules.includes(value as UpgradedModule), property: value => upgradedProperties.includes(value as UpgradedProperty),
    level: value => amount(value) && value !== 0, ...machineRevisions }],
  ['load-fuel', { slot: amount, itemId: id, ...machineRevisions }],
  ['take-fuel', { slot: amount, ...machineRevisions }],
  ['plan-locker', machineRevisions],
  ['cancel-locker', machineRevisions],
  ['supply-locker', { itemId: id, count: value => amount(value) && value !== 0, ...machineRevisions }],
  ['start-job', { machine: value => machines.includes(value as Machine), recipeId: id, ...machineRevisions }],
  ['claim-output', { machine: value => machines.includes(value as Machine), jobId: amount, ...machineRevisions }],
])

const tradeKinds: ReadonlySet<string> = new Set(['invite-trade', 'accept-trade', 'cancel-trade', 'offer-trade', 'confirm-trade'] satisfies TradeIntent['kind'][])
export const isTradeIntent = (intent: { readonly kind: string }): intent is TradeIntent => tradeKinds.has(intent.kind)

/** Parameters that a request can leave out. */
const optional = new Set(['site', 'targetId', 'when', 'programId'])

export const isLifecycleIntent = (intent: GameplayIntent): intent is LifecycleIntent => lifecycle.has(intent.kind)

function readIntention(value: unknown): GameplayIntent {
  const intent = fields(value)
  const parameters = lifecycle.get(intent?.kind)
  if (intent && parameters) {
    const names = Object.keys(parameters).filter(name => !optional.has(name) || Object.hasOwn(intent, name))
    if (exact(intent, ['kind', ...names]) && names.every(name => parameters[name]!(intent[name]))) {
      return intent as unknown as GameplayIntent
    }
    throw Error('Invalid gameplay intent')
  }
  if (intent?.kind === 'enter' && exact(intent, ['kind'])) return { kind: 'enter' }
  if (intent?.kind === 'move' && exact(intent, ['kind', 'x', 'y']) && axis(intent.x) && axis(intent.y)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'walk-to' && exact(intent, ['kind', 'frameId', 'x', 'y']) && id(intent.frameId) &&
      metres(intent.x) && metres(intent.y)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'approach' && exact(intent, ['kind', 'targetId']) && id(intent.targetId)) return intent as unknown as GameplayIntent
  if (intent?.kind === 'interact' && exact(intent, ['kind', 'action', 'targetId']) && id(intent.targetId) &&
      ['sit', 'enter-pod', ...physicalActions].includes(intent.action as string)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'read-notebook' && exact(intent, ['kind', 'section', 'from']) &&
      notebookSections.includes(intent.section as NotebookSection) && amount(intent.from)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'read-chart' && exact(intent, ['kind', 'section', 'from']) &&
      chartSections.includes(intent.section as ChartSection) && amount(intent.from)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'follow-marker' && exact(intent, ['kind', 'markerId']) && (intent.markerId === null || id(intent.markerId))) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'sync' && exact(intent, ['kind'])) return { kind: 'sync' }
  throw Error('Invalid gameplay intent')
}

export function decodeGameplayCommand(text: string): GameplayCommand {
  const value = fields(JSON.parse(text))
  if (!value || value.version !== gameplayVersion || value.kind !== 'command' ||
      !counter(value.sequence) || value.sequence === '0') throw Error('Invalid gameplay command')
  const intent = readIntention(value.intent)
  const base = ['version', 'kind', 'sequence', 'intent']
  if (intent.kind === 'interact' || isLifecycleIntent(intent)
    ? !exact(value, [...base, 'operationId']) || !id(value.operationId)
    : !exact(value, base)) throw Error('Invalid gameplay command identity')
  return value as unknown as GameplayCommand
}

export function encodeGameplayCommand(command: GameplayCommand) {
  const text = JSON.stringify(command)
  decodeGameplayCommand(text)
  return text
}

const triple = (value: unknown, validate: (part: unknown) => boolean) =>
  Array.isArray(value) && value.length === 3 && value.every(validate)

/** Close to a unit vector, or the ship's own place in the starting zone. */
function landingSite(value: unknown) {
  return value === 'home' || triple(value, axis) && Math.hypot(...value as Direction) > .9
}

function validDeposit(value: unknown) {
  const deposit = fields(value)
  return deposit !== null && exact(deposit, ['itemId', 'remaining']) && id(deposit.itemId) && amount(deposit.remaining)
}

function validItems(value: unknown) {
  const items = fields(value)
  return items !== null && Object.entries(items).every(([item, count]) => id(item) && amount(count) && count !== 0)
}

function validGear(value: unknown) {
  const gear = fields(value)
  return gear !== null && exact(gear, ['id', 'definitionId', 'remaining', 'location']) && id(gear.id) && id(gear.definitionId) &&
    durability(gear.remaining) && gearPlace(gear.location)
}

function validCargo(value: unknown, ...identity: string[]) {
  const cargo = fields(value)
  return cargo !== null && exact(cargo, [...identity, 'revision', 'items', 'grams', 'slots', 'capacityGrams', 'capacitySlots',
    ...(Object.hasOwn(cargo, 'gear') ? ['gear'] : [])]) && (!Object.hasOwn(cargo, 'gear') || Array.isArray(cargo.gear) && cargo.gear.every(validGear)) &&
    identity.every(name => id(cargo[name])) && counter(cargo.revision) && [cargo.grams, cargo.slots, cargo.capacityGrams, cargo.capacitySlots].every(amount) &&
    validItems(cargo.items)
}

const validStorage = (value: unknown) => Array.isArray(value) && value.every(store => validCargo(store, 'id'))

const validLifetime = ({ grade, expiresAtTick }: Fields) => (grade === null || lootGrades.includes(grade as LootGrade)) && (expiresAtTick === null || counter(expiresAtTick))
function validWreck(value: unknown) {
  const wreck = fields(value)
  return wreck !== null && exact(wreck, ['id', 'grade', 'expiresAtTick']) && id(wreck.id) && validLifetime(wreck)
}

function validLoot(value: unknown) {
  const loot = fields(value)
  if (!loot) return false
  const geared = Object.hasOwn(loot, 'gear')
  return exact(loot, ['id', 'revision', 'items', 'grams', 'grade', 'expiresAtTick', ...(geared ? ['gear'] : [])]) && validLifetime(loot) && id(loot.id) && counter(loot.revision) && amount(loot.grams) &&
    validItems(loot.items) && (!geared || Array.isArray(loot.gear) && loot.gear.every(validGear))
}

function validMachine(value: unknown) {
  const machine = fields(value)
  if (!machine) return false
  const { job: running, output: finished } = machine
  const job = fields(running), output = fields(finished)
  return exact(machine, [...(running === undefined ? [] : ['job']), ...(finished === undefined ? [] : ['output'])]) &&
    (running === undefined || job !== null && exact(job, ['id', 'recipeId', 'progress', 'paused']) && amount(job.id) && id(job.recipeId) &&
      axis(job.progress) && (job.progress as number) >= 0 && typeof job.paused === 'boolean') &&
    (finished === undefined || output !== null && exact(output, ['jobId', 'recipeId']) && amount(output.jobId) && id(output.recipeId))
}

function validUpgrade(value: unknown) {
  const module = fields(value), levels = fields(module?.levels), upgrading = fields(module?.upgrading)
  return module !== null && levels !== null && exact(module, ['levels', ...(module.upgrading === undefined ? [] : ['upgrading'])]) &&
    Object.entries(levels).every(([name, level]) => upgradedProperties.includes(name as UpgradedProperty) && amount(level)) &&
    (module.upgrading === undefined || upgrading !== null && exact(upgrading, ['property', 'progress']) &&
      upgradedProperties.includes(upgrading.property as UpgradedProperty) && axis(upgrading.progress) && (upgrading.progress as number) >= 0)
}

function validModule(value: unknown) {
  const module = fields(value)
  if (!module) return false
  const { condition, maximum, status, ...upgrade } = module
  return validUpgrade(upgrade) && amount(module.condition) && amount(module.maximum) &&
    (module.condition as number) <= (module.maximum as number) && moduleStatuses.includes(module.status as ModuleView['status'])
}

function validModules(value: unknown) {
  const modules = fields(value)
  return modules !== null && exact(modules, upgradedModules) && wearingModules.every(name => validModule(modules[name])) && validUpgrade(modules.storage)
}

function validLocker(value: unknown) {
  const locker = fields(value)
  return locker !== null && exact(locker, ['items', 'progress']) && validItems(locker.items) && axis(locker.progress) && (locker.progress as number) >= 0
}

const validHull = (value: unknown) => Array.isArray(value) && value.length <= 16 && value.every(entry => {
  const unit = fields(entry)
  return unit !== null && exact(unit, ['id', 'mount', 'remaining', 'own']) && id(unit.id) && id(unit.mount) && durability(unit.remaining) && typeof unit.own === 'boolean'
})
const validStored = (value: unknown) => Array.isArray(value) && value.length <= 256 && value.every(entry => {
  const unit = fields(entry)
  return unit !== null && exact(unit, ['id', 'remaining']) && id(unit.id) && durability(unit.remaining)
})
function validStabilizers(value: unknown) {
  const stabilizers = fields(value), beside = fields(stabilizers?.beside)
  return stabilizers !== null && exact(stabilizers, ['allowed', 'stored', 'hull', ...(beside ? ['beside'] : [])]) && typeof stabilizers.allowed === 'boolean' && validStored(stabilizers.stored) && validHull(stabilizers.hull) &&
    (!beside || exact(beside, ['shipId', 'allowed', 'hull', ...(Object.hasOwn(beside, 'program') ? ['program'] : [])]) && id(beside.shipId) && typeof beside.allowed === 'boolean' && validHull(beside.hull) &&
      (beside.program === undefined || stabilizerPrograms.includes(beside.program as StabilizerProgram)))
}

function validHold(value: unknown) {
  const hold = fields(value)
  return hold !== null && [...interruptions, ...freeRefusals, 'door-open'].includes(hold.reason as string) &&
    exact(hold, ['reason', ...(hold.reason === 'in-the-way' ? ['contactId'] : [])]) && (hold.reason !== 'in-the-way' || id(hold.contactId))
}
function validAutopilot(value: unknown) {
  const autopilot = fields(value)
  if (!autopilot) return false
  const { active, queue, held, outcomes } = autopilot
  const entry = (value: unknown, names: readonly string[]) => {
    const entry = fields(value)
    return entry !== null && exact(entry, ['id', 'program', ...names]) && id(entry.id) && validProgram(entry.program) &&
      names.every(name => name === 'why' ? entry.why === 'done' || interruptions.includes(entry.why as typeof interruptions[number]) : name === 'usedJ' ? amount(entry.usedJ) : counter(entry[name]))
  }
  return exact(autopilot, ['revision', 'queue', 'outcomes', ...(active === undefined ? [] : ['active']), ...(held === undefined ? [] : ['held'])]) && counter(autopilot.revision) &&
    (active === undefined || entry(active, ['startTick', 'usedJ'])) && (held === undefined || validHold(held)) &&
    Array.isArray(queue) && queue.every(value => entry(value, fields(value)?.startTick === undefined ? [] : ['startTick'])) &&
    Array.isArray(outcomes) && outcomes.every(value => entry(value, ['why', 'startTick', 'endTick', 'usedJ']))
}

function validShip(value: unknown) {
  const ship = fields(value)
  return ship !== null && exact(ship, ['id', 'revision', 'chargeJ', 'capacityJ', 'fuel', 'stock', 'fabricator', 'bench', 'modules', 'docking', 'stabilizers', ...['locker', 'autopilot'].filter(name => Object.hasOwn(ship, name))]) && id(ship.id) && ['allowed', 'refused'].includes(ship.docking as string) && validStabilizers(ship.stabilizers) &&
    (!Object.hasOwn(ship, 'locker') || validLocker(ship.locker)) && (!Object.hasOwn(ship, 'autopilot') || validAutopilot(ship.autopilot)) && counter(ship.revision) &&
    amount(ship.chargeJ) && amount(ship.capacityJ) && validModules(ship.modules) &&
    validItems(ship.stock) && validMachine(ship.fabricator) && validMachine(ship.bench) && Array.isArray(ship.fuel) && ship.fuel.every(slot => {
      if (slot === null) return true
      const fuel = fields(slot)
      return fuel !== null && exact(fuel, ['itemId', 'remaining']) && id(fuel.itemId) && axis(fuel.remaining) && (fuel.remaining as number) > 0
    })
}

function validGathering(value: unknown) {
  const gathering = fields(value)
  if (!gathering) return false
  const working = Object.hasOwn(gathering, 'targetId')
  const stopped = Object.hasOwn(gathering, 'stopped')
  return exact(gathering, [...(working ? ['targetId', 'progress'] : []), ...(stopped ? ['stopped'] : [])]) &&
    (!working || id(gathering.targetId) && axis(gathering.progress) && (gathering.progress as number) >= 0) &&
    (!stopped || ['moved', 'depleted', 'full', 'refused', 'exhausted', 'no-tool'].includes(gathering.stopped as string))
}

function validVitals(value: unknown) {
  const vitals = fields(value)
  return vitals !== null && exact(vitals, ['health', 'hunger', 'fatigue']) && typeof vitals.health === 'number' && vitals.health >= 0 &&
    vitals.health <= MAX_HEALTH && [vitals.hunger, vitals.fatigue].every(share => axis(share) && (share as number) >= 0)
}

const strength = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0
function validClimate(value: unknown) {
  const climate = fields(value)
  return climate !== null && exact(climate, ['temperatureC', 'radiation', 'toxicity']) && Number.isFinite(climate.temperatureC) &&
    strength(climate.radiation) && strength(climate.toxicity)
}
function validExposure(value: unknown) {
  const exposure = fields(value)
  return exposure !== null && exact(exposure, ['radiation', 'poison', 'harm']) &&
    [exposure.radiation, exposure.poison].every(meter => strength(meter) && (meter as number) <= 100) &&
    Array.isArray(exposure.harm) && exposure.harm.every(type => HAZARD_TYPES.includes(type))
}

const oneOf = (...values: unknown[]) => (value: unknown) => values.includes(value)
const details = { posture: oneOf('standing', 'seated', 'in-pod'), door: oneOf('open', 'closed'), deposit: validDeposit, loot: oneOf(true), marker: oneOf(true), wreck: oneOf(true), contact: validContact }

function validFlight(value: unknown) {
  const flight = fields(value)
  if (!flight) return false
  const optional = ['dockedTo', 'port', 'spin'].filter(name => Object.hasOwn(flight, name))
  const holders = [flight.dockedTo, flight.port].filter(holder => holder !== undefined)
  return exact(flight, ['status', 'velocity', 'heading', ...optional]) && holders.length < 2 && holders.every(id) && flightStatuses.includes(flight.status as FlightStatus) &&
    [flight.velocity, flight.heading, ...(optional.includes('spin') ? [flight.spin] : [])].every(vector => triple(vector, Number.isFinite))
}

function validContact(value: unknown) {
  const contact = fields(value)
  const moving = contact !== null && Object.hasOwn(contact, 'velocity')
  return contact !== null && exact(contact, ['as', ...(moving ? ['velocity'] : [])]) && ['ship', 'wreck', 'station', 'unknown'].includes(contact.as as string) &&
    (!moving || ['ship', 'wreck', 'station'].includes(contact.as as string) && triple(contact.velocity, Number.isFinite))
}

function validEntity(value: unknown) {
  const entity = fields(value)
  const detail = entity?.kind === 'character' ? 'posture' : entity?.kind === 'ship' ? 'door' :
    entity?.kind === 'object' ? (['loot', 'marker', 'wreck'] as const).find(name => Object.hasOwn(entity, name)) ?? 'deposit' :
    entity?.kind === 'scanner-contact' ? 'contact' : undefined
  const described = detail !== undefined && entity !== null && Object.hasOwn(entity, detail)
  const flying = (entity?.kind === 'ship' || detail === 'wreck') && Object.hasOwn(entity!, 'flight'), fitted = entity?.kind === 'ship' && Object.hasOwn(entity, 'locker')
  if (!entity || !exact(entity, ['id', 'kind', 'revision', 'position', ...(described ? [detail] : []), ...(flying ? ['flight'] : []), ...(fitted ? ['locker'] : [])]) ||
      fitted && !['planned', 'built'].includes(entity.locker as string) ||
      flying && !validFlight(entity.flight) ||
      described && !details[detail](entity[detail]) || !id(entity.id) ||
      !counter(entity.revision) || !['character', 'ship', 'object', 'scanner-contact'].includes(entity.kind as string)) return false
  const position = fields(entity.position)
  return position && exact(position, ['frameId', 'cells', 'offsets']) && id(position.frameId) &&
    triple(position.cells, cell) && triple(position.offsets, coordinate)
}

function validScanner(value: unknown) {
  const scanner = fields(value), chart = fields(scanner?.chart)
  return scanner !== null && exact(scanner, ['bodies', 'powered', 'chart']) && chart !== null && exact(chart, chartSections) && chartSections.every(section => counter(chart[section])) && Array.isArray(scanner.bodies) && scanner.bodies.every(bodyId) && typeof scanner.powered === 'boolean'
}

function validNotebook(value: unknown) {
  const notebook = fields(value)
  return notebook !== null && exact(notebook, notebookSections) && notebookSections.every(section => counter(notebook[section]))
}

function validGuidance(value: unknown) {
  const guidance = fields(value)
  return guidance !== null && id(guidance.markerId) && (Object.hasOwn(guidance, 'unavailable')
    ? exact(guidance, ['markerId', 'unavailable']) && guidance.unavailable === true
    : exact(guidance, ['markerId', 'distanceM', 'direction']) && metres(guidance.distanceM) && (guidance.distanceM as number) >= 0 &&
      Array.isArray(guidance.direction) && guidance.direction.length === 2 && guidance.direction.every(axis))
}

function validPod(value: unknown) {
  const pod = fields(value)
  return pod !== null && exact(pod, ['id', 'state', ...Object.hasOwn(pod, 'assigned') ? ['assigned'] : []]) && (pod.assigned ?? true) === true && id(pod.id) && podStates.includes(pod.state as PodView['state'])
}

const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))
function validTransferRequest(value: unknown) {
  const request = fields(value)
  return request !== null && exact(request, ['proposalId', 'expiresAt']) && id(request.proposalId) && time(request.expiresAt)
}
function validPodOffer(value: unknown) {
  const offer = fields(value)
  if (!offer || !id(offer.proposalId) || !id(offer.podId) || !time(offer.expiresAt)) return false
  if (!Object.hasOwn(offer, 'confirm')) return exact(offer, ['proposalId', 'podId', 'expiresAt'])
  const confirm = fields(offer.confirm)
  return exact(offer, ['proposalId', 'podId', 'expiresAt', 'confirm']) && confirm !== null && exact(confirm, ['runId', 'offlineRunId']) && id(confirm.runId) && id(confirm.offlineRunId)
}

function validTradeSide(value: unknown) {
  const side = fields(value)
  return side !== null && exact(side, ['items', 'confirmed', 'overfull', ...Object.hasOwn(side, 'gear') ? ['gear'] : []]) && validItems(side.items) &&
    (!Object.hasOwn(side, 'gear') || Array.isArray(side.gear) && side.gear.every(validGear)) && typeof side.confirmed === 'boolean' && typeof side.overfull === 'boolean'
}
function validTrade(value: unknown) {
  const trade = fields(value)
  return trade !== null && exact(trade, ['tradeId', 'revision', 'characterId', 'state', 'own', 'other']) && id(trade.tradeId) && counter(trade.revision) && id(trade.characterId) &&
    tradeStates.includes(trade.state as TradeView['state']) && validTradeSide(trade.own) && validTradeSide(trade.other)
}
function validTradeEnd(value: unknown) {
  const end = fields(value)
  return end !== null && exact(end, ['tradeId', 'outcome']) && id(end.tradeId) && (end.outcome === 'completed' || end.outcome === 'ended')
}

function validWay(value: unknown) {
  const way = fields(value)
  return way !== null && exact(way, ['frameId', 'points']) && id(way.frameId) && Array.isArray(way.points) && way.points.length > 0 && way.points.length <= MAX_WAYPOINTS &&
    way.points.every(point => Array.isArray(point) && point.length === 2 && point.every(metres))
}

function validSelf(value: unknown) {
  const self = fields(value)
  if (!self || !id(self.characterId) || !counter(self.lastProcessedInputSequence)) return false
  const expected = ['characterId', 'lastProcessedInputSequence']
  if (Object.hasOwn(self, 'route')) {
    if (!['planning', 'moving', 'arrived', 'failed'].includes(self.route as string)) return false
    expected.push('route')
  }
  if (Object.hasOwn(self, 'way') && self.route !== 'moving') return false
  for (const [name, valid] of [['way', validWay], ['cargo', (cargo: unknown) => validCargo(cargo)], ['storage', validStorage], ['loot', (value: unknown) => Array.isArray(value) && value.every(validLoot)], ['wreck', validWreck], ['toolUpgrades', (value: unknown) => Array.isArray(value) && value.every(id)], ['ship', validShip], ['podId', id], ['pod', validPod], ['gathering', validGathering], ['vitals', validVitals], ['climate', validClimate], ['exposure', validExposure], ['scanner', validScanner], ['notebook', validNotebook], ['guidance', validGuidance], ['transferRequest', validTransferRequest], ['podOffer', validPodOffer], ['partners', (value: unknown) => Array.isArray(value) && value.every(id)], ['trade', validTrade], ['tradeEnd', validTradeEnd]] as const) {
    if (!Object.hasOwn(self, name)) continue
    if (!valid(self[name])) return false
    expected.push(name)
  }
  return exact(self, expected)
}

function validDefinition(value: unknown) {
  const definition = fields(value), motion = definition && fields(definition.motion), environment = definition && fields(definition.environment), outside = environment && fields(environment.outside), safe = environment && fields(environment.safe)
  const positive = (number: unknown) => Number.isFinite(number) && (number as number) > 0, finite = (value: Fields) => Object.values(value).every(Number.isFinite)
  return !!definition && !!motion && !!environment && !!outside && !!safe &&
    exact(definition, ['revision', 'bodyId', 'starId', 'regionId', 'recipe', 'radiusM', 'landingCapM', 'ridgeFrequency', 'ridgePhase', 'motion', 'environment']) &&
    id(definition.revision) && id(definition.regionId) && bodyId(definition.bodyId) && bodyId(definition.starId) && typeof definition.recipe === 'string' && /^[a-f0-9]{64}$/.test(definition.recipe) &&
    ['radiusM', 'landingCapM', 'ridgeFrequency'].every(name => positive(definition[name])) && Number.isFinite(definition.ridgePhase) && (definition.ridgePhase as number) >= 0 && (definition.ridgePhase as number) < 1 &&
    exact(motion, ['starMassKg', 'planetMassKg', 'starRadiusM', 'orbitM', 'periodS', 'axes']) && ['starMassKg', 'planetMassKg', 'starRadiusM', 'orbitM', 'periodS'].every(name => positive(motion[name])) &&
    Array.isArray(motion.axes) && motion.axes.length === 3 && motion.axes.every(axis => Array.isArray(axis) && axis.length === 3 && axis.every(Number.isFinite)) &&
    exact(environment, ['version', 'revision', 'bodyId', 'safe', 'outside']) && environment.version === 1 && environment.bodyId === definition.bodyId && exact(outside, ['equatorC', 'poleC', 'radiation', 'toxicity']) && finite(outside) &&
    exact(safe, ['halfWidthM', 'temperatureC', 'radiation', 'toxicity']) && finite(safe)
}

export function decodeGameplayMessage(text: string): GameplayMessage {
  const value = fields(JSON.parse(text))
  if (!value || value.version !== gameplayVersion) throw Error('Unsupported gameplay message')
  const envelope = ['version', 'kind']
  switch (value.kind) {
    case 'connected':
      if (exact(value, [...envelope, 'connectionId']) && id(value.connectionId)) {
        return value as unknown as GameplayMessage
      }
      break
    case 'window':
      if (exact(value, [...envelope, 'window']) && id(value.window)) return value as unknown as GameplayMessage
      break
    case 'snapshot':
      if (exact(value, [...envelope, 'tick', 'epochS', 'catalogRevision', 'entities', ...(Object.hasOwn(value, 'self') ? ['self'] : [])]) &&
          (!Object.hasOwn(value, 'self') || validSelf(value.self)) && counter(value.tick) && Number.isFinite(value.epochS) &&
          id(value.catalogRevision) && Array.isArray(value.entities) && value.entities.every(validEntity) &&
          new Set(value.entities.map(entity => entity.id)).size === value.entities.length) {
        return value as unknown as GameplayMessage
      }
      break
    case 'receipt': {
      const expected = [...envelope, 'sequence', 'status']
      if (Object.hasOwn(value, 'operationId')) expected.push('operationId')
      if (Object.hasOwn(value, 'result')) expected.push('result')
      if (exact(value, expected) && counter(value.sequence) && value.sequence !== '0' &&
          receiptStatuses.includes(value.status as GameplayReceipt) &&
          (!expected.includes('operationId') || id(value.operationId)) &&
          (!expected.includes('result') || fields(value.result))) return value as unknown as GameplayMessage
      break
    }
    case 'world':
      if (exact(value, [...envelope, 'definition']) && validDefinition(value.definition)) return value as unknown as GameplayMessage
      break
    case 'unavailable':
      if (exact(value, envelope)) return { version: gameplayVersion, kind: 'unavailable' }
      break
  }
  throw Error('Invalid gameplay message')
}

export function encodeGameplayMessage(message: GameplayMessage) {
  const text = JSON.stringify(message)
  decodeGameplayMessage(text)
  return text
}
