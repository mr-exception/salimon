import type { ReactNode } from 'react'

// One outline style for equipment panels. An icon only accompanies a text and never stands alone.
const Icon = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
  strokeLinecap="round" strokeLinejoin="round" focusable="false">{children}</svg>

export const PodIcon = () => <Icon><path d="M7 20V9a5 5 0 0110 0v11M9.5 17V9.5a2.5 2.5 0 015 0V17zM5 20.5h14M10.5 4V2.5h3V4" /></Icon>
export const EnterIcon = () => <Icon><path d="M10 4h9v16h-9M3 12h11M10 8l4 4-4 4" /></Icon>
export const LeaveIcon = () => <Icon><path d="M14 4H5v16h9M10 12h11M17 8l4 4-4 4" /></Icon>
export const TransferIcon = () => <Icon><path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4" /></Icon>
export const StatusIcon = () => <Icon><path d="M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5" /></Icon>
export const WrenchIcon = () => <Icon><path d="M14.5 6.5a4 4 0 015-3.4l-2.6 2.6 1.4 1.4L21 4.5a4 4 0 01-5.4 5L8 17.5a2 2 0 01-3-3l8-7.600a4 4 0 011.5-.4z" /></Icon>
/** How much is left of a thing: a shield in segments. */
export const ConditionIcon = () => <Icon><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM8.5 8.75h7M8.75 12.25h6.5M10.25 15.75h3.5" /></Icon>
/** The health of a character: a heart with its pulse. */
export const HealthIcon = () => <Icon><path d="M12 20.5S3 15 3 8.75a4.5 4.5 0 019-1.5 4.5 4.5 0 019 1.5c0 6.25-9 11.75-9 11.75zM6.5 11.75H9l1.5-2.5 2.75 5 1.5-2.5h2.75" /></Icon>
export const MovementIcon = () => <Icon><path d="M10.5 4h5.5v7.5l3.75 2A2.5 2.5 0 0121 15.7V19H10.5zM10.5 15.75h5M3 6.5h4M2 11.5h5M3 16.5h4" /></Icon>
export const GatheringIcon = () => <Icon><path d="M9 21l7.5-12M10 5.5c4.75-1.75 9.5.75 11 6M3 6.5h3.5M2 11.5h5M3 16.5h3.5" /></Icon>
export const WeightIcon = () => <Icon><path d="M6.5 9h11L20 20.5H4zM9.75 9a3 3 0 114.5 0" /></Icon>
export const SlotsIcon = () => <Icon><path d="M4 4h6.25v6.25H4zM13.75 4H20v6.25h-6.25zM4 13.75h6.25V20H4zM13.75 13.75H20V20h-6.25z" /></Icon>
export const CapsuleIcon = () => <Icon><rect x="2.5" y="7.75" width="19" height="8.5" rx="4.25" transform="rotate(-45 12 12)" /><path d="M9 9l6 6" /></Icon>
export const VialIcon = () => <Icon><path d="M8.5 3h7M10 3v5.5L4.75 17.6A2.3 2.3 0 006.75 21h10.5a2.3 2.3 0 002-3.4L14 8.5V3M7.5 14.5h9" /></Icon>
export const UpgradeIcon = () => <Icon><path d="M5 12l7-7 7 7M5 19l7-7 7 7" /></Icon>
export const ShieldIcon = () => <Icon><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4" /></Icon>
export const MineralIcon = () => <Icon><path d="M9 21L5 12l4-7 4 7-1 9zM13 12l3-4 4 5-3 8h-5M5 12h8" /></Icon>
export const CockpitIcon = () => <Icon><path d="M12 3l3 7v8l-3 3-3-3v-8zM9 12l-6 5v2l6-2M15 12l6 5v2l-6-2" /></Icon>
export const FlightPlanIcon = () => <Icon><circle cx="5" cy="19" r="2" /><circle cx="19" cy="5" r="2" /><path d="M7 19h7a3.500 3.500 0 000-7h-4a3.500 3.500 0 010-7h7" /></Icon>
export const QueueIcon = () => <Icon><path d="M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5" /></Icon>
export const ScannerIcon = () => <Icon><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><path d="M12 12l6-6" /></Icon>
export const ChartIcon = () => <Icon><path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14" /></Icon>
export const TargetIcon = () => <Icon><circle cx="12" cy="12" r="6" /><path d="M12 2v6M12 16v6M2 12h6M16 12h6" /></Icon>
export const OrbitIcon = () => <Icon><circle cx="12" cy="12" r="3" /><ellipse cx="12" cy="12" rx="10" ry="5" transform="rotate(-30 12 12)" /></Icon>
export const DockIcon = () => <Icon><path d="M3 8h6v8H3M21 8h-6v8h6M9 12h6" /></Icon>
export const TurnIcon = () => <Icon><path d="M20 12a8 8 0 11-3-6.200M17 2v4h-4" /></Icon>
export const PersonIcon = () => <Icon><circle cx="12" cy="8" r="4" /><path d="M5 21v-2a5 5 0 015-5h4a5 5 0 015 5v2" /></Icon>
export const NotebookIcon = () => <Icon><path d="M7 3h12v18H7zM4 7h5M4 12h5M4 17h5M12 8h4M12 12h4" /></Icon>
export const NoteIcon = () => <Icon><path d="M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4" /></Icon>
export const MarkerIcon = () => <Icon><path d="M7 21V3l11 4.5-11 4.5M4 21h6" /></Icon>
export const PlaceIcon = () => <Icon><path d="M12 21s-7-6-7-11a7 7 0 0114 0c0 5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></Icon>
export const BoxIcon = () => <Icon><path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" /></Icon>
export const BiomassIcon = () => <Icon><path d="M5 19C4 10 9 4 20 4c0 11-6 16-15 15zM5 19l8-8" /></Icon>
export const FoodIcon = () => <Icon><path d="M4 9l3-3h10l3 3v9H4zM4 9h16M12 12v3" /></Icon>
export const SuitIcon = () => <Icon><path d="M8 7a4 4 0 018 0v2a4 4 0 01-8 0zM8 9l-4 3v6h3v3h10v-3h3v-6l-4-3M10 7h4" /></Icon>
export const SlotIcon = () => <Icon><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" /></Icon>
export const KeyIcon = () => <Icon><circle cx="8" cy="15" r="4.5" /><path d="M11.2 11.8L20 3M16 7l3 3M13.5 9.5l2 2" /></Icon>
export const HungerIcon = () => <Icon><path d="M7 3v7M4 3v4a3 3 0 006 0V3M7 10v11M17 21v-7h-3V8c0-3 1-5 3-5z" /></Icon>
/** Food that is used up over time. */
export const HungerDrainIcon = () => <Icon><path d="M6 3v7M3 3v4a3 3 0 006 0V3M6 10v11M15.5 21v-7h-3V8c0-3 1-5 3-5zM20.5 11v8M18.5 17l2 2 2-2" /></Icon>
export const RestIcon = () => <Icon><path d="M20 14.5A8.500 8.500 0 019.500 4 8.500 8.500 0 1020 14.500z" /></Icon>
export const ToolIcon = () => <Icon><path d="M5 20L15 8M8 5c5-2 10 1 12 6M12.500 6.500l4.500 3.500" /></Icon>
export const TemperatureIcon = () => <Icon><path d="M10 14V5a2 2 0 014 0v9a4 4 0 11-4 0zM12 9v8" /></Icon>
/** Three lobes around a centre. */
export const RadiationIcon = () => <Icon><circle cx="12" cy="12" r="1.5" /><path d="M9.750 8.100L7.250 3.770a9.500 9.500 0 019.500 0L14.250 8.100a4.500 4.500 0 00-4.500 0zM16.500 12h5a9.500 9.500 0 01-4.750 8.230L14.250 15.900A4.500 4.500 0 0016.500 12zM9.750 15.900l-2.500 4.330A9.500 9.500 0 012.500 12h5a4.500 4.500 0 002.250 3.900z" /></Icon>
/** A droplet with a small cross. */
export const PoisonIcon = () => <Icon><path d="M12 3s-7 7-7 11.500a7 7 0 0014 0C19 10 12 3 12 3zM9.750 12.250l4.500 4.500M14.250 12.250l-4.500 4.500" /></Icon>
/** The sign of a hazard inside a shield is the protection against it. */
const Shielded = ({ children }: { children: ReactNode }) => <Icon><path d="M12 2l8.5 3.25v6c0 5.5-3.5 8.75-8.5 10.75-5-2-8.5-5.25-8.5-10.75v-6z" />{children}</Icon>
export const TemperatureShieldIcon = () => <Shielded><path d="M10.75 12.5V7.25a1.25 1.25 0 012.5 0v5.25a2.5 2.5 0 11-2.5 0z" /></Shielded>
export const RadiationShieldIcon = () => <Shielded><path fill="currentColor" strokeWidth=".5" d="M10.9 9.6L9.25 6.7a5.5 5.5 0 015.5 0L13.1 9.6a2.2 2.2 0 00-2.2 0zM14.2 11.5h3.3a5.5 5.5 0 01-2.75 4.8L13.1 13.4a2.2 2.2 0 001.1-1.9zM10.9 13.4l-1.65 2.9A5.5 5.5 0 016.5 11.5h3.3a2.2 2.2 0 001.1 1.9z" /></Shielded>
export const PoisonShieldIcon = () => <Shielded><path d="M12 6s-3.75 3.75-3.75 6.25a3.75 3.75 0 007.5 0C15.75 9.75 12 6 12 6zM11 11.5l2 2M13 11.5l-2 2" strokeWidth="1.5" /></Shielded>
export const WarningIcon = () => <Icon><path d="M12 4l9 16H3zM12 10v5M12 17.500v.5" /></Icon>
export const MenuIcon = () => <Icon><path d="M4 7h16M4 12h16M4 17h16" /></Icon>
export const HelpIcon = () => <Icon><circle cx="12" cy="12" r="9" /><path d="M9.500 9.500a2.500 2.500 0 115 0c0 2-2.500 2-2.500 4M12 16.500v.5" /></Icon>
export const SettingsIcon = () => <Icon><path d="M4 7h8M17 7h3M4 17h3M12 17h8" /><circle cx="14.500" cy="7" r="2.500" /><circle cx="9.500" cy="17" r="2.500" /></Icon>
export const KeysIcon = () => <Icon><path d="M3 7h18v10H3zM7 11h.5M12 11h.5M17 11h.5M8 14h8" /></Icon>
export const ClockIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></Icon>
export const EnergyIcon = () => <Icon><path d="M13 3L6 13h5l-1 8 8-11h-5z" /></Icon>
export const FuelIcon = () => <Icon><path d="M7 5h10v15H7zM10 5V3h4v2M7 10h10M7 15h10" /></Icon>
export const StabilizerIcon = () => <Icon><path d="M3 12h18M9 9h6v6H9zM5 12l-2-5h4zM5 12l-2 5h4zM19 12l-2-5h4zM19 12l-2 5h4z" /></Icon>
