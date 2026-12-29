import type { CargoView } from '../../../core/src/gameplay-network/protocol.ts'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Capacity, PanelRow, PanelRows } from '../ui/panels.tsx'
import { durabilityText, gearName, itemName, looseGear } from './cargo.ts'

/** The inventory side of a machine panel. */
export function CarriedCargo({ cargo, summary, takes = {}, purpose = 'the chosen recipe' }: { cargo: CargoView; /** Without the list of what it holds. */ summary?: boolean
  /** How many of each a start would take from here, and what for. */ takes?: Readonly<Record<string, number>>; purpose?: string }) {
  const items = Object.entries(cargo.items), gear = looseGear(cargo)
  return <>
    <Capacity label="Carried weight" {...cargo} />
    {summary ? null : items.length + gear.length ? <PanelRows label="Carried items">
      {items.map(([id, count]) => <PanelRow key={id} icon={itemIcon(id)} name={itemName(id)} detail={takes[id] ? `${takes[id]} for ${purpose}` : undefined} value={`×${count}`} />)}
      {gear.map(({ id, definitionId, remaining }) => <PanelRow key={id} data-gear-id={id} icon={itemIcon(definitionId)} name={gearName(definitionId)} value={durabilityText(remaining)} />)}
    </PanelRows> : <p>Inventory is empty.</p>}
  </>
}
