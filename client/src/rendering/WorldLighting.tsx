import { TOUCHDOWN_FEEDBACK_TICKS } from '../flightFeedback.ts'
import { useId } from 'react'
import type { ResourceSession } from '../resourceSession.ts'
import type { DrawItem } from '../topDownRuntime.ts'
import { type WorldQuality } from './graphicsPreferences.ts'
import { machineState, scoutMachine } from './ScoutMachine.tsx'
import { svgSpriteTransform } from './svgWorld.ts'
import type { surfaceDaylight } from './stellarLighting.ts'

type Daylight = ReturnType<typeof surfaceDaylight>

export function ExteriorShadows({ items, scale, daylight, shadows }: {
  items: readonly DrawItem[]; scale: number; daylight: Daylight; shadows: WorldQuality['shadows']
}) {
  const id = useId()
  const direct = shadows === 'dynamic' && daylight && daylight.elevation > 0
  const cast = direct ? daylight.cast : [0, 0] as const
  return <g data-world-shadows={shadows} pointerEvents="none" aria-hidden="true">
    <defs><radialGradient id={id}>
      <stop offset="52%" stopColor="#1b2429" stopOpacity=".30" />
      <stop offset="100%" stopColor="#1b2429" stopOpacity="0" />
    </radialGradient></defs>
    {items.map(item => {
      const { entity, positionM: [x, y] } = item
      const hull = entity.appearance === 'hull'
      const size = hull ? { halfWidth: 3.08, halfHeight: 6.42 } : entity.footprint
      if (!size || (!hull && !entity.source && entity.appearance !== 'rock')) return null
      const length = hull ? 1.1 : .36
      return <g key={entity.id}>
        {direct && <ellipse data-cast-shadow="" transform={svgSpriteTransform({
          ...item, positionM: [x + cast[0] * length, y + cast[1] * length],
        }, scale)} rx={size.halfWidth * 1.04} ry={size.halfHeight * .98} fill="#1b2429" opacity=".18" />}
        <ellipse data-contact-shadow="" transform={svgSpriteTransform(item, scale)}
          rx={size.halfWidth * 1.12} ry={size.halfHeight * 1.08} fill={`url(#${id})`} />
      </g>
    })}
  </g>
}

export function TouchdownDust({ hull, scale, age, density }: { hull: DrawItem; scale: number; age: number; density: number }) {
  const progress = age / TOUCHDOWN_FEEDBACK_TICKS
  const count = Math.ceil(density * 8 / 100)
  return <g className="touchdown-dust" data-touchdown-dust="" transform={svgSpriteTransform(hull, scale)}
    fill="#cfc09e" opacity={.32 * (1 - progress)} pointerEvents="none" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => {
      const angle = index * 2 * Math.PI / count + .25
      return <circle key={index} cx={Math.cos(angle) * (3.3 + progress * .75)}
        cy={Math.sin(angle) * (5.8 + progress * .8)} r={.18 + progress * .26} />
    })}
  </g>
}

export function InteriorContactShadow({ item }: { item: DrawItem }) {
  const { entity } = item
  const size = entity.footprint
  if (!size || (!scoutMachine(entity) && !['bed', 'crate', 'locker', 'storage', 'desk', 'chair'].includes(entity.appearance))) return null
  return <ellipse data-contact-shadow="" pointerEvents="none" aria-hidden="true" cy=".045"
    rx={size.halfWidth + .045} ry={size.halfHeight + .05} fill="#202927" opacity=".24" />
}

export function ScoutLighting({ deck, items, scale, lighting, powered, paused, session }: {
  deck: DrawItem; items: readonly DrawItem[]; scale: number; lighting: WorldQuality['lighting']
  powered: boolean; paused: boolean; session?: ResourceSession | null
}) {
  const id = useId()
  const strength = lighting === 'reduced' ? .45 : lighting === 'full' ? 1 : .75
  const deckTransform = svgSpriteTransform(deck, scale)
  return <g data-world-lighting={lighting} data-scout-lighting={powered ? 'powered' : 'unpowered'}
    pointerEvents="none" aria-hidden="true">
    <defs>
      <clipPath id={`${id}-deck`} clipPathUnits="userSpaceOnUse">
        <path transform={deckTransform} d="M-2.6 -4.54 -1.52 -6.49H1.52L2.6 -4.54V5.4L1.94 6.12H-1.94L-2.6 5.4Z" />
      </clipPath>
      <radialGradient id={`${id}-warm`}><stop stopColor="#f9d3a0" stopOpacity={.28 * strength} /><stop offset="100%" stopColor="#f9d3a0" stopOpacity="0" /></radialGradient>
      <radialGradient id={`${id}-cool`}><stop stopColor="#a1e5e3" stopOpacity={.26 * strength} /><stop offset="100%" stopColor="#a1e5e3" stopOpacity="0" /></radialGradient>
    </defs>
    <g clipPath={`url(#${id}-deck)`}>
      <g transform={deckTransform}>
        {powered ? <>
          <ellipse cx="0" cy="-4.45" rx="2.45" ry="2.55" fill={`url(#${id}-cool)`} />
          <ellipse cx="0" cy=".55" rx="3.4" ry="3.6" fill={`url(#${id}-warm)`} />
        </> : <rect x="-2.6" y="-6.49" width="5.2" height="12.61" fill="#20323a" opacity=".12" />}
      </g>
      {items.map(item => {
        const machine = scoutMachine(item.entity)
        if (!machine || machineState(machine, session, paused) !== 'active') return null
        return <ellipse key={item.entity.id} data-machine-light={machine.kind}
          transform={svgSpriteTransform(item, scale)} rx="1.22" ry="1.14" fill={`url(#${id}-cool)`} />
      })}
    </g>
  </g>
}
