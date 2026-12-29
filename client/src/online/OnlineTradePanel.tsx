import type { CargoView, TradeSideView, TradeView } from '../../../core/src/gameplay-network/protocol.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { formatCargoKilograms } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { EnterIcon, LeaveIcon, PersonIcon, StatusIcon, TransferIcon } from '../ui/icons.tsx'
import { PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { itemName, loadAfterTrade, looseGear } from './cargo.ts'
import { CarriedCargo } from './CarriedCargo.tsx'
import { ItemQuantity, ItemRow } from './ItemQuantity.tsx'
import { LooseGear } from './LooseGear.tsx'
import { onScreen } from './notebook.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Trade', eyebrow = 'With someone next to you'
const ends = { completed: 'Your last trade is complete. What you got is in your inventory.', ended: 'Your last trade ended without an exchange. You keep what you offered.' } as const
const empty = ({ items, gear = [] }: TradeSideView) => !gear.length && !Object.keys(items).length

/** Both offers stand side by side, above what the character carries. The state of the terms and the confirmation stay in view. */
export function OnlineTradePanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue }), root = useRef<HTMLDivElement>(null)
  const { self, partners, blocked, answer } = state, { cargo, trade, tradeEnd } = self ?? {}
  const open = trade?.state === 'open' ? trade : undefined, lapsed = useLapsed(open, state, requests)
  // The answer to the player's own request may say how the trade ended. What it said about an open one is out of date by then.
  const own = answer?.tradeId === tradeEnd?.tradeId ? answer?.kind : undefined, told = own === 'traded' || own === 'trade-ended', outdated = !trade && !!own && !told
  useEffect(() => { if (outdated) requests.clear() }, [outdated])
  // A player who agreed must not miss what is different now, further up than the inventory.
  useEffect(() => { if (lapsed) root.current?.querySelector('.ui-columns')?.scrollIntoView({ block: 'start' }) }, [lapsed])
  // A button goes with what it offered or answered. The focus returns to the dialog.
  useEffect(() => { if (document.activeElement === document.body) root.current?.querySelector('dialog')?.focus({ preventScroll: true }) }, [trade, partners])
  if (!cargo) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const last = !trade && tradeEnd && !told ? ends[tradeEnd.outcome] : ''
  const cancel = (label: string, done: string) => trade && <Button variant="secondary" unavailable={!!state.closed}
    onClick={() => requests.send({ kind: 'cancel-trade', tradeId: trade.tradeId }, done)}>{label}</Button>
  const other = partners.find(({ id }) => id === trade?.characterId), where = other ? ` (${onScreen(other.direction)})` : ''
  return <div ref={root} className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<TransferIcon />} onDismiss={onClose}
    feedback={<>{open && <Agreement trade={open} lapsed={lapsed} />}<PanelFeedback state={state} /></>}
    actions={<><RetryAction requests={requests} state={state} />{open && <>
      <Button variant="mechanical" unavailable={!!blocked || open.own.confirmed || open.own.overfull || open.other.overfull}
        disabledReason={empty(open.own) && empty(open.other) ? 'Nobody offers anything yet.' : undefined}
        onClick={() => requests.send({ kind: 'confirm-trade', tradeId: open.tradeId, tradeRevision: open.revision }, 'You confirmed. The other traveler has to confirm too.')}>Confirm these terms</Button>
      {cancel('Stop trading', 'You stopped the trade. Nothing changed hands.')}</>}</>}>
    {open ? <Terms key={open.tradeId} trade={open} where={where} cargo={cargo} state={state} requests={requests} /> : <PanelColumns>
      <PanelColumn>
        {!trade && <PanelSection title="Travelers in reach" icon={<PersonIcon />}>
          <StatusMessage>{last}</StatusMessage>
          {partners.length ? <PanelRows label="Travelers">{partners.map(({ id, direction }) => <PanelRow key={id} icon={<PersonIcon />} name={`Traveler ${onScreen(direction)}`}>
            <Button unavailable={!!blocked} onClick={() => requests.send({ kind: 'invite-trade', characterId: id }, 'You asked for a trade.')}>Ask for a trade</Button>
          </PanelRow>)}</PanelRows> : <p>Nobody is close enough to trade with.</p>}
          <p>Both of you have to stay next to each other. Nothing changes hands before both confirm the same terms.</p>
        </PanelSection>}
        {trade?.state === 'inviting' && <PanelSection title="Trade request" icon={<TransferIcon />} status="Waiting for an answer">
          <p>You asked the other traveler{where}. The trade starts when they accept.</p>
          <div className="ui-row-actions">{cancel('Take the request back', 'You took your request back.')}</div>
        </PanelSection>}
        {trade?.state === 'invited' && <PanelSection title="Trade request" icon={<TransferIcon />} status="Waiting for your answer">
          <p>The other traveler{where} wants to trade with you. They see only what you offer, not what else you carry.</p>
          <div className="ui-row-actions"><Button unavailable={!!blocked}
            onClick={() => requests.send({ kind: 'accept-trade', tradeId: trade.tradeId }, 'You accepted. Now both of you can offer something.')}>Accept</Button>{cancel('Reject', 'You rejected the trade.')}</div>
        </PanelSection>}
      </PanelColumn>
      <PanelColumn><PanelSection title="Your inventory" icon={<PersonIcon />}><CarriedCargo cargo={cargo} /></PanelSection></PanelColumn>
    </PanelColumns>}
  </EquipmentDialog></div>
}

