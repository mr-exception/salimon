import { actionsFor, coreFrame, describe, spotOfObject, stateOf, targetIdOf, type SceneAction, type SceneObject } from './objects.ts'
import type { OnlineSession } from './session.ts'
import type { Use } from './uses.ts'

export interface CommandState {
  readonly phase: 'idle' | 'approaching' | 'failed'
  readonly message: string
}

interface Pending {
  readonly object: SceneObject
  readonly action: SceneAction['id']
  readonly name: string
  /** The walk that leads there. It is this command's only one. */
  readonly sequence: number
  readonly state: string
}

const idle: CommandState = { phase: 'idle', message: '' }

/** The one action that the player chose in a menu, until it is done. The character walks there first, and Core's own snapshot decides whether
 * it can be done on arrival. Any other movement ends the command, and nothing of it outlives the page or the connection. */
export class ObjectCommands {
  /** Does what the same button or key does for something in reach. */
  execute: (use: Use) => void = () => {}
  private readonly online: OnlineSession
  private readonly listeners = new Set<() => void>()
  private pending: Pending | undefined
  private current = idle

  /** Listens after the session, so that this sees what the session has already taken in. */
  constructor(online: OnlineSession) {
    this.online = online
    online.connection.subscribe(() => this.advance())
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  readonly state = () => this.current

  /** Do something with an object, after walking there if it is out of reach. */
  choose(object: SceneObject, action: SceneAction['id']) {
    const { online } = this, { view, live } = online.connection
    this.stop()
    const offer = live && view ? this.offer(object, action) : undefined
    if (!offer) return
    const { name, chosen: { reason, requiresApproach, use } } = offer
    if (reason) { this.fail(reason); return }
    if (!requiresApproach) { this.execute(use); return }
    const sequence = online.approach(targetIdOf(object), spotOfObject(view!, object)!)
    if (sequence === undefined) { this.fail('The server is still busy with your last steps. Try again.'); return }
    this.pending = { object, action, name, sequence, state: stateOf(view!, object) }
    this.become({ phase: 'approaching', message: `Walking to: ${name}. Escape stops you.` })
  }

  /** Forget the command and what was said about it. The character stops if it was on its way. */
  stop() {
    const { pending } = this
    this.clear()
    if (pending && this.online.asked === pending.sequence) this.online.halt()
  }

  /** Forget the command and what was said about it. */
  clear() {
    this.pending = undefined
    this.become(idle)
  }

  private offer(object: SceneObject, action: SceneAction['id']) {
    const { view, ownedShipId } = this.online.connection, frame = view && coreFrame(view)
    const found = frame && actionsFor(object, frame, ownedShipId), chosen = found?.actions.find(({ id }) => id === action)
    return chosen && { name: found!.name, chosen }
  }

  private advance() {
    const { pending, online } = this, { live, view } = online.connection
    if (!pending) {
      if (!live && this.current !== idle) this.clear()
      return
    }
    // Another walk, a key, Escape or a lost connection took over.
    if (!live || !view?.self || online.asked !== undefined && online.asked !== pending.sequence) { this.clear(); return }
    if (online.connection.refused === pending.sequence) { this.fail('The server did not take this walk. Try again.'); return }
    if (online.asked === undefined) { this.clear(); return }
    if (!spotOfObject(view, pending.object) || stateOf(view, pending.object) !== pending.state) { this.stop(); this.fail(`${pending.name}: something changed. Choose again.`); return }
    if (Number(view.self.lastProcessedInputSequence) < pending.sequence) return
    const { route } = view.self
    if (route === 'planning' || route === 'moving') return
    if (route === undefined) { this.clear(); return }
    if (route === 'failed') { this.fail(`You cannot get there: ${pending.name}. A door is closed, or something is in the way.`); return }
    // Taken before anything is done, so that a repeated snapshot does nothing.
    const offer = this.offer(pending.object, pending.action)
    this.clear()
    if (!offer) return
    const { chosen: { reason, requiresApproach, use } } = offer
    if (reason || requiresApproach) this.fail(reason ?? `${describe(use)[0]} is out of reach now. Choose again.`)
    else this.execute(use)
  }

  private fail(message: string) {
    this.pending = undefined
    this.become({ phase: 'failed', message })
  }

  private become(state: CommandState) {
    if (this.current === state) return
    this.current = state
    for (const listener of [...this.listeners]) listener()
  }
}
