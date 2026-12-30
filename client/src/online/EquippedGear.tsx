import type { ReactNode } from 'react'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { GEAR_DEFINITIONS } from '../../../core/src/crafting/equipment.ts'
import { GATHERING_TOOL_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import type { GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { SlotIcon, SuitIcon, ToolIcon } from '../ui/icons.tsx'
import { hazardIcon } from '../ui/itemIcons.tsx'
import { durabilityText, gearName, isDestroyed, moduleName, wearOf, wholeHp } from './cargo.ts'

export const slots = [0, 1] as const
/** What an empty place is called while it is chosen. Gear is named by its own identity. */
export const emptySuit = 'empty:suit'
export const emptySlot = (slot: 0 | 1) => `empty:slot:${slot}`

function Card({ id, className = '', icon, label, selected, onSelect, children }: {
  id: string; className?: string; icon: ReactNode; label: string; selected: string | undefined; onSelect: (id: string) => void; children: ReactNode
}) {
  return <button type="button" className={`gear-card ${className}`} data-card={id} aria-label={label} aria-pressed={id === selected} onClick={() => onSelect(id)}>
    <span className="gear-card__icon">{icon}</span>
    <span className="gear-card__text">{children}</span>
  </button>
}

const wearWords = { advisory: 'Low', warning: 'Nearly used up' } as const
/** The condition as a thin bar and in numbers. The name of the card says the same. */
const Condition = ({ remaining }: Pick<GearView, 'remaining'>) => <>
  <progress max={1000} value={wholeHp(remaining)} aria-hidden="true" />
  <span>{durabilityText(remaining)}</span>
</>

/** The worn suit and the modules in its two real slots. Choosing one asks for nothing. */
export function EquippedGear({ worn, suitName, modules, selected, onSelect }: {
  worn: GearView | undefined; suitName: string; modules: readonly (GearView | undefined)[]; selected: string | undefined; onSelect: (id: string) => void
}) {
  const choice = { selected, onSelect }
  if (!worn) return <Card id={emptySuit} className="gear-card--suit gear-card--empty" icon={<SuitIcon />} label="No spacesuit worn, no protection" {...choice}>
    <strong>No spacesuit worn</strong><small>No protection. Module slots come with a suit.</small></Card>
  const broken = isDestroyed(worn), nearly = !broken && !wholeHp(worn.remaining) && 'less than 1 HP left'
  const state = broken ? 'Broken, inactive' : nearly || 'Worn'
  return <div className="gear-cards">
    <Card id={worn.id} className="gear-card--suit" icon={<EquipmentIcon gear={worn} />} label={`Worn: ${gearName(worn.definitionId)} · ${suitName}, ${durabilityText(worn.remaining)}, ${state}`} {...choice}>
      <strong>{gearName(worn.definitionId)} · {suitName}</strong><small data-broken={broken || undefined}>{state}</small><Condition remaining={worn.remaining} /></Card>
    {slots.map(slot => {
      const module = modules[slot], place = `Slot ${slot + 1}`
      if (!module) return <Card key={slot} id={emptySlot(slot)} className="gear-card--empty" icon={<SlotIcon />} label={`${place}: empty`} {...choice}><small>{place}</small><strong>Empty</strong></Card>
      const { hazard, protection } = GEAR_DEFINITIONS[module.definitionId]!, wear = wearOf(module), stops = broken ? 'No protection' : `${protection} HP/s`
      return <Card key={slot} id={module.id} icon={<EquipmentIcon gear={module} />} label={[`${place}: ${gearName(module.definitionId)}`, durabilityText(module.remaining), wear && wearWords[wear], broken ? stops : `stops ${stops}`].filter(Boolean).join(', ')} {...choice}>
        <small>{place}</small>
        <strong>{moduleName(module.definitionId)}</strong>
        <Condition remaining={module.remaining} />
        {wear && <small data-broken>{wearWords[wear]}</small>}
        <span className="gear-card__stops" data-broken={broken || undefined}><i aria-hidden="true">{hazardIcon(hazard!)}</i>{stops}</span>
      </Card>
    })}
  </div>
}

/** A tool in hand is no equipment. It stays part of the load. */
export function ToolStatus({ held, carried }: { held: boolean; carried: boolean }) {
  return <p className="tool-status"><i aria-hidden="true"><ToolIcon /></i><span>Gathering tool: <strong>{held ? 'in hand' : carried ? 'carried' : 'none'}</strong>
    {carried && <small>Uses {formatCargoKilograms(WHOLE_ITEM_CATALOG[GATHERING_TOOL_ID]!.gramsPerItem)} kg and one slot of your inventory.</small>}</span></p>
}
