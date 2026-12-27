import type { LifecycleFrame } from '../characters/run-persistence'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { TOOL_UPGRADES } from '../crafting/gear-recipes'
import { BASE_MINING_WORK, extractionWork, gatherItem, GATHERING_REACH_M } from '../crafting/resourceGathering'
import type { CountedSource } from '../crafting/resourceInventory'
import { GATHERING_TOOL_ID } from '../crafting/scoutFabricator'
import { depositItems, holdsTool, type Deposit } from '../ship/item-custody'
import { inWorld, type ActCommand, type Avatar, type Gathering, type GatherRequest, type OnlineState } from './region-state'
import { abilities } from './vitals'
import { posture } from './walking'

export interface PlacedDeposit extends Deposit {
  readonly itemId: keyof typeof GATHERING_REACH_M
  readonly frame: LifecycleFrame
}

/** Work shared outcrops at the fixed tick. Items only move through the durable settlement of a gather request. */
export function openGathering(published: readonly PlacedDeposit[]) {
  const deposits = new Map(published.map(deposit => [deposit.id, deposit]))
  const remaining = ({ deposits }: OnlineState, deposit: Deposit) => deposits[deposit.id]?.remaining ?? depositItems(deposit)
  const source = (state: OnlineState, deposit: Deposit): CountedSource =>
    ({ id: deposit.id, resourceId: deposit.itemId, remainingCount: remaining(state, deposit) })
  const required = (state: OnlineState, deposit: Deposit) => extractionWork(source(state, deposit))
  const worked = (state: OnlineState, runId: string, depositId: string) => state.deposits[depositId]?.work[runId] ?? 0

  /** Tiredness slows work, rounded down to whole units. */
  const workPerTick = ({ cargo }: OnlineState, avatar: Avatar) =>
    Math.floor((TOOL_UPGRADES[(cargo[avatar.runId]?.toolUpgrades?.length ?? 0) - 1]?.workUnitsPerTick ?? BASE_MINING_WORK) *
      abilities(avatar).miningUnits / BASE_MINING_WORK)

  function reaches(avatar: Avatar, deposit: PlacedDeposit) {
    const { frame } = avatar
    const at = deposit.frame.position
    return posture(avatar) === 'standing' && frame.kind === 'planet-fixed' && frame.supportId === deposit.frame.supportId &&
      Math.hypot(...frame.position.map((value, axis) => value - at[axis]!)) <= GATHERING_REACH_M[deposit.itemId] + 1e-9
  }

  /** A tool in hand stays part of the load. It can be dropped, stored or traded away at any time. */
  function carriesTool({ cargo }: OnlineState, runId: string) {
    const load = cargo[runId]
    return load !== undefined && holdsTool(load.inventory)
  }

  /** Why the next whole item cannot be taken. */
  function blocked(state: OnlineState, runId: string, deposit: Deposit): 'no-tool' | 'depleted' | 'full' | null {
    if (!carriesTool(state, runId)) return 'no-tool'
    if (remaining(state, deposit) === 0) return 'depleted'
    const cargo = state.cargo[runId]
    if (!cargo) return 'full'
    try { gatherItem(cargo.inventory, source(state, deposit), RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) } catch { return 'full' }
    return null
  }

  function walks({ walks }: OnlineState, runId: string) {
    const walk = walks[runId]
    return walk?.route === 'planning' || walk?.route === 'moving' || Boolean(walk?.direction?.some(Boolean))
  }

  const halt = ({ depositId, ...tool }: Gathering, stopped?: Gathering['stopped']): Gathering =>
    ({ connectionId: tool.connectionId, ...(tool.settling && { settling: true }), ...(stopped && { stopped }) })

  return {
    deposits: published,
    remaining,

    /** Settle a tool or gathering action at its tick. Null refuses it and changes nothing. */
    act(state: OnlineState, fence: number, { connectionId, action, targetId }: ActCommand): OnlineState | null {
      const avatar = Object.values(state.avatars).find(entry =>
        inWorld(entry, fence) && !entry.grace && entry.connectionId === connectionId)
      if (!avatar) return null
      const { runId } = avatar
      const tool = state.tools[runId]
      const hold = (next: Gathering) => ({ ...state, tools: { ...state.tools, [runId]: next } })
      if (action === 'equip-tool') return targetId !== GATHERING_TOOL_ID || !carriesTool(state, runId) ? null : tool ? state : hold({ connectionId })
      if (action === 'stow-tool') {
        if (targetId !== GATHERING_TOOL_ID) return null
        const { [runId]: stowed, ...tools } = state.tools
        return stowed ? { ...state, tools } : state
      }
      const deposit = deposits.get(targetId)
      if (!deposit || !tool) return null
      if (action === 'stop-gathering') return tool.depositId === targetId ? hold(halt(tool)) : state
      if (action !== 'gather') return null
      if (tool.depositId === targetId) return state
      if (!abilities(avatar).canWork || walks(state, runId) || !reaches(avatar, deposit) || blocked(state, runId, deposit)) return null
      return hold({ ...halt(tool), depositId: targetId })
    },

    /** One tick of work for everyone still at their outcrop. */
    work(state: OnlineState, fence: number): OnlineState {
      let next = state
      for (const runId of Object.keys(state.tools).sort()) {
        const tool = state.tools[runId]!
        const deposit = tool.depositId === undefined ? undefined : deposits.get(tool.depositId)
        const avatar = state.avatars[runId]
        if (!deposit) continue
        const live = inWorld(avatar, fence) && !avatar.grace && avatar.connectionId === tool.connectionId
        const stopped = !live || walks(state, runId) || !reaches(avatar, deposit) ? 'moved' : !abilities(avatar!).canWork ? 'exhausted'
          // While an item settles, its balances are not known yet.
          : tool.settling ? null : blocked(state, runId, deposit)
        if (stopped) {
          next = { ...next, tools: { ...next.tools, [runId]: halt(tool, stopped) } }
          continue
        }
        const before = worked(state, runId, deposit.id)
        const cycle = required(state, deposit)
        const units = Math.min(before + workPerTick(state, avatar!), Math.max(before, tool.settling ? 2 * cycle : cycle))
        if (units === before) continue
        const { work = {} } = next.deposits[deposit.id] ?? {}
        next = { ...next, deposits: { ...next.deposits, [deposit.id]:
          { depositId: deposit.id, remaining: remaining(state, deposit), work: { ...work, [runId]: units } } } }
      }
      return next
    },

    /** Take the next finished item to settlement. The caller guarantees that no earlier outcome is pending. */
    complete(state: OnlineState, tick: string): { state: OnlineState; request?: GatherRequest } {
      const tools = { ...state.tools }
      // A settled item clears this mark. One that still has it was refused.
      for (const [runId, tool] of Object.entries(tools)) {
        if (tool.settling) tools[runId] = { connectionId: tool.connectionId, stopped: 'refused' }
      }
      const ready = Object.keys(tools).sort().filter(runId => {
        const deposit = deposits.get(tools[runId]!.depositId ?? '')
        return deposit && worked(state, runId, deposit.id) >= required(state, deposit) && !blocked(state, runId, deposit)
      })
      // The first candidate rotates so that no one waits forever.
      const runId = ready[Number(BigInt(tick) % BigInt(ready.length || 1))]
      if (runId === undefined) return { state: { ...state, tools } }
      const tool = tools[runId]!
      const deposit = deposits.get(tool.depositId!)!
      tools[runId] = { ...tool, settling: true }
      return { state: { ...state, tools }, request: { kind: 'gather', avatar: state.avatars[runId]!, depositId: deposit.id,
        remaining: remaining(state, deposit), carriedRevision: state.cargo[runId]!.revision, work: required(state, deposit) } }
    },

    /** What the character's own client sees while it holds the tool. */
    progress(state: OnlineState, runId: string) {
      const tool = state.tools[runId]
      if (!tool) return undefined
      const deposit = deposits.get(tool.depositId ?? '')
      return { ...(deposit && { targetId: deposit.id, progress: Math.min(1, worked(state, runId, deposit.id) / required(state, deposit)) }),
        ...(tool.stopped && { stopped: tool.stopped }) }
    },
  }
}
