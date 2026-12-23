import { podPowerRequests, servicePodPower, validatePodPower, type PodLoad, type PodPowerState } from '../characters/pod-power.ts'
import * as q from '../crafting/exact.ts'
import type { ResourceInventory } from '../crafting/resourceInventory.ts'
import { advanceModuleUpgrade, freshModule, moduleFactor, restoreModule, type ModuleState } from './module-progression.ts'
import { installedView, repairInstalled, SCOUT_MODULE_BALANCE, SCOUT_MODULES, upgradeInstalled } from './scout-modules.ts'

export type PodUpgrade = Pick<ModuleState, 'levels' | 'commissioning'>

/** A ship's Stasis Pod as its region owner runs it. Its durability counts occupied ticks. */
export interface LivePod {
  readonly power: PodPowerState
  readonly upgrade: PodUpgrade
  /** Whoever sleeps in it offline, or is inside it now. */
  readonly occupant: PodLoad['occupant']
}

const definition = SCOUT_MODULES.pod
const { points, podLifeDays } = SCOUT_MODULE_BALANCE
const ticksPerPoint = BigInt(podLifeDays * 86_400 * 60 / points)

/** The last tick of its life leaves a pod broken, so it has one more than the days it must last. */
const podLife = (state: ModuleState) => {
  const [ticks] = q.mul(q.ratio(BigInt(points) * ticksPerPoint), moduleFactor(definition, state, 'durability'))
  return Number(ticks) + 1
}

/** The pod in the points that its prices and panel use. */
const asModule = ({ power: { durability }, upgrade }: LivePod): ModuleState => {
  const state = { ...freshModule(definition), ...upgrade }
  return restoreModule(definition, { ...state, durability: q.encode(q.ratio(BigInt(Math.min(durability, podLife(state) - 1)), ticksPerPoint)) })
}

/** Put a changed module back. Only a repair changes its durability. */
function withModule(pod: LivePod, state: ModuleState): LivePod {
  const { levels, commissioning } = state
  const maximumDurability = podLife(state)
  const [ticks] = q.mul(q.decode(state.durability), q.ratio(ticksPerPoint))
  const repaired = state.durability === asModule(pod).durability ? 0
    : (Number(ticks) === maximumDurability - 1 ? maximumDurability : Number(ticks)) - pod.power.durability
  const power = servicePodPower(pod.power, { ...pod.power.rating, maximumDurability }, repaired)
  return { ...pod, upgrade: { levels, commissioning }, power: { ...power, operational: power.durability > 0 } }
}

export function validateLivePod(pod: LivePod): LivePod {
  validatePodPower(pod.power)
  if (pod.power.rating.maximumDurability !== podLife(asModule(pod))) throw Error('Invalid pod life')
  return pod
}

/** The live pod of a committed record. */
export const installedPod = ({ power, upgrade = { levels: {}, commissioning: null } }: { readonly power: PodPowerState; readonly upgrade?: PodUpgrade },
  occupant: LivePod['occupant'] = null): LivePod => validateLivePod({ power, upgrade, occupant })

/** An offline occupant dies with its pod, so nothing can bring that pod back before the death has settled. */
export const podFailed = ({ power, occupant }: LivePod) => occupant?.presence === 'offline' && !power.operational

export const podLoads = (pod: LivePod) => podFailed(pod) ? [] : podPowerRequests([{ pod: pod.power, occupant: pod.occupant }])

/** One live tick: an occupied pod wears while its draw is paid, and an empty one only needs that draw to be there. */
export function stepPod(pod: LivePod, paidQ: number, storedQ: number): LivePod {
  const { power, occupant } = pod
  const { watts, wearPerTick } = power.rating
  if (podFailed(pod)) return pod
  const funded = (occupant ? paidQ : storedQ) >= watts
  const durability = occupant && funded ? Math.max(0, power.durability - wearPerTick) : power.durability
  const operational = funded && durability > 0
  return durability === power.durability && operational === power.operational ? pod : { ...pod, power: { ...power, durability, operational } }
}

/** Work on a pod waits while someone is inside, so it never takes the pod from a character that needs it. */
export const podWorkQ = ({ upgrade: { commissioning }, occupant }: LivePod) => occupant ? 0 : commissioning?.remainingQ ?? 0

export const commissionPod = (pod: LivePod, paidQ: number): LivePod =>
  paidQ ? withModule(pod, advanceModuleUpgrade(definition, asModule(pod), paidQ, { safeToWork: true, commissioned: true })) : pod

function requireEmpty({ occupant }: LivePod) {
  if (occupant) throw Error('Pod is occupied')
}

export function repairPod(pod: LivePod, minerals: number, inventory: ResourceInventory) {
  requireEmpty(pod)
  const { module, ...paid } = repairInstalled(definition, asModule(pod), minerals, inventory)
  return { pod: withModule(pod, module), ...paid }
}

export function upgradePod(pod: LivePod, level: number, inventory: ResourceInventory) {
  requireEmpty(pod)
  const { module, multiplier, ...paid } = upgradeInstalled(definition, asModule(pod), 'durability', level, inventory)
  return { pod: withModule(pod, module), ...paid }
}

export const podView = (pod: LivePod) => installedView(definition, asModule(pod))
