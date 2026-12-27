import { useEffect, useRef, useState, type ReactNode } from 'react'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { RATION_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { MAX_HEALTH } from '../../../core/src/survival/survival.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, KeyHint, Meter, Progress } from '../ui/primitives.tsx'
import { assessHazardProtection, temperatureHazardRate } from '../hazardProtection.ts'
import { gearName, inventoryOf, itemName, wholeHp } from './cargo.ts'
import { conditionsOf, wornModules } from './condition.ts'
import type { OwnState } from './panelServer.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

/** Conditions outside, and what the worn suit does against them. */
function Surroundings({ climate, exposure, cargo }: Pick<OwnState, 'climate' | 'exposure' | 'cargo'>) {
  const rows = climate ? assessHazardProtection({ temperature: temperatureHazardRate(climate.temperatureC), radiation: climate.radiation, poison: climate.toxicity },
    cargo && inventoryOf(cargo).equipment).filter(({ incoming }) => incoming) : []
  return <>
    {climate && <p>Outside: {climate.temperatureC}°C{climate.radiation > 0 && ` · Radiation ${climate.radiation} HP/s`}{climate.toxicity > 0 && ` · Poison ${climate.toxicity} HP/s`}</p>}
    {rows.length > 0 && <ul className="suit-exposure" aria-label="Suit protection outside">
      {rows.map(({ label, status }) => <li key={label} data-protection-state={status}>{label} · {status}</li>)}
    </ul>}
    {exposure && (['radiation', 'poison'] as const).filter(type => exposure[type] > 0).map(type =>
      <Meter key={type} label={type === 'radiation' ? 'Radiation exposure' : 'Poison exposure'} value={Math.ceil(exposure[type])} max={100} unit="" />)}
  </>
}

const noticeMs = 5000
/** Core drops a module that has worn out, so it is noticed by its absence. */
function LostModules({ self }: { self: OwnState }) {
  const [lost, setLost] = useState('')
  const low = useRef<readonly { readonly id: string; readonly definitionId: string }[]>([])
  const { cargo } = self
  useEffect(() => {
    const gone = low.current.filter(({ id }) => !cargo?.gear?.some(gear => gear.id === id))
    if (gone.length) setLost(gone.map(({ definitionId }) => `${gearName(definitionId)} is used up. Its protection is gone.`).join(' '))
    low.current = wornModules({ cargo }).filter(({ remaining }) => wholeHp(remaining) < 5)
  }, [cargo])
  useEffect(() => {
    if (!lost) return
    const timer = setTimeout(() => setLost(''), noticeMs)
    return () => clearTimeout(timer)
  }, [lost])
  return <StatusMessage priority="critical">{lost}</StatusMessage>
}

/** Health, hunger, tiredness and exposure as Core last reported them. */
export function OnlineVitals({ self, darkCockpit }: { self: OwnState | undefined; darkCockpit: boolean }) {
  if (!self?.vitals) return null
  const { vitals } = self
  const percent = (share: number) => Math.ceil(share * 100)
  return <aside className="survival-hud" aria-label="Survival condition">
    <StatusMessage priority="critical">{conditionsOf(self, darkCockpit).map(({ text }) => text).join(' ')}</StatusMessage>
    <div className="vital-meters">
      <Meter label="Health" value={Math.ceil(vitals.health)} max={MAX_HEALTH} unit="HP" />
      <Meter label="Hunger" value={percent(vitals.hunger)} max={100} unit="" />
      <Meter label="Fatigue" value={percent(vitals.fatigue)} max={100} unit="" />
    </div>
    <Surroundings {...self} />
    <LostModules self={self} />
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
  'no-tool': 'You no longer carry a gathering tool.',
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
