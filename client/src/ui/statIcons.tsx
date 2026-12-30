import type { ReactNode } from 'react'
import type { StatEffect, StatId } from '../../../core/src/survival/player-stats.ts'
import { CapsuleIcon, FoodIcon, GatheringIcon, HealthIcon, HungerDrainIcon, HungerIcon, MovementIcon, PersonIcon, PoisonIcon, PoisonShieldIcon, RadiationIcon, RadiationShieldIcon, RestIcon, SuitIcon, TemperatureShieldIcon, UpgradeIcon, VialIcon } from './icons.tsx'

/** Each stat keeps its sign in the HUD, in panels and beside effects. The text next to it names it. */
export const statIcons: Readonly<Record<StatId, ReactNode>> = {
  health: <HealthIcon />, 'health-rate': <HealthIcon />,
  hunger: <HungerIcon />, 'hunger-drain': <HungerDrainIcon />,
  fatigue: <RestIcon />, 'rest-rate': <RestIcon />,
  'movement-speed': <MovementIcon />, 'gathering-speed': <GatheringIcon />,
  'temperature-protection': <TemperatureShieldIcon />, 'radiation-protection': <RadiationShieldIcon />, 'poison-protection': <PoisonShieldIcon />,
  'radiation-exposure': <RadiationIcon />, 'poison-exposure': <PoisonIcon />,
}

/** What kind of thing an effect comes from. */
export const sourceIcons: Readonly<Record<StatEffect['source']['category'], ReactNode>> = {
  gear: <SuitIcon />, learned: <UpgradeIcon />, condition: <PersonIcon />, food: <FoodIcon />, medicine: <CapsuleIcon />, potion: <VialIcon />,
}
