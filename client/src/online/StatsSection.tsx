import { useId, type ReactNode } from 'react'
import { helps, STATS, type StatEffect, type StatId } from '../../../core/src/survival/player-stats.ts'
import { ClockIcon, PersonIcon } from '../ui/icons.tsx'
import { hazardIcon } from '../ui/itemIcons.tsx'
import { PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { sourceIcons, statIcons } from '../ui/statIcons.tsx'
import { conditionsOf } from './condition.ts'
import { HudIcon, VitalReadings } from './OnlineHud.tsx'
import type { OwnState } from './panelServer.ts'
import { changeText, effectTime, readingText, type PlayerStats } from './playerStats.ts'

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return <div className="stat-group" role="group" aria-labelledby={id}><h4 id={id}>{title}</h4>{children}</div>
}

const sources = { gear: 'Gear', learned: 'Learned', condition: 'Condition', food: 'Food', medicine: 'Medicine', potion: 'Potion' } as const

/** One cause of a change. Whether it helps stands in words, and only an effect with an end shows a clock. */
function Effect({ effect, tick }: { effect: StatEffect; tick: number }) {
  const { source, stacks = 1 } = effect, time = effectTime(effect, tick), good = helps(effect)
  return <li className="stat-effect" data-source={source.category}>
    <HudIcon>{sourceIcons[source.category]}</HudIcon>
    <span><strong>{changeText(effect)}</strong> {source.name}{stacks > 1 && ` × ${stacks}`}
      <small> · {sources[source.category]}{time && <> · <HudIcon><ClockIcon /></HudIcon> {time}</>}</small></span>
    <span className="stat-effect__sense" data-harm={!good || undefined}>{good ? 'Helps' : 'Harms'}</span>
  </li>
}

const hazardNames = { temperature: 'Temperature', radiation: 'Radiation', poison: 'Poison' } as const

/** The character as Core last reported it: what it is, what changes it, and what waits outside. */
export function StatsSection({ self, stats: { readings, effects, outside }, tick }: { self: OwnState; stats: PlayerStats; tick: number }) {
  const cell = (id: StatId, label: string = STATS[id].label, note?: string | false) => {
    const reading = readings[id]
    return reading && <li key={id} data-stat={id} data-level={note ? 'warning' : undefined}><HudIcon>{statIcons[id]}</HudIcon>
      <span>{label}</span><strong>{readingText(id, reading)}</strong>
      {reading.base !== undefined && reading.base !== reading.current && <small>Normal: {readingText(id, { current: reading.base })}</small>}
      {note && <small>{note}</small>}</li>
  }
  const abilities = [cell('movement-speed'), cell('gathering-speed')].filter(Boolean)
  const protection = (['temperature', 'radiation', 'poison'] as const).map(type => cell(`${type}-protection`, hazardNames[type])).filter(Boolean)
  const incoming = outside?.hazards.filter(hazard => hazard.incoming > 0 || hazard.harming) ?? []
  return <PanelSection title="Player stats & active effects" icon={<PersonIcon />} status={effects ? undefined : 'Last known'}>
    {self.vitals ? <div className="stat-vitals"><VitalReadings vitals={self.vitals} conditions={conditionsOf(self)} />
      <p>Higher is better: 100 hunger is well fed, and 100 fatigue is fully rested.</p></div> : <p>Your condition is not known yet.</p>}
    {abilities.length > 0 && <Group title="Abilities"><ul className="stat-cells">{abilities}</ul></Group>}
    {protection.length > 0 && <Group title="Suit protection"><ul className="stat-cells stat-cells--three">{protection}</ul></Group>}
    <Group title="Exposure"><ul className="stat-cells">{(['radiation', 'poison'] as const).map(type =>
      cell(`${type}-exposure`, hazardNames[type], self.exposure?.harm?.includes(type) && 'Harms you now'))}</ul></Group>
    {outside && <Group title={`Conditions outside · ${outside.temperatureC}°C`}>
      {incoming.length ? <PanelRows label="Protection against the conditions outside">{incoming.map(({ type, incoming, status, harming }) => {
        const stops = readings[`${type}-protection`]
        return <PanelRow key={type} icon={hazardIcon(type)} name={hazardNames[type]} value={status}
          detail={[`${incoming} HP/s outside`, stops && `your suit stops up to ${readingText(`${type}-protection`, stops)}`, harming && 'harms you now'].filter(Boolean).join(' · ')} />
      })}</PanelRows> : <p>Nothing outside harms you, even without a suit.</p>}
    </Group>}
    <Group title="Active effects">
      {effects?.length ? <ul className="stat-effects">{effects.map(([id, list]) => <li key={id} data-stat={id}>
        <p><HudIcon>{statIcons[id]}</HudIcon>{STATS[id].label}</p>
        <ul aria-label={`Effects on ${STATS[id].label.toLowerCase()}`}>{list.map(effect => <Effect key={effect.id} effect={effect} tick={tick} />)}</ul>
      </li>)}</ul> : <p>{effects ? 'Nothing changes your stats now.' : 'Not known until the server answers.'}</p>}
    </Group>
  </PanelSection>
}
