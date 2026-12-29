import { OnlineSettings } from '../PlayerSettings.tsx'
import '../menu/menu.css'
import { StatusMessage } from '../ui/Feedback.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import { Button, OverlayDialog } from '../ui/primitives.tsx'

const goesOn = <p className="overlay-note">{onlineText.goesOn}</p>

export function OnlineSettingsDialog({ onClose, ...settings }: Parameters<typeof OnlineSettings>[0] & { onClose: () => void }) {
  return <OverlayDialog wide open title={menuText.settings} status={goesOn} className="online-settings" initialFocus="heading" onDismiss={onClose}>
    <OnlineSettings {...settings} />
  </OverlayDialog>
}

/** Leaving is no safe logout, so it says first what it costs. */
export function LeaveDialog({ open, cost, refused, pending, onLeave, onStay }: {
  open: boolean; /** What it costs beyond the things that stay behind. */ cost: string; refused: boolean; pending: boolean; onLeave: () => void; onStay: () => void
}) {
  return <OverlayDialog open={open} title={onlineText.leaveTitle} status={goesOn} initialFocus="heading" dismissLabel={onlineText.stay} onDismiss={onStay}
    actions={<Button variant="danger" pending={pending} onClick={onLeave}>{onlineText.leave}</Button>}>
    <p>{onlineText.leaveWarning}</p>
    <StatusMessage priority="critical">{cost}</StatusMessage>
    <StatusMessage priority="error">{refused ? onlineText.leaveRefused : ''}</StatusMessage>
  </OverlayDialog>
}
