import type { HazardType } from '../../../core/src/survival/hazards.ts'
import { characterStats, effectsByStat, STATS, type StatEffect, type StatId, type StatReadings } from '../../../core/src/survival/player-stats.ts'
import { assessHazardProtection, temperatureHazardRate } from '../hazardProtection.ts'
import { HAZARD_TYPES } from '../hazards.ts'
import { inventoryOf } from './cargo.ts'
import type { PanelState } from './shipRequests.ts'

/** One condition outside. It is about the place, so it never counts as a stat of the character. */
export interface OutsideHazard {
  readonly type: HazardType
  /** HP/s that it does without protection. */
  readonly incoming: number
  readonly status: string
  /** Whether it takes health now, as Core says. Inside a Scout nothing does. */
  readonly harming: boolean
}

export interface PlayerStats {
  readonly readings: StatReadings
  /** What changes the readings now, by stat. Empty means nothing does, and undefined that it is not known. */
  readonly effects: ReturnType<typeof effectsByStat> | undefined
  /** Undefined where Core publishes no conditions, such as in space. */
  readonly outside: { readonly temperatureC: number; readonly hazards: readonly OutsideHazard[] } | undefined
}

/** Everything that the stats of the own character show, from the latest snapshot and by Core's rules.
 * `timed` takes effects with an end once Core publishes some. None exist yet. */
export function playerStats({ self, clock, live }: Pick<PanelState, 'self' | 'clock' | 'live'>, timed: readonly StatEffect[] = []): PlayerStats | undefined {
  if (!self) return undefined
  const { vitals, cargo, climate, exposure = { radiation: 0, poison: 0, harm: [] } } = self
  const equipment = cargo && inventoryOf(cargo).equipment
  const { readings, effects } = characterStats({ vitals, equipment, toolUpgrades: self.toolUpgrades?.length ?? 0, exposure })
  const assessed = climate && assessHazardProtection({ temperature: temperatureHazardRate(climate.temperatureC), radiation: climate.radiation, poison: climate.toxicity }, equipment)
  return {
    readings,
    // Without news, an effect may have ended already.
    effects: live && vitals && cargo && clock ? effectsByStat([...effects, ...timed], clock.tick) : undefined,
    outside: climate && { temperatureC: climate.temperatureC, hazards: HAZARD_TYPES.map((type, index) => ({ type, incoming: assessed![index]!.incoming!,
      status: cargo ? assessed![index]!.status : 'Protection unknown', harming: exposure.harm.includes(type) })) },
  }
}

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const units: Readonly<Record<string, string>> = { points: ' points', '%': '%', '×': '×' }
const withUnit = (value: number, unit: string) => number.format(value) + (units[unit] ?? ` ${unit}`)

/** A reading in its own unit, and its limit where it has one. */
export function readingText(id: StatId, { current, max }: { readonly current: number; readonly max?: number }) {
  const { unit } = STATS[id]
  // Rounded up like in the HUD, so that nothing that is left reads as nothing.
  return max === undefined ? withUnit(current, unit) : `${Math.ceil(current)} / ${max}${unit === 'points' ? '' : ` ${unit}`}`
}

/** A change with its sign and unit, always as a change of the stat and never as its value. */
export const changeText = ({ amount, unit }: Pick<StatEffect, 'amount' | 'unit'>) => `${amount < 0 ? '−' : '+'}${withUnit(Math.abs(amount), unit)}`

/** The time left by Core's clock, or nothing for an effect that lasts as long as its source. */
export function effectTime({ expiresAtTick }: Pick<StatEffect, 'expiresAtTick'>, tick: number) {
  if (expiresAtTick === undefined) return undefined
  const seconds = Math.max(0, Math.ceil((Number(expiresAtTick) - tick) / 60)), minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')} remaining`
}

/** One effect in a line, such as "Movement speed −25% · Hunger". */
export const effectText = (effect: StatEffect, tick: number) =>
  [`${STATS[effect.stat].label} ${changeText(effect)}`, effect.source.name, effectTime(effect, tick)].filter(Boolean).join(' · ')
