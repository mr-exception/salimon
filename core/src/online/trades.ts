import type { ClientSession } from 'mongodb'
import { emptyOffer, exchange, offersNothing, overfull, type Offer } from '../crafting/exchange'
import type { GearView, TradeIntent, TradeSideView, TradeView } from '../gameplay-network/protocol'
import type { Cargo, openItemCustody } from '../ship/item-custody'
import type { CharacterBinding } from '../ship/character-custody'
import { inHandsReach } from './loot'
import { inWorld, type Avatar } from './region-state'
import { abilities } from './vitals'

/** Two characters that may exchange things. It reserves nothing: what is offered stays in its owner's load until both confirmed.
 * It lives only in the running region, like walking input, so a restart ends it. */
export interface Trade {
  readonly tradeId: string
  /** Grows with every change of the terms. A confirmation names the one that its player saw. */
  readonly revision: number
  /** Who invited, and who was invited. */
  readonly between: readonly [string, string]
  /** Absent until the invited one accepted. */
  readonly open?: true
  /** Both offers, in the same order. */
  readonly offers: readonly [Offer, Offer]
  /** Who agreed to this revision. */
  readonly confirmed: readonly string[]
  /** Revisions of both loads for which these terms hold. */
  readonly loads: readonly [number, number]
}

/** How the last trade of a character ended. */
export interface TradeEnd {
  readonly tradeId: string
  readonly outcome: 'completed' | 'ended'
}

export interface TradeWorld {
  readonly avatars: Readonly<Record<string, Avatar>>
  readonly cargo: Readonly<Record<string, Cargo>>
  readonly trades: Readonly<Record<string, Trade>>
  readonly tradeEnds: Readonly<Record<string, TradeEnd>>
}

/** What one request does to a trade: new terms, an end without an exchange, or the exchange that both agreed to. */
export type TradeStep = { readonly trade: Trade } | { readonly ended: Trade } | { readonly agreed: Trade }

const free = (avatar: Avatar | undefined, fence: number): avatar is Avatar => inWorld(avatar, fence) && !avatar.grace && abilities(avatar).canWork
/** Whether two characters can hand things to each other: both awake, standing and as near as loot has to be. */
const together = (one: Avatar | undefined, other: Avatar | undefined, fence: number) =>
  free(one, fence) && free(other, fence) && one.runId !== other.runId && inHandsReach(one, other.frame) && inHandsReach(other, one.frame)

export const tradeOf = ({ trades }: Pick<TradeWorld, 'trades'>, runId: string) => Object.values(trades).find(({ between }) => between.includes(runId))

/** Everyone that a character could trade with where it stands. */
export const partners = ({ avatars }: Pick<TradeWorld, 'avatars'>, fence: number, avatar: Avatar) =>
  Object.values(avatars).filter(other => together(avatar, other, fence)).map(({ runId }) => runId)

const loadsOf = ({ cargo }: Pick<TradeWorld, 'cargo'>, { between: [one, other] }: Pick<Trade, 'between'>) => {
  const first = cargo[one], second = cargo[other]
  return first && second && [first, second] as const
}

/** Which loads would be too full after the exchange, in the order of the trade. */
export function overfullAfter(world: Pick<TradeWorld, 'cargo'>, trade: Trade): readonly [boolean, boolean] {
  const [first, second] = loadsOf(world, trade)!
  const [one, other] = exchange([first.inventory, second.inventory], trade.offers)
  return [overfull(one), overfull(other)]
}

/** The part of an offer that its owner still carries loose. */
function still({ items, gear }: Offer, { inventory: { items: held, equipment } }: Cargo): Offer {
  return { items: Object.fromEntries(Object.entries(items).flatMap(([id, count]) => held[id] ? [[id, Math.min(count, held[id]!)]] : [])),
    gear: gear.filter(id => equipment?.instances.some(entry => entry.id === id && entry.location.kind === 'inventory')) }
}

/** End trades whose characters are no longer together, and take back what no longer holds after a load changed. */
export function keepTrades<World extends TradeWorld>(world: World, fence: number): World {
  let { trades, tradeEnds } = world
  for (const trade of Object.values(trades)) {
    const { tradeId, between: [one, other], loads, offers } = trade
    const carried = loadsOf(world, trade)
    if (!carried || !together(world.avatars[one], world.avatars[other], fence)) {
      ({ trades, tradeEnds } = endTrade({ trades, tradeEnds }, trade, 'ended'))
    } else if (carried.some(({ revision }, side) => revision !== loads[side])) {
      trades = { ...trades, [tradeId]: { ...trade, revision: trade.revision + 1, confirmed: [], loads: [carried[0].revision, carried[1].revision],
        offers: [still(offers[0], carried[0]), still(offers[1], carried[1])] } }
    }
  }
  return trades === world.trades ? world : { ...world, trades, tradeEnds }
}

