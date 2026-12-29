import { useId, useRef, type ReactNode } from 'react'
import { formatCargoKilograms } from '../metricFormat.ts'
import { Progress } from './primitives.tsx'

// Presentation only: these frames hold no game state, and every value in them comes from its owner.

/** Two independent stacks side by side. They become one where the dialog is too narrow for both. */
export const PanelColumns = ({ children }: { children: ReactNode }) => <div className="ui-columns">{children}</div>
export const PanelColumn = ({ children }: { children: ReactNode }) => <div className="ui-column">{children}</div>

/** A titled frame in an equipment dialog, or the header of one of its panes. */
export function PanelSection({ title, icon, status, children }: { title: string; icon?: ReactNode; status?: ReactNode; children: ReactNode }) {
  const titleId = useId()
  return <section className="ui-section" aria-labelledby={titleId}>
    <header className="ui-section-header">
      {icon && <span className="ui-section-icon" aria-hidden="true">{icon}</span>}
      <h3 id={titleId}>{title}</h3>
      {status && <span className="ui-section-status">{status}</span>}
    </header>
    <div className="ui-section-body">{children}</div>
  </section>
}

export const PanelRows = ({ label, children }: { label: string; children: ReactNode }) => <ul className="ui-rows" aria-label={label}>{children}</ul>

/** One item, reading or service. `children` are its controls. */
export function PanelRow({ icon, name, detail, value, children }: { icon?: ReactNode; name: ReactNode; detail?: ReactNode; value?: ReactNode; children?: ReactNode }) {
  return <li className="ui-row">
    {icon && <span className="ui-row-icon" aria-hidden="true">{icon}</span>}
    <span className="ui-row-name">{name}{detail && <small>{detail}</small>}</span>
    {value !== undefined && <span className="ui-row-value">{value}</span>}
    {children && <div className="ui-row-actions">{children}</div>}
  </li>
}

/** Weight and slots of one inventory or container. */
export function Capacity({ label, grams, capacityGrams, slots, capacitySlots }: {
  label: string; grams: number; capacityGrams: number; slots: number; capacitySlots: number
}) {
  return <div className="ui-capacity">
    <Progress label={label} value={grams / 1000} max={capacityGrams / 1000} unit="kg" />
    <small>{slots} / {capacitySlots} slots · {formatCargoKilograms(capacityGrams - grams)} kg free</small>
  </div>
}

export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="ui-field">{label}{children}</label>

/** Ids that connect each tab with the element that it shows. */
export const tabIds = (id: string, index: number) => ({ tab: `${id}-tab-${index}`, panel: `${id}-side-${index}` })

/** Shows one part at a time where there is no room for all. The owner renders a `tabpanel` with the matching ids. */
export function Tabs({ id, label, names, selected, onSelect }: { id: string; label: string; names: readonly string[]; selected: number; onSelect: (index: number) => void }) {
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  return <div className="ui-tabs" role="tablist" aria-label={label}>
    {names.map((name, i) => <button key={name} type="button" role="tab" id={tabIds(id, i).tab}
      aria-controls={tabIds(id, i).panel} aria-selected={selected === i} tabIndex={selected === i ? 0 : -1}
      ref={node => { tabs.current[i] = node }} className="ui-button ui-button--secondary"
      onClick={() => onSelect(i)} onKeyDown={event => {
        const last = names.length - 1
        const next = { ArrowLeft: i ? i - 1 : last, ArrowRight: i === last ? 0 : i + 1, Home: 0, End: last }[event.key]
        if (next === undefined) return
        event.preventDefault()
        onSelect(next)
        tabs.current[next]?.focus()
      }}>{name}</button>)}
  </div>
}

/** A compact surface over the world or the cockpit. It never blocks input beside it. */
export function ContextSurface({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId()
  return <section className="ui-context" aria-labelledby={titleId}><h3 id={titleId}>{title}</h3>{children}</section>
}
