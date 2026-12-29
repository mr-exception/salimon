import { useState, type ReactNode } from 'react'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Field, PanelRow } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import type { PanelState } from './shipRequests.ts'

/** One kind of item in `PanelRows`, with its mass. `children` are its controls. */
export function ItemRow({ itemId, count, note, children }: { itemId: string; count: number; note?: string | undefined; children?: ReactNode }) {
  const { gramsPerItem } = WHOLE_ITEM_CATALOG[itemId] ?? {}
  return <PanelRow icon={itemIcon(itemId)} name={`${itemName(itemId)} × ${count}`} detail={[gramsPerItem && count > 1 && `${formatCargoKilograms(gramsPerItem)} kg each`,
    gramsPerItem && `${formatCargoKilograms(gramsPerItem * count)} kg`, note].filter(Boolean).join(' · ')}>{children}</PanelRow>
}

/** The same with a choice of how many of them to move. */
export function ItemQuantity({ itemId, count, most, verb, blocked, denial, onChoose }: {
  itemId: string; count: number
  /** How many can move at once. */
  most: number
  verb: 'Take' | 'Drop' | 'Offer'; blocked: PanelState['blocked']
  /** Why not even one can move. */
  denial?: string | undefined
  onChoose: (count: number) => void
}) {
  const [wanted, setWanted] = useState(verb === 'Take' ? Infinity : 1)
  const chosen = Math.min(wanted, most)
  return <ItemRow itemId={itemId} count={count} note={verb === 'Take' && most && most < count ? `room for ${most}` : undefined}>
    {most > 1 && <Field label="Quantity"><select value={chosen} aria-label={`${itemName(itemId)} quantity`} onChange={event => setWanted(Number(event.target.value))}>
      {Array.from({ length: most }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
    </select></Field>}
    <Button variant={verb === 'Drop' ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={denial}
      onClick={() => onChoose(chosen)}>{verb} {chosen || 1} {itemName(itemId)}</Button>
  </ItemRow>
}
