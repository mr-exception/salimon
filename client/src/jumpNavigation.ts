import * as q from './exact.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'
import { removeCountItem, type ResourceInventory } from './resourceInventory.ts'
import { beginJump, discoveredJumpDirection, finishJump, type JumpEnvironment, type JumpIntent, type JumpState } from './jumpDrive.ts'
import { advanceModuleUpgrade, beginModuleUpgrade, freshModule } from './moduleProgression.ts'
import { allocatePowerTick } from './flightPhysics/powerLedger.ts'
import { applyRotation, brakeRotation, coastRotation, rotateToward, turnAction, type Rotation, type Turn } from './flightPhysics/rotation.ts'

interface DriveProject {
  readonly mountId: string
  readonly remainingTicks: number
  readonly contributed: Readonly<Record<string, number>>
}
interface ScheduledJump {
  readonly id: string
  readonly ownerId: string
  readonly startTick: number
  readonly intent: JumpIntent
  readonly turn?: Turn
}
export interface JumpNavigation {
  readonly tick: number
  readonly jump: JumpState
  readonly inventory: ResourceInventory
  readonly rotation: Rotation
  readonly project: DriveProject | null
  readonly queue: readonly ScheduledJump[]
  readonly lastResult?: 'arrived' | 'unsafe' | 'interrupted' | 'cancelled'
  readonly failures: Readonly<Record<string, 'unsafe' | 'interrupted' | 'cancelled'>>
}
export interface NavigationFixture {
  readonly environment: JumpEnvironment
  readonly mount: { readonly id: string; readonly fits: boolean; readonly reachable: boolean }
  readonly constructionInputs: Readonly<Record<string, number>>
  readonly constructionTicks: number
  readonly commissioningWatts: number
  readonly destinationFailed?: boolean
}

function owner(state: JumpNavigation, actor: string) {
  if (!actor || actor !== state.jump.ownerId) throw Error('Navigation owner required')
}

export function placeDriveBlueprint(state: JumpNavigation, actor: string, fixture: NavigationFixture): JumpNavigation {
  owner(state, actor)
  const { mount, constructionInputs, constructionTicks, environment } = fixture
  if (state.project || state.jump.drive || !mount.id || !mount.fits || !mount.reachable || environment.definition.kind !== 'jumpDrive') {
    throw Error('Drive mount unavailable')
  }
  if (!Number.isSafeInteger(constructionTicks) || constructionTicks < 1 || !Object.keys(constructionInputs).length ||
      Object.entries(constructionInputs).some(([id, count]) => !Object.hasOwn(WHOLE_ITEM_CATALOG, id) || !Number.isSafeInteger(count) || count < 1)) {
    throw Error('Invalid construction fixture')
  }
  return { ...state, project: { mountId: mount.id, remainingTicks: constructionTicks, contributed: {} } }
}

export function contributeDriveItem(state: JumpNavigation, actor: string, itemId: string, fixture: NavigationFixture): JumpNavigation {
  owner(state, actor)
  const { project } = state
  const { mount, constructionInputs } = fixture
  if (!project || state.jump.drive || project.mountId !== mount.id || !mount.reachable || !mount.fits ||
      !Object.hasOwn(constructionInputs, itemId)) throw Error('Contribution unavailable')
  const count = (project.contributed[itemId] ?? 0) + 1
  if (count > constructionInputs[itemId]!) throw Error('This input is already fully funded')
  const inventory = removeCountItem(state.inventory, itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  return { ...state, inventory, project: { ...project, contributed: { ...project.contributed, [itemId]: count } } }
}

export function upgradeDrive(state: JumpNavigation, actor: string, property: 'n' | 'durability',
  blueprints: ReadonlySet<string>, fixture: NavigationFixture): JumpNavigation {
  owner(state, actor)
  const { jump } = state
  if (!jump.drive || !state.project || state.project.mountId !== fixture.mount.id || !fixture.mount.reachable) throw Error('Drive unavailable')
  const result = beginModuleUpgrade(fixture.environment.definition, { revision: jump.revision, module: jump.drive, inventory: state.inventory },
    { revision: jump.revision, property }, { permitted: true, safetyLocked: !!jump.pending || jump.assistActive,
      inactive: jump.enginesOff, blueprints }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  return { ...state, inventory: result.state.inventory, jump: { ...jump, drive: result.state.module, revision: result.state.revision } }
}

export function scheduleJump(state: JumpNavigation, actor: string, id: string, startTick: number, intent: JumpIntent,
  env: JumpEnvironment): JumpNavigation {
  owner(state, actor)
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id) || state.queue.some(entry => entry.id === id) || Object.hasOwn(state.jump.outcomes, id) ||
      Object.hasOwn(state.failures, id) || !Number.isSafeInteger(startTick) || startTick <= state.tick || state.queue.length >= 32) {
    throw Error('Invalid or already scheduled jump')
  }
  if (intent.kind === 'manual' && q.cmp(q.decode(intent.lightSeconds), q.ZERO) <= 0) throw Error('Positive jump distance required')
  if (!state.jump.drive || (intent.kind === 'discovered' && !env.chart.has(intent.targetId))) throw Error('Jump target or drive unavailable')
  return { ...state, queue: [...state.queue, { id, ownerId: actor, startTick, intent: structuredClone(intent) }] }
}

