import type { CargoView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { Progress } from '../ui/primitives.tsx'
import { gearName, itemName, looseGear } from './cargo.ts'

/** The inventory side of a machine panel. */
export function CarriedCargo({ cargo, summary }: { cargo: CargoView; /** Without the list of what it holds. */ summary?: boolean }) {
  const items = Object.entries(cargo.items), gear = looseGear(cargo)
  return <>
    <Progress label="Carried weight" value={cargo.grams / 1000} max={cargo.capacityGrams / 1000} unit="kg" />
    <small>{cargo.slots} / {cargo.capacitySlots} slots · {formatCargoKilograms(cargo.capacityGrams - cargo.grams)} kg free</small>
    {summary ? null : items.length + gear.length ? <ul className="online-stock" aria-label="Carried items">
      {items.map(([id, count]) => <li key={id}><span>{itemName(id)}</span><span>×{count}</span></li>)}
      {gear.map(({ id, definitionId }) => <li key={id}><span>{gearName(definitionId)}</span><span>Carried gear</span></li>)}
    </ul> : <p>Inventory is empty.</p>}
  </>
}
