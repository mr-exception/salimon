import { useId, useState, useSyncExternalStore, type ComponentProps, type DragEventHandler, type ReactNode } from 'react'
import { Tabs, tabIds } from './panels.tsx'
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
  /** Room for a list on both sides. Each side scrolls by itself: the titles, the body, the feedback and the way out stay in view. */
  wide?: boolean
}

/** One modal and backdrop, with independently framed module and player surfaces. */
export function EquipmentTransferDialog({ moduleContent, inventoryContent, moduleDropTarget, inventoryDropTarget, wide = false, ...dialog }: Props) {
  const narrow = useEquipmentTransferNarrow()
  const [selected, setSelected] = useState(0)
  const id = useId()
  const names = [dialog.title, inventoryTitle]
  return <Dialog {...dialog} className={`ui-dialog--equipment ui-dialog--equipment-transfer${wide ? ' ui-dialog--transfer-wide' : ''}`}
    renderLayout={({ identity, warnings, body, footer, titleId }) => <>
      {narrow && <Tabs id={id} label="Transfer sides" names={names} selected={selected} onSelect={setSelected} />}
      <div className="ui-transfer-surfaces">
        <section className="ui-panel ui-transfer-surface ui-transfer-surface--module" aria-labelledby={titleId} {...moduleDropTarget}>
          {identity}{warnings}
          <div className="ui-transfer-content" id={tabIds(id, 0).panel} role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? tabIds(id, 0).tab : undefined}
            hidden={narrow && selected !== 0}>{moduleContent}</div>
          {body}{footer}
        </section>
        <section className="ui-panel ui-transfer-surface ui-transfer-surface--inventory" aria-labelledby={`${id}-inventory`}
          hidden={narrow && selected !== 1} {...inventoryDropTarget}>
          <header className="ui-dialog-identity"><p className="ui-eyebrow">Player / Carried cargo</p><h2 id={`${id}-inventory`}>{inventoryTitle}</h2></header>
          <div className="ui-transfer-content" id={tabIds(id, 1).panel} role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? tabIds(id, 1).tab : undefined}>
            {inventoryContent}
          </div>
        </section>
      </div>
    </>} />
}
