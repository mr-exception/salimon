import { isPhysicalAction, type FreeFlightHold, type GameplayResult, type MeetingRefusal, type SiteRefusal } from '../../../core/src/gameplay-network/protocol.ts'
import { emptyQueue, refusalText } from './freeFlight.ts'
import { siteRefusals } from './landingSite.ts'
import { clockTime } from './time.ts'
import type { AboardScout } from './world.ts'
import type { OwnState, PanelServer, PlayerIntent } from './panelServer.ts'

export interface RequestProgress {
  /** `unanswered` may or may not have happened. Repeating it with its operation ID reports the first outcome. */
  readonly phase: 'idle' | 'waiting' | 'unanswered' | 'done' | 'refused'
  readonly message: string
  /** What Core told about the accepted request. */
  readonly answer?: GameplayResult
  /** The request that this outcome belongs to. */
  readonly intent?: PlayerIntent
}

export interface PanelState extends RequestProgress {
  readonly self: OwnState | undefined
  readonly clock: PanelServer['clock']
  readonly world: PanelServer['world']
  readonly scout: PanelServer['scout']
  readonly ground: PanelServer['ground']
  readonly partners: PanelServer['partners']
  readonly binding: PanelServer['binding']
  readonly live: boolean
  /** Why nothing can be requested now, not even by a character that is too tired to work. */
  readonly closed: string | undefined
  /** Why no work can be requested now. */
  readonly blocked: string | undefined
}

interface Pending {
  readonly characterId: string
  readonly intent: PlayerIntent
  readonly operationId: string
  readonly done: string
  /** The accepted answer. The panels wait until a snapshot shows the load and the ship that it names. */
  readonly answer?: GameplayResult
}

/** What a character can still do when it is exhausted. */
const restfulKinds: ReadonlySet<PlayerIntent['kind']> = new Set(['eat', 'prepare-logout', 'confirm-logout', 'cancel-logout', 'confirm-claim', 'cancel-claim', 'unassign-pod', 'confirm-unassign', 'cancel-unassign', 'issue-transfer-code',
  'revoke-transfer-code', 'submit-transfer', 'review-transfer', 'confirm-transfer-death', 'commit-transfer', 'cancel-trade', 'record-mark', 'rename-marker', 'record-route'])
const restful = (intent: PlayerIntent) => intent.kind === 'interact' ? !['sit', 'gather'].includes(intent.action) : restfulKinds.has(intent.kind)

const stabilizersRest = 'The stabilizers did not start. The other owner has to allow it, and nobody else may be turning that Scout.'

