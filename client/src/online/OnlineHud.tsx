import { useEffect, useRef, useState, type ReactNode } from 'react'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { GATHERING_TOOL_ID, RATION_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { STATS } from '../../../core/src/survival/player-stats.ts'
import { MAX_HEALTH } from '../../../core/src/survival/survival.ts'
import type { WarningLevel } from '../audio/interfaceAudio.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { BoxIcon, SlotsIcon, TemperatureIcon, ToolIcon, WeightIcon } from '../ui/icons.tsx'
import { releaseClick, useDismissLayer } from '../ui/interaction.ts'
import { Button, KeyHint, Progress } from '../ui/primitives.tsx'
import { statIcons } from '../ui/statIcons.tsx'
import { meterValue } from '../ui/values.ts'
import { gearName, itemName, wholeHp } from './cargo.ts'
import { conditionsOf, protectionOutside, wornModules } from './condition.ts'
import type { OwnState } from './panelServer.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

export const HudIcon = ({ children }: { children: ReactNode }) => <span className="hud-icon" aria-hidden="true">{children}</span>

/** One reading with a thin bar below it. `note` says in words what its color says. */
function Reading({ icon, label, value, max, text, note, level }: {
  icon: ReactNode; label: string; value: number; max: number; text: string; note?: string | false | undefined; level?: WarningLevel | undefined
}) {
  const reading = meterValue(value, max)
  return <div className="hud-reading" data-level={level}>
    <HudIcon>{icon}</HudIcon>
    <span className="hud-reading__label">{label}{note && <strong> · {note}</strong>}</span>
    <span className="hud-reading__value">{text}</span>
    <meter aria-label={label} min={0} max={reading.max} value={reading.value} aria-valuetext={note ? `${text}, ${note}` : text} />
  </div>
}

/** Conditions outside, and what the worn suit does against them. */
function Surroundings({ climate, exposure, cargo }: Pick<OwnState, 'climate' | 'exposure' | 'cargo'>) {
  const rows = protectionOutside({ climate, cargo })
  return <>
    {climate && <p className="hud-line"><HudIcon><TemperatureIcon /></HudIcon>
      <span>Outside: {climate.temperatureC}°C{climate.radiation > 0 && ` · Radiation ${climate.radiation} HP/s`}{climate.toxicity > 0 && ` · Poison ${climate.toxicity} HP/s`}</span></p>}
    {rows.length > 0 && <ul className="suit-exposure" aria-label="Suit protection outside">
      {rows.map(({ label, status }) => <li key={label} data-protection-state={status}>{label} · {status}</li>)}
    </ul>}
    {exposure && (['radiation', 'poison'] as const).filter(type => exposure[type] > 0).map(type =>
      <Reading key={type} icon={statIcons[`${type}-exposure`]} label={type === 'radiation' ? 'Radiation exposure' : 'Poison exposure'} value={Math.ceil(exposure[type])} max={100} text={`${Math.ceil(exposure[type])} / 100`}
        {...exposure.harm?.includes(type) && { level: 'warning', note: 'Harmful' }} />)}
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

const levelNames = { advisory: 'Low', warning: 'Critical', critical: 'Critical' } as const

/** Health, food and rest, the same in the HUD and in the Equipment panel. */
export function VitalReadings({ vitals: { health, hunger, fatigue }, conditions }: { vitals: NonNullable<OwnState['vitals']>; conditions: ReturnType<typeof conditionsOf> }) {
  const vital = (id: 'health' | 'hunger' | 'fatigue', value: number, max: number, unit = '') => {
    const level = conditions.find(condition => condition.id === id)?.level
    return <Reading icon={statIcons[id]} label={STATS[id].label} value={value} max={max} text={`${value} / ${max}${unit}`} level={level} note={level && levelNames[level]} />
  }
  return <>
    {vital('health', Math.ceil(health), MAX_HEALTH, ' HP')}
    {vital('hunger', Math.ceil(hunger * 100), 100)}
    {vital('fatigue', Math.ceil(fatigue * 100), 100)}
  </>
}

/** Health, hunger, tiredness and exposure as Core last reported them. */
export function OnlineVitals({ self, darkCockpit }: { self: OwnState | undefined; darkCockpit: boolean }) {
  if (!self?.vitals) return null
  const conditions = conditionsOf(self, darkCockpit)
  const say = (urgent: boolean) => conditions.filter(({ level }) => (level !== 'advisory') === urgent).map(({ text }) => text).join(' ')
  return <aside className="ui-context online-hud__vitals" aria-label="Survival condition">
    <VitalReadings vitals={self.vitals} conditions={conditions} />
    <StatusMessage priority="critical">{say(true)}</StatusMessage>
    <LostModules self={self} />
    <StatusMessage tone="caution">{say(false)}</StatusMessage>
    <Surroundings {...self} />
  </aside>
}

/** A button with a small surface that opens below its group. It blocks nothing beside it, and Escape or a click elsewhere closes it. */
export function HudFold({ label, title, icon, children }: { label: string; title: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null)
  const close = () => {
    if (panel.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true })
    setOpen(false)
  }
  useDismissLayer(open, close)
  useEffect(() => {
    if (!open) return
    const outside = ({ target }: PointerEvent) => { if (!root.current?.contains(target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [open])
  return <div className="hud-fold" ref={root}>
    <Button ref={trigger} variant="secondary" aria-expanded={open} onClick={event => { releaseClick(event); setOpen(!open) }}>
      <HudIcon>{icon}</HudIcon>{label}</Button>
    <div ref={panel} className="hud-fold__panel" role="group" aria-label={title} data-ui-utility hidden={!open}>{children(close)}</div>
  </div>
}

/** Weight, slots and the tool that the character carries, with the actions that work anywhere. */
export function OnlineInventory({ state: { self, closed }, requests, onEquipment, children }: {
  state: PanelState; requests: ShipRequests; onEquipment: () => void; children: ReactNode
}) {
  const cargo = self?.cargo, tool = self?.gathering ? 'In hand' : cargo?.items[GATHERING_TOOL_ID] ? 'Carried' : undefined
  const items = Object.entries(cargo?.items ?? {}).filter(([id]) => Object.hasOwn(WHOLE_ITEM_CATALOG, id))
  const full = (used: number, limit: number) => used >= limit && { level: 'advisory', note: 'Full' } as const
  return <aside className="ui-context online-inventory" aria-label="Inventory">
    {cargo && <>
      <Reading icon={<WeightIcon />} label="Weight" value={cargo.grams / 1000} max={cargo.capacityGrams / 1000} {...full(cargo.grams, cargo.capacityGrams)}
        text={`${formatCargoKilograms(cargo.grams)} / ${formatCargoKilograms(cargo.capacityGrams)} kg`} />
      <Reading icon={<SlotsIcon />} label="Slots" value={cargo.slots} max={cargo.capacitySlots} text={`${cargo.slots} / ${cargo.capacitySlots}`} {...full(cargo.slots, cargo.capacitySlots)} />
      <p className="hud-line" data-tool={tool ? 'ready' : 'missing'}><HudIcon><ToolIcon /></HudIcon>
        <span>Gathering tool</span><strong>{tool ?? 'None'}</strong></p>
    </>}
    <div className="hud-actions">
      {cargo && <>
        <HudFold label="Items" title="Carried items" icon={<BoxIcon />}>{() => items.length
          ? <ul aria-label="Carried items">{items.map(([id, count]) =>
            <li key={id} data-item={id}><span>{itemName(id)} × {count}</span>
              {id === RATION_ID && <Button variant="secondary" unavailable={!!closed} onClick={event => {
                releaseClick(event)
                requests.send({ kind: 'eat', itemId: id, carriedRevision: cargo.revision }, 'You ate a ration.')
              }}>Eat</Button>}</li>)}</ul>
          : <p>You carry no items.</p>}</HudFold>
        <Button variant="secondary" aria-keyshortcuts="I" onClick={event => { releaseClick(event); onEquipment() }}>Equipment <KeyHint>I</KeyHint></Button>
      </>}
      {children}
    </div>
  </aside>
}

const endings = {
  moved: '', depleted: 'The outcrop is empty.', full: 'You have no room for another item.',
  refused: 'The last item could not be taken. Try again.', exhausted: 'You are too exhausted to work.',
  'no-tool': 'You no longer carry a gathering tool.',
} as const

/** Core works the outcrop and hands over each whole item. */
export function OnlineGathering({ gathering, itemId, onStop }: { gathering: OwnState['gathering']; /** What the outcrop gives, while the page sees it. */ itemId: string | undefined; onStop: (targetId: string) => void }) {
  const { targetId, progress = 0, stopped } = gathering ?? {}
  if (targetId === undefined) return stopped && endings[stopped] ? <p className="ui-context gathering-ended">{endings[stopped]}</p> : null
  return <section className="ui-context gathering-work" aria-label="Gathering">
    <div>
      <p className="hud-line"><HudIcon><ToolIcon /></HudIcon><strong>Gathering{itemId && ` ${itemName(itemId)}`}</strong></p>
      <Progress label="Next item" value={Math.floor(progress * 100)} max={100} unit="%" />
    </div>
    <Button variant="secondary" onClick={() => onStop(targetId)}>Stop gathering</Button>
  </section>
}
