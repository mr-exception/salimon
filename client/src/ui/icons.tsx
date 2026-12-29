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
export const PersonIcon = () => <Icon><circle cx="12" cy="8" r="4" /><path d="M5 21v-2a5 5 0 015-5h4a5 5 0 015 5v2" /></Icon>
export const BoxIcon = () => <Icon><path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" /></Icon>
export const BiomassIcon = () => <Icon><path d="M5 19C4 10 9 4 20 4c0 11-6 16-15 15zM5 19l8-8" /></Icon>
export const SuitIcon = () => <Icon><path d="M8 7a4 4 0 018 0v2a4 4 0 01-8 0zM8 9l-4 3v6h3v3h10v-3h3v-6l-4-3M10 7h4" /></Icon>
export const SlotIcon = () => <Icon><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" /></Icon>
export const KeyIcon = () => <Icon><circle cx="8" cy="15" r="4.5" /><path d="M11.2 11.8L20 3M16 7l3 3M13.5 9.5l2 2" /></Icon>
export const ClockIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></Icon>
