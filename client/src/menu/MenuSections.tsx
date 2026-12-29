import { useId, useState, type ReactNode } from 'react'
import { Button } from '../ui/primitives.tsx'
import './menuSections.css'

export interface MenuSectionEntry { readonly id: string; readonly title: string; readonly content: ReactNode }

/** Named parts of one page, of which one is open. Leaving a part drops what was typed in it. */
export function MenuSections({ label, sections }: { label: string; sections: readonly [MenuSectionEntry, ...MenuSectionEntry[]] }) {
  const [chosen, setChosen] = useState(sections[0].id)
  const heading = useId()
  const open = sections.find(({ id }) => id === chosen) ?? sections[0]
  return <div className="menu-sections">
    <nav aria-label={label}>{sections.map(({ id, title }) =>
      <Button key={id} variant="secondary" aria-current={id === open.id || undefined} onClick={() => setChosen(id)}>{title}</Button>)}</nav>
    <section key={open.id} className="ui-panel" aria-labelledby={heading}>
      <h3 id={heading}>{open.title}</h3>
      {open.content}
    </section>
  </div>
}
