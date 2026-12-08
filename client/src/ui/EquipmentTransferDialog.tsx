import { useId, useRef, useState, useSyncExternalStore, type ComponentProps, type DragEventHandler, type ReactNode } from 'react'
import { Dialog } from './primitives.tsx'

const inventoryTitle = 'Your Inventory'
const narrowQuery = '(max-width: 680px)'
function subscribeToWidth(change: () => void) {
  const query = window.matchMedia(narrowQuery)
  query.addEventListener('change', change)
  return () => query.removeEventListener('change', change)
}
const narrowWidth = () => window.matchMedia(narrowQuery).matches
export const useEquipmentTransferNarrow = () => useSyncExternalStore(subscribeToWidth, narrowWidth)

type DropTarget = {
  'data-drop-target'?: boolean
  onDragOver: DragEventHandler<HTMLElement>
  onDrop: DragEventHandler<HTMLElement>
}
type Props = Omit<ComponentProps<typeof Dialog>, 'className' | 'renderLayout'> & {
  moduleContent: ReactNode
  inventoryContent: ReactNode
  moduleDropTarget?: DropTarget
  inventoryDropTarget?: DropTarget
}

/** One modal and backdrop, with independently framed module and player surfaces. */
export function EquipmentTransferDialog({ moduleContent, inventoryContent, moduleDropTarget, inventoryDropTarget, ...dialog }: Props) {
  const narrow = useEquipmentTransferNarrow()
  const [selected, setSelected] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()
  const names = [dialog.title, inventoryTitle]
  return <Dialog {...dialog} className="ui-dialog--equipment ui-dialog--equipment-transfer"
    renderLayout={({ identity, warnings, body, footer, titleId }) => <>
      {narrow && <div className="ui-transfer-tabs" role="tablist" aria-label="Transfer sides">
        {names.map((name, i) => <button key={name} type="button" role="tab" id={`${id}-tab-${i}`}
          aria-controls={`${id}-side-${i}`} aria-selected={selected === i} tabIndex={selected === i ? 0 : -1}
          ref={node => { tabs.current[i] = node }} className="ui-button ui-button--secondary"
          onClick={() => setSelected(i)} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - i
            setSelected(next)
            tabs.current[next]?.focus()
          }}>{name}</button>)}
      </div>}
      <div className="ui-transfer-surfaces">
        <section className="ui-panel ui-transfer-surface ui-transfer-surface--module" aria-labelledby={titleId} {...moduleDropTarget}>
          {identity}{warnings}
          <div id={`${id}-side-0`} role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? `${id}-tab-0` : undefined}
            hidden={narrow && selected !== 0}>{moduleContent}</div>
          {body}{footer}
        </section>
        <section className="ui-panel ui-transfer-surface ui-transfer-surface--inventory" aria-labelledby={`${id}-inventory`}
          hidden={narrow && selected !== 1} {...inventoryDropTarget}>
          <header className="ui-dialog-identity"><p className="ui-eyebrow">Player / Carried cargo</p><h2 id={`${id}-inventory`}>{inventoryTitle}</h2></header>
          <div id={`${id}-side-1`} role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? `${id}-tab-1` : undefined}>
            {inventoryContent}
          </div>
        </section>
      </div>
    </>} />
}
