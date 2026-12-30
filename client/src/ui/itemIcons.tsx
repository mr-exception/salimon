import type { ReactNode } from 'react'
import type { HazardType } from '../hazards.ts'
import { BiomassIcon, BoxIcon, FoodIcon, MarkerIcon, MineralIcon, PoisonIcon, RadiationIcon, StabilizerIcon, SuitIcon, TemperatureIcon, WrenchIcon } from './icons.tsx'

const icons: Readonly<Record<string, ReactNode>> = { mineral: <MineralIcon />, biomass: <BiomassIcon />, 'gathering-tool': <WrenchIcon />,
  'field-marker-kit:v1': <MarkerIcon />, 'ration:v1': <FoodIcon />, 'stabilizer:basic': <StabilizerIcon /> }

const hazards: Readonly<Record<HazardType, ReactNode>> = { temperature: <TemperatureIcon />, radiation: <RadiationIcon />, poison: <PoisonIcon /> }
/** Each hazard keeps its sign wherever it or the protection against it is shown. */
export const hazardIcon = (hazard: HazardType) => hazards[hazard]

/** The outline icon beside the name of an item or a piece of gear. */
export const itemIcon = (id: string): ReactNode => icons[id] ?? (id.startsWith('suit:') ? <SuitIcon /> : hazards[id.split(':')[1] as HazardType] ?? <BoxIcon />)
