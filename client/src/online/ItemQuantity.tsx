import { useState } from 'react'
import { Button } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import type { PanelState } from './shipRequests.ts'

/** One kind of item, with a choice of how many of them to move. */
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
  return <li>
    <span>{itemName(itemId)} × {count}</span>
    {most > 1 && <label>Quantity <select value={chosen} aria-label={`${itemName(itemId)} quantity`} onChange={event => setWanted(Number(event.target.value))}>
      {Array.from({ length: most }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
    </select></label>}
    <Button variant={verb === 'Drop' ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={denial}
      onClick={() => onChoose(chosen)}>{verb} {chosen || 1} {itemName(itemId)}</Button>
  </li>
}
