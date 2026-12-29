import type { CargoView, GearView, TradeSideView, TradeView } from '../../../core/src/gameplay-network/protocol.ts'
import { useEffect, type ReactNode } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { PanelRows } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { itemName, looseGear } from './cargo.ts'
import { CarriedCargo } from './CarriedCargo.tsx'
import { ItemQuantity } from './ItemQuantity.tsx'
import { LooseGear } from './LooseGear.tsx'
import { onScreen } from './notebook.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../equipmentUi.css'

const title = 'Trade', eyebrow = 'With someone next to you'
const ends = { completed: 'Your last trade is complete. What you got is in your inventory.', ended: 'Your last trade ended without an exchange. You keep what you offered.' } as const
const empty = ({ items, gear = [] }: TradeSideView) => !gear.length && !Object.keys(items).length

export function OnlineTradePanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, partners, blocked, answer } = state, { cargo, trade, tradeEnd } = self ?? {}
  // The answer to the player's own request may say how the trade ended. What it said about an open one is out of date by then.
  const own = answer?.tradeId === tradeEnd?.tradeId ? answer?.kind : undefined, told = own === 'traded' || own === 'trade-ended', outdated = !trade && !!own && !told
  useEffect(() => { if (outdated) requests.clear() }, [outdated])
  if (!cargo) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const last = !trade && tradeEnd && !told ? ends[tradeEnd.outcome] : ''
  const cancel = (label: string, done: string) => trade && <Button variant="secondary" unavailable={!!state.closed}
    onClick={() => requests.send({ kind: 'cancel-trade', tradeId: trade.tradeId }, done)}>{label}</Button>
  const other = partners.find(({ id }) => id === trade?.characterId), where = other ? ` (${onScreen(other.direction)})` : ''
  return <div className="expedition-ui online-panel equipment-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <StatusMessage>{last}</StatusMessage>
    {!trade && <section aria-label="Travelers in reach">
      <p>Both of you have to stay next to each other. Nothing changes hands before both confirm the same terms.</p>
      {partners.length ? <ul className="online-stock">{partners.map(({ id, direction }) => <li key={id}>
        <span>Traveler {onScreen(direction)}</span>
        <Button unavailable={!!blocked} onClick={() => requests.send({ kind: 'invite-trade', characterId: id }, 'You asked for a trade.')}>Ask for a trade</Button>
      </li>)}</ul> : <p>Nobody is close enough to trade with.</p>}
    </section>}
    {trade?.state === 'inviting' && <section aria-label="Trade request">
      <p>You asked the other traveler{where}. The trade starts when they accept.</p>
      <div className="gear-actions">{cancel('Take the request back', 'You took your request back.')}</div>
    </section>}
    {trade?.state === 'invited' && <section aria-label="Trade request">
      <p>The other traveler{where} wants to trade with you. They see only what you offer, not what else you carry.</p>
      <div className="gear-actions"><Button unavailable={!!blocked}
        onClick={() => requests.send({ kind: 'accept-trade', tradeId: trade.tradeId }, 'You accepted. Now both of you can offer something.')}>Accept</Button>{cancel('Reject', 'You rejected the trade.')}</div>
    </section>}
    {trade?.state === 'open' && <Terms key={trade.tradeId} trade={trade} cargo={cargo} state={state} requests={requests}>{cancel('Stop trading', 'You stopped the trade. Nothing changed hands.')}</Terms>}
  </EquipmentDialog></div>
}

function Terms({ trade: { tradeId, revision, own, other }, cargo, state: { blocked }, requests, children }: {
  trade: TradeView; cargo: CargoView; state: PanelState; requests: ShipRequests; children: ReactNode
}) {
  const seen = { tradeId, tradeRevision: revision }, pieces = (own.gear ?? []).filter(({ location }) => location.kind === 'inventory').map(({ id }) => id)
  const offer = (items: TradeSideView['items'], gear: readonly string[], done: string) => requests.send({ kind: 'offer-trade', ...seen, items, gear }, done)
  const withoutItem = (itemId: string) => Object.fromEntries(Object.entries(own.items).filter(([id]) => id !== itemId))
  const left = Object.entries(cargo.items).map(([id, count]) => [id, count - (own.items[id] ?? 0)] as const).filter(([, count]) => count > 0)
  const spare = looseGear(cargo).filter(({ id }) => !pieces.includes(id)), modules = (cargo.gear ?? []).filter(({ location }) => location.kind === 'installed')
  const refusal = empty(own) && empty(other) ? 'Nobody offers anything yet.' : own.overfull ? 'You could not carry all of it.' : other.overfull ? 'The other traveler could not carry all of it.' : undefined
  return <>
    <Side name="You give" side={own} action={(kind, id, label) => <Button variant="secondary" unavailable={!!blocked}
      onClick={() => kind === 'item' ? offer(withoutItem(id), pieces, `You no longer offer ${label}.`) : offer(own.items, pieces.filter(piece => piece !== id), `You no longer offer the ${label}.`)}>Keep {label}</Button>} />
    <Side name="You get" side={other} />
    <section className="module-service" aria-label="Agreement">
      <p>{own.confirmed ? 'You confirmed these terms. The exchange happens when the other traveler confirms them too.' : other.confirmed ? 'The other traveler confirmed these terms. Your confirmation completes the exchange.' : 'Nobody confirmed these terms yet. Any change to an offer needs both confirmations again.'}</p>
      <StatusMessage priority="critical">{own.overfull ? 'You could not carry everything after this trade. Offer more, or make room first.'
        : other.overfull ? 'The other traveler could not carry everything after this trade.' : empty(other) && !empty(own) ? 'This is a gift. You get nothing in return.' : ''}</StatusMessage>
      <div className="gear-actions"><Button unavailable={!!blocked || own.confirmed} disabledReason={refusal}
        onClick={() => requests.send({ kind: 'confirm-trade', ...seen }, 'You confirmed. The other traveler has to confirm too.')}>Confirm these terms</Button>{children}</div>
    </section>
    <section aria-label="Your inventory"><h3>What you could offer</h3>
      <CarriedCargo cargo={cargo} summary />
      {!left.length && !spare.length && <p>You carry nothing else that you could offer. Take off worn gear first.</p>}
      <PanelRows label="Items to offer">{left.map(([itemId, count]) => <ItemQuantity key={itemId} itemId={itemId} count={count} most={count} verb="Offer" blocked={blocked}
        onChoose={more => offer({ ...own.items, [itemId]: (own.items[itemId] ?? 0) + more }, pieces, `You offer ${more} more ${itemName(itemId)}.`)} />)}</PanelRows>
      <LooseGear gear={[...spare, ...modules]}>{({ id }, _, label) => <Button unavailable={!!blocked}
        onClick={() => offer(own.items, [...pieces, id], `You offer the ${label}.`)}>Offer {label}</Button>}</LooseGear>
    </section>
  </>
}

function Side({ name, side, action }: { name: string; side: TradeSideView; action?: (kind: 'item' | 'gear', id: string, label: string) => ReactNode }) {
  const gear: readonly GearView[] = side.gear ?? []
  return <section aria-label={name}>
    <h3>{name}{side.confirmed && ' · confirmed'}</h3>
    {empty(side) && <p>Nothing.</p>}
    <ul className="online-stock">{Object.entries(side.items).map(([id, count]) => <li key={id}><span>{itemName(id)} × {count}</span>{action?.('item', id, itemName(id))}</li>)}</ul>
    <LooseGear gear={gear}>{({ id }, _, label) => action?.('gear', id, label)}</LooseGear>
  </section>
}
