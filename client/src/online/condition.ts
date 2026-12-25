import { MAX_HEALTH } from '../../../core/src/survival/survival.ts'
import type { WarningEvent } from '../audio/interfaceAudio.ts'
import type { OwnState } from './panelServer.ts'
import type { OnlineCharacter } from './world.ts'

/** What is wrong with the character, in words. The sound of each warning follows its level. */
export function conditionsOf({ health, hunger, fatigue }: NonNullable<OwnState['vitals']>, darkCockpit = false): readonly (WarningEvent & { readonly text: string })[] {
  return [
    ...darkCockpit ? [{ id: 'cockpit-power', level: 'critical', text: 'The Scout has no energy. Its cockpit is dark.' } as const] : [],
    ...hunger === 0 ? [{ id: 'hunger', level: 'warning', text: 'Starving. You lose health until you eat.' } as const]
      : hunger < .2 ? [{ id: 'hunger', level: 'advisory', text: 'Very hungry. You move and mine more slowly.' } as const] : [],
    ...fatigue === 0 ? [{ id: 'fatigue', level: 'warning', text: 'Exhausted. You cannot work until you have rested. Log out in your pod to rest.' } as const]
      : fatigue <= .2 ? [{ id: 'fatigue', level: 'advisory', text: 'Very tired. You move and mine more slowly.' } as const] : [],
    ...health <= MAX_HEALTH / 4 ? [{ id: 'health', level: 'critical', text: 'Low health.' } as const] : [],
  ]
}

/** A pilot who sits in a Scout without energy sees nothing outside. */
export const cockpitDark = (self: OwnState | undefined, posture: OnlineCharacter['posture'] | undefined) =>
  posture === 'seated' && self?.ship?.chargeJ === 0
