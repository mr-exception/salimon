import type { ReactNode } from 'react'
import { BiomassIcon, BoxIcon, MineralIcon, ShieldIcon, SuitIcon, WrenchIcon } from './icons.tsx'

const icons: Readonly<Record<string, ReactNode>> = { mineral: <MineralIcon />, biomass: <BiomassIcon />, 'gathering-tool': <WrenchIcon /> }

/** The outline icon beside the name of an item or a piece of gear. */
export const itemIcon = (id: string): ReactNode => icons[id] ?? (id.startsWith('suit:') ? <SuitIcon /> : id.startsWith('module:') ? <ShieldIcon /> : <BoxIcon />)
