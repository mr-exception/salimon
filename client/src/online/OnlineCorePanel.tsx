import { useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { addCountItem } from '../../../core/src/crafting/resourceInventory.ts'
import type { ShipView } from '../../../core/src/gameplay-network/protocol.ts'
import { SCOUT_FUEL_CATALOG_VERSION, scoutFuelCatalog } from '../../../core/src/power/scoutFuelCatalog.ts'
import { formatEnergy } from '../metricFormat.ts'
import { EquipmentTransferDialog } from '../ui/EquipmentTransferDialog.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, Progress } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
import { denialOf, inventoryOf, itemName } from './cargo.ts'
import { ModuleCondition, ModuleService } from './ModuleService.tsx'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../energyCorePanel.css'
import '../resourceContainer.css'

const title = 'Energy Core', eyebrow = 'Scout / Power conversion'
const fuels = scoutFuelCatalog(SCOUT_FUEL_CATALOG_VERSION)
const fuelIds = (Object.keys(RESOURCE_CATALOG) as (keyof typeof RESOURCE_CATALOG)[])

function operating({ chargeJ, capacityJ, fuel, modules: { core } }: ShipView) {
  if (core.status === 'broken') return 'Worn out · fuel is not converted. Repair the Core.'
  if (chargeJ >= capacityJ) return 'Reserve full · conversion waits for energy use'
  return fuel.some(Boolean) ? 'Converting fuel' : 'No fuel loaded'
}

export function OnlineCorePanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [itemId, setItemId] = useState<string>(fuelIds[0]!)
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const seen = { carriedRevision: cargo.revision, shipRevision: ship.revision }
  const status = operating(ship)
  const module = <>
    <section className="core-telemetry" aria-label="Core telemetry">
      <StatusMessage label="Core operating status" priority={ship.modules.core.status === 'broken' ? 'error' : 'status'}>{status}</StatusMessage>
      <div className="ui-meter"><span>Energy reserve: {formatEnergy(ship.chargeJ)} / {formatEnergy(ship.capacityJ)}</span>
        <progress aria-label="Energy reserve" value={ship.chargeJ} max={ship.capacityJ} aria-valuetext={`${formatEnergy(ship.chargeJ)} / ${formatEnergy(ship.capacityJ)}`} /></div>
      <ModuleCondition view={ship.modules.core} />
    </section>
    <section className="core-fuel" aria-label="Core fuel positions">
      <h3>Fuel · {ship.fuel.filter(Boolean).length} / {ship.fuel.length} positions</h3>
      <label>Fuel item<select value={itemId} onChange={event => setItemId(event.target.value)}>
        {fuelIds.map(id => <option key={id} value={id}>{itemName(id)} · {formatEnergy(fuels.get(id).yieldJoules)} each · {cargo.items[id] ?? 0} carried</option>)}
      </select></label>
      <ol className="core-materials">{ship.fuel.map((fuel, slot) => {
        if (!fuel) return <li key={slot}><span>Empty</span><Button unavailable={!!blocked} disabledReason={cargo.items[itemId] ? undefined : `You carry no ${itemName(itemId)}.`}
          onClick={() => requests.send({ kind: 'load-fuel', slot, itemId, ...seen }, `${itemName(itemId)} loaded.`)}>Load position {slot + 1}</Button></li>
        const waiting = fuel.remaining === 1
        return <li key={slot}><span>{itemName(fuel.itemId)} · {waiting ? 'Waiting' : 'In use'}</span>{waiting
          ? <Button unavailable={!!blocked} disabledReason={denialOf(() => addCountItem(inventoryOf(cargo), fuel.itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))}
              onClick={() => requests.send({ kind: 'take-fuel', slot, ...seen }, `${itemName(fuel.itemId)} moved to your inventory.`)}>Withdraw position {slot + 1}</Button>
          : <Progress label={`Position ${slot + 1} left`} value={Math.ceil(fuel.remaining * 100)} max={100} unit="%" />}</li>
      })}</ol>
    </section>
    <ModuleService module="core" view={ship.modules.core} requests={requests} state={state} />
  </>
  return <div className="expedition-ui online-panel resource-container energy-core">
    <EquipmentTransferDialog open title={title} eyebrow={eyebrow} onDismiss={onClose} moduleContent={module} inventoryContent={<CarriedCargo cargo={cargo} />}
      feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>{null}</EquipmentTransferDialog>
  </div>
}