/** Actions at a spot say what to check. */
const refusals: Readonly<Partial<Record<PlayerIntent['kind'] | Extract<PlayerIntent, { kind: 'interact' }>['action'], string>>> = {
  open: 'The door did not move. Step clear of the doorway and try again.',
  close: 'The door did not move. Step clear of the doorway and try again.',
  gather: 'You cannot gather here now. Stand still next to the outcrop, and check that you have room for one more item.',
  sit: 'You cannot take the pilot chair now. Stand close to it and check that the Scout has energy.',
  'enter-pod': 'You cannot enter this pod now. It has to be in working order and empty, and you have to stand next to it.',
  'confirm-claim': 'You did not take the pod, because something changed. Enter it again to see what would happen now.',
  'cancel-claim': 'Nothing changed. That warning was already void.',
  'unassign-pod': 'The assignment stays, because something changed. Stand next to the pod and try again.',
  'confirm-unassign': 'The assignment stays, because something changed. Ask again to see what would happen now.',
  'cancel-unassign': 'Nothing changed. That warning was already void.',
  'prepare-logout': 'You can only log out safely inside your own working pod.',
  'confirm-logout': 'You did not log out, because something changed since the estimate. Prepare again.',
  'commit-transfer': 'You did not move. The offer may have ended, the owner may still have to confirm it, or one of you lost health in the last minute.',
  'invite-trade': 'No trade started. You have to stand close together, and neither of you may be trading already.',
  'accept-trade': 'The trade did not start. It may have ended because one of you moved.',
  'offer-trade': 'Your offer did not change. The terms changed first, or the trade ended. Check them and try again.',
  'confirm-trade': 'You did not confirm. The terms changed first, or the trade ended. Check them before you confirm again.',
  'cancel-trade': 'This trade was already over. Check what you carry.',
  'forecast-flight': 'No safe flight was found from here. Nothing has started.',
  'start-flight': 'The flight did not start. Plan it again to see what it needs.',
  'cancel-flight': 'This flight cannot stop safely now. It goes on.',
  'forecast-free': 'Nothing was planned. The Scout has to be closed and in orbit, and the start must still lie ahead.',
  'start-free': 'The program did not start. Plan it again to see why.',
  'queue-free': 'The program was not queued. Plan it again to see why.',
  'drop-queued': 'The queue did not change. This program may have started already.',
  'resume-queue': 'The queue did not change. Nothing holds it now.',
  'allow-docking': 'Nothing changed. Only the owner in the pilot chair decides about docking.',
  'refuse-docking': 'Nothing changed. Only the owner in the pilot chair decides about docking.',
  'allow-stabilizers': 'Nothing changed. Only the owner in the pilot chair decides about stabilizers.',
  'refuse-stabilizers': 'Nothing changed. Only the owner in the pilot chair decides about stabilizers.',
  'send-stabilizer': 'The stabilizer was not sent. Check that the other Scout is still beside yours, and that your Scout has energy.',
  'take-stabilizer': 'The stabilizer stays where it is. Check that there is room in Scout Storage and that the other Scout is still beside yours.',
  'stabilizers-stop': stabilizersRest, 'stabilizers-match': stabilizersRest, 'stabilizers-align': stabilizersRest, 'stabilizers-maintain': stabilizersRest,
  'record-mark': 'Nothing was recorded. Stand outdoors, and within 12 m of a feature to inspect it.',
  'deploy-marker': 'Nothing was deployed and you keep the kit. You may have moved, or a marker already stands here.',
  'rename-marker': 'The marker keeps its name, because it changed meanwhile. Try again.',
  'record-route': 'The route was not saved. It needs the pilot chair of your own Scout and two places that its scanner has measured.',
  'drop-items': 'Nothing was dropped. Stand up first, on the ground or on a deck.',
  'drop-gear': 'Nothing was dropped. Stand up first, on the ground or on a deck.',
  'place-gear': 'The server refused this. Nothing changed. Stand inside a Scout to change your gear.',
  'switch-suit': 'The server refused this. Nothing changed. Stand inside a Scout to change your gear.',
}

const meetingRefusals: Readonly<Record<MeetingRefusal, string>> = {
  unavailable: 'This ship cannot be met now. Only a ship that circles the planet without a flight program can.',
  occupied: 'Another ship is already on its way to this one, or every port of the station is taken.',
  turning: 'It turns too much to dock with it. Its pilot, or stabilizers on its hull, can stop that first.',
  'not-allowed': 'The other owner does not allow docking. They can allow it from their pilot chair.',
}

/** Some answers to transfer requests and flight plans are accepted and still say no. */
function declined({ kind, retryAt, reason, contactId }: GameplayResult, intent: PlayerIntent, scout: AboardScout | undefined) {
  if (kind === 'free-refused') return refusalText({ reason, contactId } as FreeFlightHold, scout?.scanner?.contacts ?? [])
  if (kind === 'site-refused') return siteRefusals[reason as SiteRefusal] ?? refusals['forecast-flight']
  if (kind === 'meeting-refused') return meetingRefusals[reason as MeetingRefusal] ?? refusals['forecast-flight']
  if (kind === 'rate-limited') return `Too many wrong codes. Try again after ${clockTime(String(retryAt))}.`
  if (kind !== 'unavailable') return undefined
  return intent.kind === 'submit-transfer'
    ? 'The pod was not offered. Check the code, stand next to your empty pod, and check that the other traveler is online. Neither of you may have lost health in the last minute.'
    : 'This offer has ended or something changed. Nothing moved. Ask for a new offer.'
}

const tooMuch = 'That was too much in a short time, so nothing happened. Wait a moment and try again.'

const idle: RequestProgress = { phase: 'idle', message: '' }

/** Whether a snapshot already holds a committed revision. What is out of reach is not waited for. */
const shows = (seen: { readonly revision: string } | undefined, committed: unknown) =>
  !seen || typeof committed !== 'string' || BigInt(seen.revision) >= BigInt(committed)

