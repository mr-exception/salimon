import type { ObservedRoute, RoutePoint } from '../../../core/src/exploration/chart.ts'
import type { ChartBody, ChartSection } from '../../../core/src/gameplay-network/protocol.ts'
import { report } from '../clientLog.ts'
import type { VisibleObject, VisibleWorld } from '../worldView/model.ts'
import type { Trajectory } from '../worldView/navigation.ts'
import { bodyObject } from './cockpitWorld.ts'
import { ConnectionLost } from './connection.ts'
import type { NotebookServer } from './notebook.ts'
import { readPages } from './pages.ts'
import { duration } from './time.ts'
import type { PublishedWorld } from './worlds.ts'

export interface ChartState {
  /** In the order of discovery. */
  readonly bodies: readonly ChartBody[]
  /** Oldest first. */
  readonly routes: readonly ObservedRoute[]
  /** False until every section was read once. */
  readonly read: boolean
}

const sections = ['bodies', 'routes'] as const satisfies readonly ChartSection[]
const empty: ChartState = { bodies: [], routes: [], read: false }
const retryMs = 1000

/** What Core keeps of the character's own discoveries and routes. It is read from the pilot seat, and only while someone looks at it,
 * because every pulse makes a new revision. */
export class NavigationChart {
  /** Whose it is and on which planet. Core keeps revisions for each of both. */
  #owner: string | undefined
  #state = empty
  #revisions: Partial<Record<ChartSection, string>> = {}
  #asking = false
  #restingUntilMs = 0
  readonly #server: NotebookServer
  readonly #nowMs: () => number
  readonly #listeners = new Set<() => void>()

  constructor(server: NotebookServer, nowMs: () => number = () => performance.now()) {
    this.#server = server
    this.#nowMs = nowMs
    server.subscribe(() => this.#observe())
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    this.#observe()
    return () => { this.#listeners.delete(listener) }
  }
  /** Keeps its identity until something changes. Without a connection it is what Core said last. */
  readonly state = () => this.#state

  #show(change: Partial<ChartState>) {
    this.#state = { ...this.#state, ...change }
    for (const listener of this.#listeners) listener()
  }

  #observe() {
    const { live, self, world } = this.#server
    if (!live || !self) return
    const owner = `${self.characterId}@${world?.revision}`
    if (owner !== this.#owner) {
      this.#owner = owner
      this.#revisions = {}
      this.#show(empty)
    }
    if (!self.scanner || !this.#listeners.size || this.#asking || this.#nowMs() < this.#restingUntilMs) return
    const { chart } = self.scanner
    const stale = sections.find(section => this.#revisions[section] === undefined || BigInt(chart[section]) > BigInt(this.#revisions[section]))
    if (!stale) return
    this.#asking = true
    this.#read(stale).catch((error: unknown) => {
      if (!(error instanceof ConnectionLost)) report('error', 'chart not read', {}, error)
      return false
    }).then(answered => {
      this.#asking = false
      this.#restingUntilMs = answered || owner !== this.#owner ? 0 : this.#nowMs() + retryMs
      if (answered) this.#observe()
    })
  }

  /** One question at a time leaves the queue to flying. */
  async #read(section: ChartSection) {
    const owner = this.#owner
    const pages = await readPages('chart', from => this.#server.ask({ kind: 'read-chart', section, from }), () => owner === this.#owner)
    if (!pages) return false
    if (pages === 'changed') return true
    this.#revisions = { ...this.#revisions, [section]: pages.revision }
    this.#show({ [section]: pages.entries, read: sections.every(name => this.#revisions[name] !== undefined) })
    return true
  }
}

/** The body as it was measured, or nothing when it was never measured in the axes and the world that this page draws. */
export function measuredObject({ id, observed }: ChartBody, world: PublishedWorld): VisibleObject | undefined {
  if (!observed || observed.frameId !== world.groundFrame || observed.catalogRevision !== world.revision) return undefined
  return bodyObject(world, id, observed.positionM, observed.velocityMps ?? [0, 0, 0])
}

/** The player's Scout now, among the places where its scanner last measured planets and stars. */
export const chartWorld = ({ epochS, ship }: VisibleWorld, bodies: readonly ChartBody[], world: PublishedWorld): VisibleWorld =>
  ({ epochS, ship, contacts: bodies.flatMap(body => measuredObject(body, world) ?? []) })

/** What a body of the chart is called from the planet where the player is. Bodies have no public names yet. */
export const bodyName = (id: string, world: PublishedWorld) => bodyObject(world, id, [0, 0, 0], [0, 0, 0])?.label ?? `Body ${id.split('.').slice(-2).join(' ')}`

/** Core's fixed clock. */
const ticksPerSecond = 60
/** How long ago a tick of Core was. */
export function ago(tick: string, now: number) {
  const seconds = (now - Number(tick)) / ticksPerSecond
  return seconds < 60 ? 'less than a minute ago' : duration(seconds) + ' ago'
}

/** How much a body of the chart can be trusted. `latest` is the tick of the latest paid pulse. */
export function knowledge({ observed }: ChartBody, latest: string, powered: boolean) {
  if (!observed) return 'Known, place not measured'
  return powered && observed.lastTick === latest ? 'Measured by the latest pulse' : 'Old measurement'
}

const pointName = ({ bodyId }: RoutePoint, world: PublishedWorld) => bodyId === undefined ? 'Your Scout' : bodyName(bodyId, world)
export const routeEnds = ({ origin, destination }: ObservedRoute, world: PublishedWorld) => `${pointName(origin, world)} to ${pointName(destination, world)}`

/** A straight line between the two places as they were. Nobody flies it. */
export function routeLine({ id, frameId, origin, destination }: ObservedRoute, { groundFrame }: PublishedWorld): Trajectory | undefined {
  return frameId === groundFrame ? { id, kind: 'plan', positionsM: [origin.positionM, destination.positionM] } : undefined
}
