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
export const ConditionIcon = () => <Icon><path d="M12 20S4 15 4 9a4 4 0 018-1.5A4 4 0 0120 9c0 6-8 11-8 11z" /></Icon>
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
export const RestIcon = () => <Icon><path d="M20 14.5A8.500 8.500 0 019.500 4 8.500 8.500 0 1020 14.500z" /></Icon>
export const ToolIcon = () => <Icon><path d="M5 20L15 8M8 5c5-2 10 1 12 6M12.500 6.500l4.500 3.500" /></Icon>
export const TemperatureIcon = () => <Icon><path d="M10 14V5a2 2 0 014 0v9a4 4 0 11-4 0zM12 9v8" /></Icon>
/** Three lobes around a centre. */
export const RadiationIcon = () => <Icon><circle cx="12" cy="12" r="1.5" /><path d="M9.750 8.100L7.250 3.770a9.500 9.500 0 019.500 0L14.250 8.100a4.500 4.500 0 00-4.500 0zM16.500 12h5a9.500 9.500 0 01-4.750 8.230L14.250 15.900A4.500 4.500 0 0016.500 12zM9.750 15.900l-2.500 4.330A9.500 9.500 0 012.500 12h5a4.500 4.500 0 002.250 3.900z" /></Icon>
/** A droplet with a small cross. */
export const PoisonIcon = () => <Icon><path d="M12 3s-7 7-7 11.500a7 7 0 0014 0C19 10 12 3 12 3zM9.750 12.250l4.500 4.500M14.250 12.250l-4.500 4.500" /></Icon>
export const WarningIcon = () => <Icon><path d="M12 4l9 16H3zM12 10v5M12 17.500v.5" /></Icon>
export const MenuIcon = () => <Icon><path d="M4 7h16M4 12h16M4 17h16" /></Icon>
export const HelpIcon = () => <Icon><circle cx="12" cy="12" r="9" /><path d="M9.500 9.500a2.500 2.500 0 115 0c0 2-2.500 2-2.500 4M12 16.500v.5" /></Icon>
export const SettingsIcon = () => <Icon><path d="M4 7h8M17 7h3M4 17h3M12 17h8" /><circle cx="14.500" cy="7" r="2.500" /><circle cx="9.500" cy="17" r="2.500" /></Icon>
export const KeysIcon = () => <Icon><path d="M3 7h18v10H3zM7 11h.5M12 11h.5M17 11h.5M8 14h8" /></Icon>
export const ClockIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></Icon>
export const EnergyIcon = () => <Icon><path d="M13 3L6 13h5l-1 8 8-11h-5z" /></Icon>
export const FuelIcon = () => <Icon><path d="M7 5h10v15H7zM10 5V3h4v2M7 10h10M7 15h10" /></Icon>
export const StabilizerIcon = () => <Icon><path d="M3 12h18M9 9h6v6H9zM5 12l-2-5h4zM5 12l-2 5h4zM19 12l-2-5h4zM19 12l-2 5h4z" /></Icon>
