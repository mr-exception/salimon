import { SCOUT_POD_BERTH } from '../movement/scout-geometry'
import type { PodOfferView, TransferRequestView } from '../gameplay-network/protocol'
import { inBerth, inWorld, podReachM, type Avatar, type OfferCheckRequest, type OnlineState, type PodOffer } from './region-state'

/** Whoever has the pod now, as far as this owner knows. A character that sleeps in it counts as such. */
const holderOf = ({ assigned }: OnlineState, podId: string) => Object.keys(assigned).find(runId => assigned[runId]!.podId === podId) ?? null

/** Everything in the live world that an offer depends on. While it stays the same, the durable checks would still pass. */
function witness(state: OnlineState, invitee: Avatar, offer: PodOffer): string {
  const { avatars, machines, storage, assigned, cargo } = state, { hostRunId, podId, shipId } = offer
  const host = avatars[hostRunId], pod = machines[shipId]?.machines.pod, holder = holderOf(state, podId)
  const person = (avatar: Avatar | undefined) => avatar && [avatar.fence, avatar.presenceRevision, avatar.sessionId, Boolean(avatar.grace), avatar.damagedAt]
  const near = host?.frame.kind === 'ship-local' && host.frame.supportId === shipId &&
    Math.hypot(host.frame.position[0] - SCOUT_POD_BERTH[0], host.frame.position[2] - SCOUT_POD_BERTH[1]) <= podReachM
  return JSON.stringify([person(host), person(invitee), near, cargo[hostRunId]?.revision, cargo[invitee.runId]?.revision,
    assigned[invitee.runId]?.podId, holder, holder && person(avatars[holder]),
    pod && [pod.power.podId, pod.power.operational, pod.occupant?.presence === 'offline' && pod.occupant.runId],
    Object.values(avatars).some(({ frame }) => frame.supportId === shipId && inBerth(frame)),
    storage[hostRunId]?.find(store => store.shipId === shipId)?.revision])
}

/** The next pod offer that ran out, or whose circumstances changed. Its durable record then decides whether it still stands.
 * A region does not know what an offer from another one depends on. For those, name that region and add its state. */
export function dueOffer(state: OnlineState, fence: number, tick: string, hostRegionId?: string): OfferCheckRequest | undefined {
  for (const avatar of Object.values(state.avatars)) {
    const { transferRequest: offer } = avatar
    if (!offer || !inWorld(avatar, fence) || offer.hostRegionId !== hostRegionId) continue
    const expired = BigInt(tick) >= BigInt(offer.expiresAtTick), seen = witness(state, avatar, offer)
    if (expired || seen !== offer.witness) return { kind: 'check-offer', avatar, proposalId: offer.proposalId, expired, witness: seen, tick }
  }
  return undefined
}

/** The next such offer among those from other regions. */
export function dueOfferAbroad(here: OnlineState, fence: number, tick: string, stateOf: (regionId: string) => OnlineState | undefined): OfferCheckRequest | undefined {
  for (const { transferRequest } of Object.values(here.avatars)) {
    const there = transferRequest?.hostRegionId === undefined ? undefined : stateOf(transferRequest.hostRegionId)
    if (!there) continue
    const both = { ...here, machines: there.machines, storage: there.storage, avatars: { ...there.avatars, ...here.avatars },
      assigned: { ...there.assigned, ...here.assigned }, cargo: { ...there.cargo, ...here.cargo } }
    const due = dueOffer(both, fence, tick, transferRequest!.hostRegionId)
    if (due) return due
  }
  return undefined
}

/** What the traveler sees of an offer. */
export const requestView = ({ proposalId, expiresAt }: PodOffer): TransferRequestView => ({ proposalId, expiresAt })

/** What the owner of the Scout sees of its open offer. */
export function offerOf({ avatars }: OnlineState, fence: number, hostRunId: string): PodOfferView | undefined {
  const invitee = Object.values(avatars).find(avatar => inWorld(avatar, fence) && avatar.transferRequest?.hostRunId === hostRunId)
  if (!invitee) return undefined
  const { proposalId, podId, expiresAt, offlineDeath } = invitee.transferRequest!
  return { proposalId, podId, expiresAt, ...(offlineDeath !== undefined && { confirm: { runId: invitee.runId, offlineRunId: offlineDeath } }) }
}
