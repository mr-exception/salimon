import { useId, useLayoutEffect, useRef, type LiHTMLAttributes, type ReactNode } from 'react'
import { formatCargoKilograms } from '../metricFormat.ts'
import type { FeedbackPriority } from './feedback.ts'
import { StatusMessage } from './Feedback.tsx'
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

/** One item, reading or service. `children` are its controls. `stacked` puts them below a longer text. */
export function PanelRow({ icon, name, detail, value, stacked = false, drag, children, 'data-gear-id': gearId }: {
  icon?: ReactNode; name: ReactNode; detail?: ReactNode; value?: ReactNode; stacked?: boolean; children?: ReactNode
  drag?: Pick<LiHTMLAttributes<HTMLLIElement>, 'draggable' | 'onDragStart' | 'onDragEnd'>
  /** The one piece of gear that the row stands for. */
  'data-gear-id'?: string
}) {
  return <li {...drag} data-gear-id={gearId} className={`ui-row${stacked ? ' ui-row--stacked' : ''}`}>
    {icon && <span className="ui-row-icon" aria-hidden="true">{icon}</span>}
    <span className="ui-row-name">{name}{detail && <small>{detail}</small>}</span>
    {value !== undefined && <span className="ui-row-value">{value}</span>}
    {children && <div className="ui-row-actions">{children}</div>}
  </li>
}

/** One choice out of a few that are all worth seeing, each with what sets it apart. The arrow keys move between them. */
export function Choices<Id extends string>({ label, options, selected, onSelect }: {
  label: string; selected: Id; onSelect: (id: Id) => void
  options: readonly { id: Id; name: string; icon?: ReactNode; detail?: ReactNode; value?: ReactNode }[]
}) {
  const group = useId()
  return <div className="ui-choices" role="radiogroup" aria-label={label}>{options.map(({ id, name, icon, detail, value }, index) => <label key={id} className="ui-choice">
    {/* Only the chosen one is a tab stop, which is what the focus loop of a dialog counts on. */}
    <input type="radio" name={group} checked={id === selected} tabIndex={id === selected ? 0 : -1} aria-label={name} aria-describedby={`${group}-${index}`} onChange={() => onSelect(id)} />
    {icon && <span className="ui-row-icon" aria-hidden="true">{icon}</span>}
    <span className="ui-choice-text">{name}
      <small id={`${group}-${index}`}><span>{detail}</span> <span>{value}</span></small></span>
  </label>)}</div>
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

/** A consequence together with the buttons that answer it. It takes the focus and comes into view when it appears,
 * and hands the focus back to its dialog when it goes. `detail` stands between the two. */
export function Decision({ warning, priority = 'critical', detail, children }: { warning: string; priority?: FeedbackPriority; detail?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const warningId = useId()
  useLayoutEffect(() => {
    const decision = ref.current!, dialog = decision.closest('dialog')
    // The dialog itself takes the focus when it opens with a decision in it.
    if (dialog?.open) { decision.focus({ preventScroll: true }); decision.scrollIntoView({ block: 'nearest' }) }
    return () => { if (decision.contains(document.activeElement)) dialog?.focus({ preventScroll: true }) }
  }, [])
  return <div ref={ref} className="ui-decision" role="group" aria-labelledby={warningId} tabIndex={-1}>
    <div id={warningId}><StatusMessage priority={priority}>{warning}</StatusMessage></div>
    {detail}
    <div className="ui-row-actions">{children}</div>
  </div>
}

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
