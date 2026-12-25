import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { lockerBuilt, lockerFunded, lockerStoreId, requestLocker, UTILITY_LOCKER, type LockerRequest, type UtilityLocker } from '../../../core/src/ship/utility-locker.ts'
import { Button, EquipmentDialog, Progress } from '../ui/primitives.tsx'
import { denialOf, inventoryOf, itemName } from './cargo.ts'
import { StorageTransfer } from './OnlineStoragePanel.tsx'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Utility locker', eyebrow = 'Scout / Cabin'
const materials = Object.entries(UTILITY_LOCKER.ingredients)
const { ticks, capacityGrams, capacitySlots } = UTILITY_LOCKER

/** Build the locker at its mount. Once it stands, the same panel opens it. */
export function OnlineLockerPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  const store = ship && self.storage?.find(({ id }) => id === lockerStoreId(ship.id))
  if (cargo && store) return <StorageTransfer title={title} eyebrow={eyebrow} cargo={cargo} store={store} blocked={blocked}
    requests={requests} state={state} onClose={onClose} />
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const plan: UtilityLocker | undefined = ship.locker && { items: ship.locker.items, completedTicks: Math.round(ship.locker.progress * ticks) }
  if (lockerBuilt(plan)) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const funded = plan && lockerFunded(plan)
  const send = (request: LockerRequest, done: string) => requests.send({ ...request, carriedRevision: cargo.revision, shipRevision: ship.revision }, done,
    denialOf(() => requestLocker(plan, inventoryOf(cargo), request)))
  return <div className="expedition-ui resource-container online-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <p>{funded ? 'All materials are in. The locker assembles by itself and needs no power.'
      : `A locker for whole items and loose gear: ${capacityGrams / 1000} kg in ${capacitySlots} slots. It takes ${materials.map(([id, count]) => `${count} ${itemName(id)}`).join(' and ')}, and ${ticks / 60} seconds of assembly.`}</p>
    {!plan && <Button unavailable={!!blocked} onClick={() => send({ kind: 'plan-locker' }, 'The mount is marked. Put the materials in.')}>Plan the locker</Button>}
    {plan && !funded && <>
      <ul className="online-stock" aria-label="Materials">{materials.map(([id, needed]) => {
        const held = plan.items[id] ?? 0, carried = cargo.items[id] ?? 0, count = Math.min(needed - held, carried)
        return <li key={id}><span>{itemName(id)}</span><span>{held} of {needed} in place · {carried} carried</span>
          {held < needed && <Button unavailable={!!blocked} disabledReason={count ? undefined : `You carry no ${WHOLE_ITEM_CATALOG[id]?.name ?? id}.`}
            onClick={() => send({ kind: 'supply-locker', itemId: id, count }, `Put ${count} ${itemName(id)} into the locker.`)}>Put in {count || needed - held} {itemName(id)}</Button>}
        </li>
      })}</ul>
      <p>After the last item it is built for good. Until then you can take everything back.</p>
      <Button variant="secondary" unavailable={!!blocked} onClick={() => send({ kind: 'cancel-locker' }, 'The plan is cancelled. You have everything back.')}>Cancel the plan</Button>
    </>}
    {funded && <>
      <Progress label="Assembly" value={Math.floor(plan.completedTicks / ticks * 100)} max={100} unit="%" />
      {plan.completedTicks === ticks - 1 && <p role="status">Someone stands at the mount. The locker is finished when the place is clear.</p>}
    </>}
  </EquipmentDialog></div>
}
