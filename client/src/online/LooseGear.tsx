import type { ReactNode } from 'react'
import { GEAR_DEFINITIONS } from '../../../core/src/crafting/equipment.ts'
import type { GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { PanelRow, PanelRows } from '../ui/panels.tsx'
import { durabilityText, gearName } from './cargo.ts'

/** Gear that can change hands. A suit names the modules that come with it, and its mass includes them. */
export function LooseGear({ gear, label: listLabel = 'Gear', children }: {
  gear: readonly GearView[]
  label?: string
  /** What can be done with one piece. */
  children?: (piece: GearView, modules: readonly GearView[], label: string) => ReactNode
}) {
  const pieces = gear.filter(({ location }) => location.kind !== 'installed')
  if (!pieces.length) return null
  return <div className="gear-rows"><PanelRows label={listLabel}>{pieces.map(piece => {
    const modules = gear.filter(({ location }) => location.kind === 'installed' && location.suitId === piece.id), label = gearName(piece.definitionId)
    const grams = [piece, ...modules].reduce((sum, { definitionId }) => sum + GEAR_DEFINITIONS[definitionId]!.grams, 0)
    const actions = children?.(piece, modules, label)
    return <PanelRow key={piece.id} data-gear-id={piece.id} stacked={!!actions} icon={<EquipmentIcon gear={piece} />} name={label} value={durabilityText(piece.remaining)}
      detail={`${modules.length ? `with ${modules.map(({ definitionId }) => gearName(definitionId)).join(' and ')} · ` : ''}${formatCargoKilograms(grams)} kg`}>
      {actions}
    </PanelRow>
  })}</PanelRows></div>
}