/** A ship without a queue is at its first revision. */
const queueOf = ({ ship }: OwnState) => ship && (ship.autopilot ?? emptyQueue)

/** A new mark or route has its own revision. A new or renamed marker shows with the load or by itself. */
const noted = ({ notebook, scanner }: OwnState, { kind, revision }: GameplayResult) => {
  const shown = kind === 'marked' ? notebook?.marks : kind === 'route-recorded' ? scanner?.chart.routes : undefined
  return shown === undefined || typeof revision !== 'string' || BigInt(shown) >= BigInt(revision)
}

/** A trade shows with the terms of the answer, or it is over. */
const traded = ({ trade, tradeEnd }: OwnState, { kind, tradeId, tradeRevision }: GameplayResult) =>
  kind === 'trade-ended' || kind === 'traded' ? trade?.tradeId !== tradeId : kind !== 'trade-changed' || typeof tradeRevision !== 'string' ||
    (trade ? trade.tradeId !== tradeId || BigInt(trade.revision) >= BigInt(tradeRevision) : tradeEnd?.tradeId === tradeId)

/** What the answer says decides the message, where one request can have different outcomes. */
const outcomes: Readonly<Record<string, string>> = {
  'confirm-claim': 'Nothing has changed yet. Read the warning first.', 'confirm-unassign': 'Nothing has changed yet. Read the warning first.',
  traded: 'The trade is complete. Both of you have what you agreed on.',
}

/** Core tells a new code once. An answer that was asked for again no longer has it. */
const messageOf = ({ kind, code }: GameplayResult, done: string) => kind === 'transfer-code' && typeof code !== 'string'
  ? 'Your new code got lost with the connection, and earlier codes no longer work. Create another one.' : outcomes[String(kind)] ?? done

/** Where these answers put the character. They name no revision, and older snapshots can still follow them. */
const places: Readonly<Record<string, AboardScout['posture']>> = { seated: 'seated', 'in-pod': 'in-pod', transferred: 'in-pod' }
const arrived = (scout: AboardScout | undefined, { kind }: GameplayResult) =>
  typeof kind !== 'string' || !Object.hasOwn(places, kind) || scout?.posture === places[kind]

function closedReason({ live, self }: PanelServer, phase: RequestProgress['phase']) {
  if (!live) return 'Connection lost. Waiting for the server.'
  if (!self) return 'Your character is not in the world.'
  if (phase === 'waiting') return 'Waiting for the server.'
  if (phase === 'unanswered') return 'The last request has no answer yet.'
  return undefined
}

/** Sends one panel request at a time. Panels only ever show what the server committed. */
export class ShipRequests {
  #progress = idle
  #pending: Pending | undefined
  #live: boolean
  #state: PanelState
  readonly #server: PanelServer
  readonly #newId: () => string
  readonly #listeners = new Set<() => void>()