/** Remove a trade and tell both characters how it ended. */
export function endTrade({ trades, tradeEnds }: Pick<TradeWorld, 'trades' | 'tradeEnds'>, { tradeId, between: [one, other] }: Trade, outcome: TradeEnd['outcome']) {
  const { [tradeId]: _, ...rest } = trades, end = { tradeId, outcome }
  return { trades: rest, tradeEnds: { ...tradeEnds, [one]: end, [other]: end } }
}

/** Show an outcome of `decide`. One that settled after its trade had ended changes nothing. */
export function putTrade({ trades, tradeEnds }: Pick<TradeWorld, 'trades' | 'tradeEnds'>, trade: Trade) {
  const { tradeId, revision, between: [one, other] } = trade
  if (revision && !Object.hasOwn(trades, tradeId)) return { trades, tradeEnds }
  const { [one]: _, [other]: __, ...ends } = tradeEnds
  return { trades: { ...trades, [tradeId]: trade }, tradeEnds: ends }
}

/** What one side of a trade sees of it. It shows nothing of the other load except the offer. */
export function tradeView(world: TradeWorld, runId: string): TradeView | undefined {
  const trade = tradeOf(world, runId), loads = trade && loadsOf(world, trade)
  if (!trade || !loads) return undefined
  const { tradeId, revision, open, between, offers, confirmed } = trade, own = between[0] === runId ? 0 : 1, other = own ? 0 : 1
  const full = overfullAfter(world, trade)
  const side = (index: 0 | 1): TradeSideView => {
    const { items, gear } = offers[index], instances = loads[index].inventory.equipment?.instances ?? []
    const offered = instances.filter(({ id, location }) => gear.includes(id) || location.kind === 'installed' && gear.includes(location.suitId)) as readonly GearView[]
    return { items, ...(offered.length && { gear: offered }), confirmed: confirmed.includes(between[index]), overfull: full[index] }
  }
  return { tradeId, revision: String(revision), characterId: between[other], state: open ? 'open' : own ? 'invited' : 'inviting', own: side(own), other: side(other) }
}

/** Decide one request of a character in the world. A request that the rules refuse throws. */
export function decide(world: TradeWorld, fence: number, runId: string, intent: TradeIntent, newId: () => string): TradeStep {
  if (intent.kind === 'invite-trade') {
    const { characterId } = intent
    if (!together(world.avatars[runId], world.avatars[characterId], fence)) throw Error('Nobody to trade with is within reach')
    if (tradeOf(world, runId) || tradeOf(world, characterId)) throw Error('One of them already trades')
    const between = [runId, characterId] as const, loads = loadsOf(world, { between })
    if (!loads) throw Error('Unknown load')
    return { trade: { tradeId: newId(), revision: 0, between, offers: [emptyOffer, emptyOffer], confirmed: [], loads: [loads[0].revision, loads[1].revision] } }
  }
  const trade = Object.hasOwn(world.trades, intent.tradeId) ? world.trades[intent.tradeId] : undefined
  if (!trade?.between.includes(runId)) throw Error('Trade has ended')
  if (intent.kind === 'cancel-trade') return { ended: trade }
  const { between: [inviter, invited], revision, confirmed } = trade
  if (!together(world.avatars[inviter], world.avatars[invited], fence)) throw Error('Nobody to trade with is within reach')
  if (intent.kind === 'accept-trade') {
    if (trade.open || runId !== invited) throw Error('Nothing to accept')
    return { trade: { ...trade, revision: revision + 1, open: true } }
  }
  if (!trade.open) throw Error('The other one has not accepted yet')
  const loads = loadsOf(world, trade)
  if (!loads || intent.tradeRevision !== String(revision) || loads.some((load, side) => load.revision !== trade.loads[side])) throw Error('The terms changed')
  const own = runId === inviter ? 0 : 1
  if (intent.kind === 'offer-trade') {
    const offer = { items: intent.items, gear: intent.gear }
    // Only things that this character holds loose can be offered.
    exchange([loads[own].inventory, loads[1 - own]!.inventory], [offer, emptyOffer])
    return { trade: { ...trade, revision: revision + 1, confirmed: [], offers: own ? [trade.offers[0], offer] : [offer, trade.offers[1]] } }
  }
  if (trade.offers.every(offersNothing)) throw Error('Nothing is offered')
  if (overfullAfter(world, trade).some(Boolean)) throw Error('Someone cannot carry that much')
  const agreed = { ...trade, confirmed: [...confirmed.filter(id => id !== runId), runId] }
  return agreed.confirmed.length === 2 ? { agreed } : { trade: agreed }
}

/** Exchange what both agreed to, inside the caller's transaction. The caller checks both live sessions there. */
export function settleTrade(items: ReturnType<typeof openItemCustody>, { between, offers, loads, confirmed }: Trade,
  bindings: readonly [CharacterBinding, CharacterBinding], session: ClientSession) {
  if (between.some((runId, side) => !confirmed.includes(runId) || bindings[side]!.characterId !== runId)) throw Error('Both have to confirm')
  return items.exchange([{ binding: bindings[0], carriedRevision: loads[0], offer: offers[0] }, { binding: bindings[1], carriedRevision: loads[1], offer: offers[1] }], session)
}