export function cancelScheduledJump(state: JumpNavigation, actor: string, id: string, env: JumpEnvironment): JumpNavigation {
  owner(state, actor)
  if (!state.queue.some(entry => entry.id === id)) return state
  const { jump } = state
  const refunded = jump.pending?.id === id ? finishJump(jump, actor, id, jump.revision, 'cancel', env) : jump
  return { ...state, jump: refunded, queue: state.queue.filter(entry => entry.id !== id),
    lastResult: 'cancelled', failures: { ...state.failures, [id]: 'cancelled' } }
}

function finishEntry(state: JumpNavigation, entry: ScheduledJump, result?: 'unsafe' | 'interrupted' | 'cancelled'): JumpNavigation {
  return { ...state, lastResult: result ?? 'arrived', queue: state.queue.slice(1),
    failures: result ? { ...state.failures, [entry.id]: result } : state.failures }
}

/** A verified scenario clock supplies each consecutive tick; player connection is irrelevant. */
export function advanceJumpNavigation(opening: JumpNavigation, tick: number, fixture: NavigationFixture): JumpNavigation {
  if (!Number.isSafeInteger(tick) || tick !== opening.tick + 1) throw Error('Nonconsecutive navigation tick')
  const env = fixture.environment
  let state = { ...opening, tick }
  let { jump, project } = state
  if (!jump.drive && project && project.mountId === fixture.mount.id && fixture.mount.fits &&
      Object.entries(fixture.constructionInputs).every(([id, count]) => project!.contributed[id] === count)) {
    project = { ...project, remainingTicks: project.remainingTicks - 1 }
    if (project.remainingTicks === 0) jump = { ...jump, drive: freshModule(env.definition) }
  }
  const commissioning = jump.drive?.commissioning
  if (commissioning && jump.enginesOff && !jump.assistActive && !jump.pending && fixture.mount.fits) {
    // The local fixture's upgrade budget is expressed in quanta. Pay only what this tick can afford.
    const watts = Math.min(commissioning.remainingQ, jump.power.freeQ, fixture.commissioningWatts)
    const allocation = allocatePowerTick(jump.power, jump.power.revision, [{ consumerId: 'drive-upgrade', eligibility: 'ordinary',
      priority: 0, watts, shortage: 'pause' }], { maxWatts: 0, availableQ: 0 })
    jump = { ...jump, power: allocation.state,
      drive: advanceModuleUpgrade(env.definition, jump.drive!, allocation.spentQ, { safeToWork: true, commissioned: true }) }
  }
  state = { ...state, jump, project }
  const entry = state.queue[0]
  if (!entry || tick < entry.startTick) {
    if (!Math.hypot(...state.rotation.omega)) return state
    const rotation = coastRotation(state.rotation)
    return { ...state, rotation, jump: { ...jump, forward: rotation.heading } }
  }
  const cancel = (reason: 'unsafe' | 'interrupted' | 'cancelled') => {
    const pending = state.jump.pending
    const refunded = pending?.id === entry.id ? finishJump(state.jump, state.jump.ownerId, entry.id, state.jump.revision, 'cancel', env) : state.jump
    return finishEntry({ ...state, jump: refunded }, entry, reason)
  }
  if (entry.ownerId !== jump.ownerId) return cancel('cancelled')
  if (jump.pending) {
    if (jump.pending.id !== entry.id) return state
    if (fixture.destinationFailed) return cancel('interrupted')
    if (!env.destinationReady) return state
    try {
      return finishEntry({ ...state, jump: finishJump(jump, entry.ownerId, entry.id, jump.revision, 'commit', env) }, entry)
    } catch { return cancel('unsafe') }
  }
  if (!jump.enginesOff || jump.assistActive || (env.phase !== 'stable-orbit' && env.phase !== 'space')) return cancel('unsafe')
  if (entry.intent.kind === 'discovered') {
    let desired
    try { desired = discoveredJumpDirection(jump.position, entry.intent.targetId, env.chart).direction } catch { return cancel('unsafe') }
    const turn = entry.turn ?? (Math.hypot(...state.rotation.omega) === 0 ? rotateToward(state.rotation, desired) : undefined)
    const action = turn ? turnAction(turn) : brakeRotation(state.rotation)
    if (action) {
      const power = allocatePowerTick(jump.power, jump.power.revision, [{ consumerId: 'drive-alignment', eligibility: 'ordinary',
        priority: 0, watts: action.watts, shortage: 'pause' }], { maxWatts: 0, availableQ: 0 })
      const funded = power.spentQ === action.watts
      const rotation = funded ? applyRotation(state.rotation, action) : coastRotation(state.rotation)
      const nextTurn = funded && turn && turn.step + 1 < 2 * turn.halfTicks ? { ...turn, step: turn.step + 1 } : undefined
      const next = { ...state, rotation, jump: { ...jump, forward: rotation.heading, power: power.state },
        queue: [{ ...entry, turn: nextTurn }, ...state.queue.slice(1)] }
      return funded ? next : finishEntry(next, entry, 'unsafe')
    }
  }
  if (Math.hypot(...state.rotation.omega)) return cancel('unsafe')
  try { return { ...state, jump: beginJump(jump, entry.ownerId, entry, jump.revision, env) } } catch { return cancel('unsafe') }
}
