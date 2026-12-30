import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface Tile {
  /** Stays the same while the count or the condition changes. */
  readonly id: string
  /** What tells it apart in full. */
  readonly label: string
  /** The same in the little room of a tile. */
  readonly name: string
  readonly icon: ReactNode
  readonly count: number
  readonly condition?: string
}

/** Compact tiles, one of which can be chosen to see more of it. The arrow keys move between them, and choosing does nothing else. */
export function ItemGrid({ label, tiles, selected, onSelect }: { label: string; tiles: readonly Tile[]; selected: string | undefined; onSelect: (id: string) => void }) {
  const grid = useRef<HTMLUListElement>(null)
  const [visited, setVisited] = useState<string>()
  // One tile is the tab stop, so that a full inventory is a single step on the way through the dialog.
  const stop = [visited, selected].find(id => tiles.some(tile => tile.id === id)) ?? tiles[0]?.id
  function move(event: KeyboardEvent) {
    const buttons = [...grid.current!.querySelectorAll('button')], at = buttons.indexOf(event.target as HTMLButtonElement)
    const across = buttons.filter(({ offsetTop }) => offsetTop === buttons[0]!.offsetTop).length
    const next = buttons[{ ArrowLeft: at - 1, ArrowRight: at + 1, ArrowUp: at - across, ArrowDown: at + across, Home: 0, End: buttons.length - 1 }[event.key] ?? -1]
    if (!next) return
    event.preventDefault()
    next.focus()
  }
  return <ul ref={grid} className="item-grid" aria-label={label} onKeyDown={move}>{tiles.map(({ id, label, name, icon, count, condition }) =>
    <li key={id}><button type="button" className="item-tile" data-tile={id} title={label} aria-label={[`${label} × ${count}`, condition].filter(Boolean).join(', ')}
      aria-pressed={id === selected} tabIndex={id === stop ? 0 : -1} onFocus={() => setVisited(id)} onClick={() => onSelect(id)}>
      <span className="item-tile__icon">{icon}</span>
      <span className="item-tile__name">{name}</span>
      <span className="item-tile__count"><strong>×{count}</strong>{condition && <small>{condition}</small>}</span>
    </button></li>)}</ul>
}
