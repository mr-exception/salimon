import type { ReactNode } from 'react'
import type { GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { durabilityText, gearName } from './cargo.ts'

/** Gear that can change hands. A suit names the modules that come with it. */
export function LooseGear({ gear, children }: {
  gear: readonly GearView[]
  /** What can be done with one piece. */
  children: (piece: GearView, modules: readonly GearView[], label: string) => ReactNode
}) {
  return <ul className="gear-list">{gear.filter(({ location }) => location.kind !== 'installed').map(piece => {
    const modules = gear.filter(({ location }) => location.kind === 'installed' && location.suitId === piece.id), label = gearName(piece.definitionId)
    return <li key={piece.id} data-gear-id={piece.id}>
      <div className="gear-item-heading"><EquipmentIcon gear={piece} /><strong>{label}</strong></div>
      <p>{durabilityText(piece.remaining)}{modules.length > 0 && ` · with ${modules.map(({ definitionId }) => gearName(definitionId)).join(' and ')}`}</p>
      <div className="gear-actions">{children(piece, modules, label)}</div>
    </li>
  })}</ul>
}