/** Whether the terms changed after this player confirmed them. The answer that said so is out of date then. */
function useLapsed(trade: TradeView | undefined, { phase, intent }: PanelState, requests: ShipRequests) {
  const [seen, setSeen] = useState<{ readonly tradeId: string; readonly revision: string }>()
  const asked = phase === 'done' && intent?.kind === 'confirm-trade' ? intent : undefined
  // The answer can arrive without a snapshot that ever shows the confirmation, because the other one changed something at once.
  const revision = trade?.own.confirmed ? trade.revision : asked?.tradeId === trade?.tradeId ? asked?.tradeRevision : undefined
  if (trade && revision !== undefined && (seen?.tradeId !== trade.tradeId || seen.revision !== revision)) setSeen({ tradeId: trade.tradeId, revision })
  const lapsed = !!trade && !trade.own.confirmed && seen?.tradeId === trade.tradeId && seen.revision !== trade.revision
  useEffect(() => { if (lapsed && asked) requests.clear() }, [lapsed, asked])
  return lapsed
}

/** Who agreed to what both see now, and what is wrong with it. */
function Agreement({ trade: { own, other }, lapsed }: { trade: TradeView; lapsed: boolean }) {
  return <>
    <StatusMessage label="Agreement">{own.confirmed ? 'The exchange happens when the other traveler confirms these terms too.'
      : `${lapsed ? 'Something changed after you confirmed. Check both offers and confirm again. ' : ''}${other.confirmed ? 'The other traveler confirmed these terms. Your confirmation completes the exchange.'
        : lapsed || own.overfull || other.overfull ? '' : 'Nobody confirmed these terms yet. Any change needs both confirmations again.'}`.trim()}</StatusMessage>
    <StatusMessage priority="critical">{own.overfull ? 'You could not carry everything after this trade. Offer more, or make room first.'
      : other.overfull ? 'The other traveler could not carry everything after this trade.' : empty(other) && !empty(own) ? 'This is a gift. You get nothing in return.' : ''}</StatusMessage>
  </>
}