  constructor(server: PanelServer, newId: () => string = () => server.newOperationId()) {
    this.#server = server
    this.#newId = newId
    this.#live = server.live
    this.#state = this.#read()
    server.subscribe(() => this.#observe())
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  /** Keeps its identity until something changes. */
  readonly state = () => this.#state

  /** `denial` is a refusal that the panel already knows. The server decides everything else. */
  send(intent: PlayerIntent, done: string, denial?: string) {
    const { self } = this.#server
    if ((restful(intent) ? this.#state.closed : this.#state.blocked) || !self) return
    if (denial) { this.#show({ phase: 'refused', message: denial }); return }
    this.#pending = { characterId: self.characterId, intent, operationId: this.#newId(), done }
    this.#ask()
  }

  /** Ask for the outcome of an unanswered request. It can never happen twice. */
  retry() {
    const { live, self } = this.#server
    if (this.#progress.phase === 'unanswered' && live && self?.characterId === this.#pending!.characterId) this.#ask()
  }

  /** Forget a shown outcome. An open request stays. */
  clear() {
    if (!this.#pending && this.#progress !== idle) this.#show(idle)
  }

  #ask() {
    const asked = this.#pending!, repeated = this.#progress.phase === 'unanswered'
    this.#show({ phase: 'waiting', message: 'Waiting for the server.' })
    const unanswered = () => {
      if (this.#pending === asked) this.#show({ phase: 'unanswered', message: 'No answer from the server yet. The request may or may not have happened.' })
    }
    this.#server.request(asked.intent, asked.operationId).then(({ status, result }) => {
      if (this.#pending !== asked) return
      // An earlier attempt may have happened, and Core did not look now.
      if (status === 'unavailable' || status === 'limited' && repeated) unanswered()
      else if (status === 'limited') this.#finish({ phase: 'refused', message: tooMuch })
      else if (status === 'accepted') this.#accept(asked, result)
      else this.#finish({ phase: 'refused', message: this.#refusal(asked.intent) })
    }, unanswered)
  }

  #accept(asked: Pending, result: GameplayResult | undefined) {
    const refusal = declined(result ?? {}, asked.intent, this.#server.scout)
    if (refusal) { this.#finish({ phase: 'refused', message: refusal }); return }
    this.#pending = { ...asked, answer: result ?? {} }
    this.#observe()
  }

  /** Receipts carry no reason, so only a changed load or ship can be told apart. */
  #refusal(intent: PlayerIntent) {
    const { cargo, ship, storage, loot } = this.#server.self ?? {}
    const store = 'containerId' in intent ? storage?.find(({ id }) => id === intent.containerId) : undefined
    const queue = this.#server.self && queueOf(this.#server.self)
    const changed = 'carriedRevision' in intent && cargo && cargo.revision !== intent.carriedRevision ||
      'shipRevision' in intent && ship && ship.revision !== intent.shipRevision ||
      'lootRevision' in intent && loot?.find(({ id }) => id === intent.lootId)?.revision !== intent.lootRevision ||
      'storedRevision' in intent && store && store.revision !== intent.storedRevision
    if ('routesRevision' in intent && this.#server.self?.scanner && this.#server.self.scanner.chart.routes !== intent.routesRevision) return 'The route was not saved, because your saved routes changed first. Try again.'
    if ('queueRevision' in intent && queue && queue.revision !== intent.queueRevision) return 'Refused, because the flight queue changed first. Look at it and try again.'
    return changed ? 'Refused, because the contents changed first. Nothing else happened. Check them and try again.'
      : refusals[intent.kind === 'interact' ? intent.action : intent.kind] ??
        'The server refused this. Nothing changed. Check that you stand close enough and try again.'
  }

  #finish(progress: RequestProgress) {
    this.#pending = undefined
    this.#show(progress)
  }

  #observe() {
    const { live, self } = this.#server
    const resumed = live && !this.#live
    this.#live = live
    const pending = this.#pending
    if (pending && live && self) {
      if (self.characterId !== pending.characterId) {
        this.#finish({ phase: 'refused', message: 'You control another character now. The last request belonged to the previous one.' })
        return
      }
      const { answer } = pending
      // A restart ends every trade, so a new connection may never show it.
      if (answer && shows(self.cargo, answer.carriedRevision) && shows(self.ship, answer.shipRevision) && shows(queueOf(self), answer.queueRevision) && noted(self, answer) && (resumed || traded(self, answer)) && arrived(this.#server.scout, answer)) {
        this.#finish({ phase: 'done', message: messageOf(answer, pending.done), answer, intent: pending.intent })
        return
      }
      if (resumed && this.#progress.phase === 'unanswered') {
        // Where the character stands may have changed, and the world shows whether a door moved.
        // The connection itself finds out how an exit ended.
        if (pending.intent.kind === 'confirm-logout' || pending.intent.kind === 'interact' && isPhysicalAction(pending.intent.action)) this.#finish(idle)
        else this.#ask()
        return
      }
    }
    this.#publish()
  }

  #show(progress: RequestProgress) {
    this.#progress = progress
    this.#publish()
  }

  #read(): PanelState {
    const { self, clock, world, scout, ground, partners, binding, live } = this.#server
    const closed = closedReason(this.#server, this.#progress.phase)
    return { ...this.#progress, self, clock, world, scout, ground, partners, binding, live, closed, blocked: closed ?? (self?.vitals?.fatigue === 0 ? 'You are too exhausted to work. Rest first.' : undefined) }
  }

  #publish() {
    this.#state = this.#read()
    for (const listener of this.#listeners) listener()
  }
}
