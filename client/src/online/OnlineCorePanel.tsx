import { useEffect, useId, useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { addCountItem } from '../../../core/src/crafting/resourceInventory.ts'
import type { ShipView } from '../../../core/src/gameplay-network/protocol.ts'
import { SCOUT_FUEL_CATALOG_VERSION, scoutFuelCatalog } from '../../../core/src/power/scoutFuelCatalog.ts'
import { formatCargoKilograms, formatEnergy } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { BoxIcon, EnergyIcon, FuelIcon, SlotIcon } from '../ui/icons.tsx'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Choices, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog, Progress } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
import { denialOf, inventoryOf, itemName } from './cargo.ts'
import { ModuleCondition, ModuleService } from './ModuleService.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Energy Core', eyebrow = 'Scout / Power conversion'
const catalog = scoutFuelCatalog(SCOUT_FUEL_CATALOG_VERSION)
const fuels = (Object.keys(RESOURCE_CATALOG) as (keyof typeof RESOURCE_CATALOG)[]).map(id => ({ id, name: itemName(id), icon: itemIcon(id), ...catalog.get(id) }))
type FuelId = typeof fuels[number]['id']
const kilograms = (grams: number) => `${formatCargoKilograms(grams)} kg`

/** What the Core does with its fuel. `active` describes the item that it has begun to convert. */
function operating({ chargeJ, capacityJ, fuel, modules: { core } }: ShipView) {
  if (core.status === 'broken') return { problem: true, text: 'Worn out · fuel is not converted. Repair the Core.', active: 'Stopped' }
  if (chargeJ >= capacityJ) return { problem: false, text: 'Reserve full · conversion waits for energy use', active: 'Waits for energy use' }
  if (fuel.some(Boolean)) return { problem: false, text: 'Converting fuel', active: 'In use' }
  return chargeJ ? { problem: false, text: 'No fuel loaded', active: '' } : { problem: true, text: 'Reserve empty · no fuel loaded', active: '' }
}

/** The reserve and the fuel positions are on the left. What the character carries, which pays for fuel and service, is on the right. */
export function OnlineCorePanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { chargeJ, capacityJ, modules: { core } } = ship, { problem, text } = operating(ship)
  const reserve = `${formatEnergy(chargeJ)} / ${formatEnergy(capacityJ)}`
  return <div className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<EnergyIcon />} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn>
        <PanelSection title="Reserve" icon={<EnergyIcon />}>
          <StatusMessage label="Core operating status" priority={problem ? 'error' : 'status'}>{text}</StatusMessage>
          <div className="ui-meter"><span>Energy reserve: {reserve}</span>
            <progress aria-label="Energy reserve" value={chargeJ} max={capacityJ} aria-valuetext={reserve} /></div>
          <ModuleCondition view={core} />
        </PanelSection>
        <Fuel requests={requests} state={state} />
      </PanelColumn>
      <PanelColumn>
        <PanelSection title="Your Inventory" icon={<BoxIcon />}><CarriedCargo cargo={cargo} /></PanelSection>
        <ModuleService module="core" view={core} requests={requests} state={state} />
      </PanelColumn>
    </PanelColumns>
  </EquipmentDialog></div>
}

function Fuel({ requests, state: { self, blocked } }: { requests: ShipRequests; state: PanelState }) {
  const cargo = self?.cargo, ship = self?.ship
  const [chosen, setChosen] = useState<FuelId>(() => (fuels.find(({ id }) => cargo?.items[id]) ?? fuels[0]!).id)
  const missingId = useId()
  // A button goes when its position changes. The focus returns to the dialog.
  const held = ship?.fuel.map(fuel => fuel ? fuel.remaining === 1 ? 'waiting' : 'active' : 'empty').join()
  useEffect(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>('dialog[open]')?.focus({ preventScroll: true }) }, [held])
  if (!cargo || !ship) return null
  const seen = { carriedRevision: cargo.revision, shipRevision: ship.revision }
  const loaded = ship.fuel.filter(fuel => fuel !== null), missing = !cargo.items[chosen]
  const grams = loaded.reduce((sum, { itemId }) => sum + catalog.get(itemId).unitGrams, 0)
  return <PanelSection title="Fuel" icon={<FuelIcon />} status={`${loaded.length} / ${ship.fuel.length} positions · ${kilograms(grams)}`}>
    <Choices label="Fuel to load" selected={chosen} onSelect={setChosen} options={fuels.map(({ id, name, icon, yieldJoules, unitGrams }) =>
      ({ id, name, icon, detail: `${formatEnergy(yieldJoules)} and ${kilograms(unitGrams)} each`, value: `${cargo.items[id] ?? 0} carried` }))} />
    {missing && <p id={missingId}>You carry no {itemName(chosen)}.</p>}
    <PanelRows label="Core fuel positions">{ship.fuel.map((fuel, slot) => {
      const position = `Position ${slot + 1}`
      if (!fuel) return <PanelRow key={slot} icon={<SlotIcon />} name={position} detail="Empty">
        <Button key="load" aria-label={`Load position ${slot + 1}`} aria-describedby={missing ? missingId : undefined} unavailable={!!blocked || missing}
          onClick={() => requests.send({ kind: 'load-fuel', slot, itemId: chosen, ...seen }, `${itemName(chosen)} loaded.`)}>Load</Button>
      </PanelRow>
      const { itemId, remaining } = fuel, { yieldJoules, unitGrams } = catalog.get(itemId), name = `${position} · ${itemName(itemId)}`
      if (remaining === 1) return <PanelRow key={slot} icon={itemIcon(itemId)} name={name} detail={`${formatEnergy(yieldJoules)} · ${kilograms(unitGrams)}`} value="Waiting">
        <Button key="take" variant="secondary" aria-label={`Withdraw position ${slot + 1}`} unavailable={!!blocked}
          disabledReason={denialOf(() => addCountItem(inventoryOf(cargo), itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))}
          onClick={() => requests.send({ kind: 'take-fuel', slot, ...seen }, `${itemName(itemId)} moved to your inventory.`)}>Withdraw</Button>
      </PanelRow>
      return <PanelRow key={slot} stacked icon={itemIcon(itemId)} name={name} value={operating(ship).active}
        detail={`${formatEnergy(remaining * yieldJoules)} of ${formatEnergy(yieldJoules)} left · ${kilograms(unitGrams)}`}>
        <Progress label={`${position} left`} value={Math.ceil(remaining * 100)} max={100} unit="%" />
      </PanelRow>
    })}</PanelRows>
    {loaded.some(({ remaining }) => remaining < 1) && <p>The item in use cannot be withdrawn, and keeps its whole mass until it is used up.
      {loaded.length > 1 && ' The waiting item with the most energy is next.'}</p>}
  </PanelSection>
}
