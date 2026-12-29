import type { CargoView } from '../../../core/src/gameplay-network/protocol.ts'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Capacity, PanelRow, PanelRows } from '../ui/panels.tsx'
import { gearName, itemName, looseGear } from './cargo.ts'

/** The inventory side of a machine panel. */
export function CarriedCargo({ cargo, summary, takes = {} }: { cargo: CargoView; /** Without the list of what it holds. */ summary?: boolean
  /** How many of each the chosen recipe would take from here. */ takes?: Readonly<Record<string, number>> }) {
  const items = Object.entries(cargo.items), gear = looseGear(cargo)
  return <>
    <Capacity label="Carried weight" {...cargo} />
    {summary ? null : items.length + gear.length ? <PanelRows label="Carried items">
      {items.map(([id, count]) => <PanelRow key={id} icon={itemIcon(id)} name={itemName(id)} detail={takes[id] ? `${takes[id]} for the chosen recipe` : undefined} value={`×${count}`} />)}
      {gear.map(({ id, definitionId }) => <PanelRow key={id} icon={itemIcon(definitionId)} name={gearName(definitionId)} value="Carried gear" />)}
    </PanelRows> : <p>Inventory is empty.</p>}
  </>
}
