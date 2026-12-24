import type { ReactNode } from 'react'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { RATION_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { MAX_HEALTH } from '../../../core/src/survival/survival.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, KeyHint, Meter, Progress } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import type { OwnState } from './panelServer.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

function condition({ health, hunger, fatigue }: NonNullable<OwnState['vitals']>) {
  return [
    hunger === 0 ? 'Starving. You lose health until you eat.' : hunger < .2 ? 'Very hungry. You move and mine more slowly.' : '',
    fatigue === 0 ? 'Exhausted. You cannot work until you have rested. Log out in your pod to rest.' : fatigue <= .2 ? 'Very tired. You move and mine more slowly.' : '',
    health <= MAX_HEALTH / 4 ? 'Low health.' : '',
  ].filter(Boolean).join(' ')
}

/** Health, hunger and tiredness as Core last reported them. */
export function OnlineVitals({ vitals }: { vitals: OwnState['vitals'] }) {
  if (!vitals) return null
  const percent = (share: number) => Math.ceil(share * 100)
  return <aside className="survival-hud" aria-label="Survival condition">
    <StatusMessage priority="critical">{condition(vitals)}</StatusMessage>
    <div className="vital-meters">
      <Meter label="Health" value={Math.ceil(vitals.health)} max={MAX_HEALTH} unit="HP" />
      <Meter label="Hunger" value={percent(vitals.hunger)} max={100} unit="" />
      <Meter label="Fatigue" value={percent(vitals.fatigue)} max={100} unit="" />
    </div>
  </aside>
}

/** What the character carries, with the actions that work anywhere. */
export function OnlineInventory({ state: { self, closed }, requests, onEquipment, children }: {
  state: PanelState; requests: ShipRequests; onEquipment: () => void; children: ReactNode
}) {
  const cargo = self?.cargo
  return <aside className="resource-hud online-inventory" aria-label="Inventory">
    {cargo && <>
      <p><strong>{formatCargoKilograms(cargo.grams)}</strong> / {formatCargoKilograms(cargo.capacityGrams)} kg · <strong>{cargo.slots}</strong> / {cargo.capacitySlots} slots</p>
      <ul aria-label="Carried items">{Object.entries(cargo.items).filter(([id]) => Object.hasOwn(WHOLE_ITEM_CATALOG, id)).map(([id, count]) =>
        <li key={id} data-item={id}><span>{itemName(id)} × {count}</span>
          {id === RATION_ID && <Button variant="secondary" unavailable={!!closed}
            onClick={() => requests.send({ kind: 'eat', itemId: id, carriedRevision: cargo.revision }, 'You ate a ration.')}>Eat</Button>}</li>)}</ul>
      <Button variant="secondary" onClick={onEquipment}>Equipment <KeyHint>I</KeyHint></Button>
    </>}
    {children}
  </aside>
}

const endings = {
  moved: '', depleted: 'The outcrop is empty.', full: 'You have no room for another item.',
  refused: 'The last item could not be taken. Try again.', exhausted: 'You are too exhausted to work.',
} as const

/** Core works the outcrop and hands over each whole item. */
export function OnlineGathering({ gathering, onStop }: { gathering: OwnState['gathering']; onStop: (targetId: string) => void }) {
  const { targetId, progress = 0, stopped } = gathering ?? {}
  if (targetId === undefined) return stopped && endings[stopped] ? <p className="gathering-status">{endings[stopped]}</p> : null
  return <div className="gathering-status">
    <Progress label="Next item" value={Math.floor(progress * 100)} max={100} unit="%" />
    <Button variant="secondary" onClick={() => onStop(targetId)}>Stop gathering</Button>
  </div>
}
