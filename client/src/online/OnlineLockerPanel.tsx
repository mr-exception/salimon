import { lockerBuilt, lockerFunded, lockerStoreId, requestLocker, UTILITY_LOCKER, type LockerRequest, type UtilityLocker } from '../../../core/src/ship/utility-locker.ts'
import { EquipmentTransferDialog } from '../ui/EquipmentTransferDialog.tsx'
import { BoxIcon, WrenchIcon } from '../ui/icons.tsx'
import { itemIcon } from '../ui/itemIcons.tsx'
import { PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, Progress } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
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
  const module = <PanelSection title={funded ? 'Assembly' : plan ? 'Materials' : 'Plan'} icon={plan && !funded ? <BoxIcon /> : <WrenchIcon />}
    status={funded ? undefined : plan ? 'Not built yet' : 'Nothing stands here'}>
    <p>{funded ? 'All materials are in. The locker assembles by itself and needs no power.'
      : `A locker for whole items and loose gear: ${capacityGrams / 1000} kg in ${capacitySlots} slots. It takes ${materials.map(([id, count]) => `${count} ${itemName(id)}`).join(' and ')}, and ${ticks / 60} seconds of assembly.`}</p>
    {!plan && <Button variant="mechanical" unavailable={!!blocked} onClick={() => send({ kind: 'plan-locker' }, 'The mount is marked. Put the materials in.')}>Plan the locker</Button>}
    {plan && !funded && <>
      <PanelRows label="Materials">{materials.map(([id, needed]) => {
        const held = plan.items[id] ?? 0, carried = cargo.items[id] ?? 0, count = Math.min(needed - held, carried)
        return <PanelRow key={id} icon={itemIcon(id)} name={itemName(id)} detail={`${held} of ${needed} in place · ${carried} carried`}>
          {held < needed && <Button unavailable={!!blocked} disabledReason={count ? undefined : `You carry no ${itemName(id)}.`}
            onClick={() => send({ kind: 'supply-locker', itemId: id, count }, `Put ${count} ${itemName(id)} into the locker.`)}>Put in {count || needed - held} {itemName(id)}</Button>}
        </PanelRow>
      })}</PanelRows>
      <p>After the last item it is built for good. Until then you can take everything back.</p>
      <Button variant="secondary" unavailable={!!blocked} onClick={() => send({ kind: 'cancel-locker' }, 'The plan is cancelled. You have everything back.')}>Cancel the plan</Button>
    </>}
    {funded && <>
      <Progress label="Assembly" value={Math.floor(plan.completedTicks / ticks * 100)} max={100} unit="%" />
      {plan.completedTicks === ticks - 1 && <p role="status">Someone stands at the mount. The locker is finished when the place is clear.</p>}
    </>}
  </PanelSection>
  return <div className="expedition-ui online-panel"><EquipmentTransferDialog wide open title={title} eyebrow={eyebrow} onDismiss={onClose}
    moduleContent={module} inventoryContent={<CarriedCargo cargo={cargo} />}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>{null}</EquipmentTransferDialog></div>
}