function Terms({ trade: { tradeId, revision, own, other }, where, cargo, state: { blocked }, requests }: {
  trade: TradeView; where: string; cargo: CargoView; state: PanelState; requests: ShipRequests
}) {
  const pieces = looseGear(own).map(({ id }) => id)
  const offer = (items: TradeSideView['items'], gear: readonly string[], done: string) => requests.send({ kind: 'offer-trade', tradeId, tradeRevision: revision, items, gear }, done)
  const withoutItem = (itemId: string) => Object.fromEntries(Object.entries(own.items).filter(([id]) => id !== itemId))
  const left = Object.entries(cargo.items).map(([id, count]) => [id, count - (own.items[id] ?? 0)] as const).filter(([, count]) => count > 0)
  const spare = looseGear(cargo).filter(({ id }) => !pieces.includes(id)), modules = (cargo.gear ?? []).filter(({ location }) => location.kind === 'installed')
  const after = loadAfterTrade(cargo, own, other)
  return <>
    <PanelColumns>
      <PanelColumn><Side name="You give" icon={<LeaveIcon />} side={own} action={(kind, id, label) => <Button variant="secondary" unavailable={!!blocked}
        onClick={() => kind === 'item' ? offer(withoutItem(id), pieces, `You no longer offer ${label}.`) : offer(own.items, pieces.filter(piece => piece !== id), `You no longer offer the ${label}.`)}>Keep {label}</Button>} /></PanelColumn>
      <PanelColumn><Side name="You get" icon={<EnterIcon />} side={other} /></PanelColumn>
    </PanelColumns>
    <PanelColumns>
      <PanelColumn><PanelSection title="Your inventory" icon={<PersonIcon />}>
        <CarriedCargo cargo={cargo} summary />
        {left.length > 0 && <PanelRows label="Items to offer">{left.map(([itemId, count]) => <ItemQuantity key={itemId} itemId={itemId} count={count} most={count} verb="Offer" blocked={blocked}
          onChoose={more => offer({ ...own.items, [itemId]: (own.items[itemId] ?? 0) + more }, pieces, `You offer ${more} more ${itemName(itemId)}.`)} />)}</PanelRows>}
        <LooseGear label="Gear to offer" gear={[...spare, ...modules]}>{({ id }, _, label) => <Button unavailable={!!blocked}
          onClick={() => offer(own.items, [...pieces, id], `You offer the ${label}.`)}>Offer {label}</Button>}</LooseGear>
        {!left.length && !spare.length && <p>You carry nothing else that you could offer. Take off worn gear first.</p>}
      </PanelSection></PanelColumn>
      <PanelColumn><PanelSection title="After the trade" icon={<StatusIcon />}>
        <PanelRows label="Loads after the trade">
          <PanelRow name="Your load" detail={`${after.slots} / ${cargo.capacitySlots} slots · ${formatCargoKilograms(after.grams)} / ${formatCargoKilograms(cargo.capacityGrams)} kg`} value={own.overfull ? 'Too full' : 'Fits'} />
          <PanelRow name={`The other traveler${where}`} detail="You do not see what else they carry." value={other.overfull ? 'Too full' : 'Fits'} />
        </PanelRows>
        <p>What you offer stays with you until both of you confirm. Closing this window does not end the trade.</p>
      </PanelSection></PanelColumn>
    </PanelColumns>
  </>
}

function Side({ name, icon, side, action }: { name: string; icon: ReactNode; side: TradeSideView; action?: (kind: 'item' | 'gear', id: string, label: string) => ReactNode }) {
  const items = Object.entries(side.items)
  return <PanelSection title={name} icon={icon} status={side.confirmed ? '✓ Confirmed' : 'Not confirmed'}>
    {empty(side) && <p>Nothing.</p>}
    {items.length > 0 && <PanelRows label={`${name}: items`}>{items.map(([id, count]) => <ItemRow key={id} itemId={id} count={count}>{action?.('item', id, itemName(id))}</ItemRow>)}</PanelRows>}
    <LooseGear label={`${name}: gear`} gear={side.gear ?? []}>{action && (({ id }, _, label) => action('gear', id, label))}</LooseGear>
  </PanelSection>
}
