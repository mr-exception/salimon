import { MAX_HEALTH } from '../../../core/src/survival/survival.ts'
import type { WarningEvent } from '../audio/interfaceAudio.ts'
import { assessHazardProtection, temperatureHazardRate } from '../hazardProtection.ts'
import type { FeedbackMessage } from '../ui/feedback.ts'
import { gearName, inventoryOf, wholeHp } from './cargo.ts'
import type { OwnState } from './panelServer.ts'
import type { OnlineCharacter } from './world.ts'

type Condition = WarningEvent & { readonly text: string }

/** Modules of the worn suit. Only they protect. */
export function wornModules({ cargo }: Pick<OwnState, 'cargo'>) {
  const suit = cargo?.gear?.find(({ location }) => location.kind === 'equipped')
  return cargo?.gear?.filter(({ location }) => location.kind === 'installed' && location.suitId === suit?.id) ?? []
}

/** What the worn suit does against each condition outside that does harm. */
export const protectionOutside = ({ climate, cargo }: Pick<OwnState, 'climate' | 'cargo'>) =>
  climate ? assessHazardProtection({ temperature: temperatureHazardRate(climate.temperatureC), radiation: climate.radiation, poison: climate.toxicity },
    cargo && inventoryOf(cargo).equipment).filter(({ incoming }) => incoming) : []

const harms = { temperature: 'The temperature', radiation: 'Radiation', poison: 'Poison' } as const
function exposureOf(self: OwnState): readonly Condition[] {
  const { climate, exposure } = self, harm = exposure?.harm ?? []
  const building = ([['radiation', climate?.radiation], ['poison', climate?.toxicity]] as const).filter(([type, strength]) =>
    strength && !harm.includes(type) && exposure && exposure[type] > 0)
  return [
    ...harm.map(type => ({ id: 'live-exposure', level: 'warning', text: `${harms[type]} is harming you. Get into a Scout.` }) as const),
    ...building.map(([type]) => ({ id: 'exposure-buildup', level: 'advisory', text: `${harms[type]} builds up. At 100 it starts to harm you.` }) as const),
    ...wornModules(self).flatMap(({ definitionId, remaining }): Condition[] => {
      const share = wholeHp(remaining) / 1000
      return share > .2 ? [] : [{ id: 'module-wear', level: share > .05 ? 'advisory' : 'warning',
        text: `${gearName(definitionId)} has ${Math.ceil(share * 100)}% left.` }]
    }),
  ]
}

/** What is wrong with the character, in words. The sound of each warning follows its level. */
export function conditionsOf(self: OwnState, darkCockpit = false): readonly Condition[] {
  if (!self.vitals) return []
  const { health, hunger, fatigue } = self.vitals
  return [
    ...exposureOf(self),
    ...darkCockpit ? [{ id: 'cockpit-power', level: 'critical', text: 'The Scout has no energy. Its cockpit is dark.' } as const] : [],
    ...hunger === 0 ? [{ id: 'hunger', level: 'warning', text: 'Starving. You lose health until you eat.' } as const]
      : hunger < .2 ? [{ id: 'hunger', level: 'advisory', text: 'Very hungry. You move and mine more slowly.' } as const] : [],
    ...fatigue === 0 ? [{ id: 'fatigue', level: 'warning', text: 'Exhausted. You cannot work until you have rested. Log out in your pod to rest.' } as const]
      : fatigue <= .2 ? [{ id: 'fatigue', level: 'advisory', text: 'Very tired. You move and mine more slowly.' } as const] : [],
    ...self.podId === undefined ? [{ id: 'no-pod', level: 'advisory', text: 'You have no pod. If you leave the world, your character dies for good.' } as const] : [],
    ...health <= MAX_HEALTH / 4 ? [{ id: 'health', level: 'critical', text: 'Low health.' } as const] : [],
  ]
}

/** What an open window must not hide. */
export const dangersOf = (self: OwnState | undefined, darkCockpit = false): readonly FeedbackMessage[] =>
  (self ? conditionsOf(self, darkCockpit) : []).filter(({ level }) => level !== 'advisory').map(({ text }) => ({ id: text, text, priority: 'critical' }))

/** A pilot who sits in a Scout without energy sees nothing outside. */
export const cockpitDark = (self: OwnState | undefined, posture: OnlineCharacter['posture'] | undefined) =>
  posture === 'seated' && self?.ship?.chargeJ === 0
