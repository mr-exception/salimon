import { useEffect, useState, useSyncExternalStore } from 'react'
import type { InterfaceCue } from '../audio/interfaceAudio.ts'
import type { FeedbackPriority } from '../ui/feedback.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import type { NavigationChart } from './chart.ts'
import type { Notebook } from './notebook.ts'
import type { PanelState, RequestProgress, ShipRequests } from './shipRequests.ts'
import './onlinePanels.css'

export interface OnlinePanelProps {
  readonly requests: ShipRequests
  readonly notebook: Notebook
  readonly chart: NavigationChart
  readonly onClose: () => void
  readonly onCue?: (cue: InterfaceCue) => void
}

/** Moving something out of the character's hands or into them has its own sound. */
function doneCue({ intent }: RequestProgress): InterfaceCue {
  if (intent && 'direction' in intent) return intent.direction === 'store' ? 'uiDeposit' : 'uiWithdraw'
  switch (intent?.kind) {
    case 'load-fuel': case 'supply-locker': case 'drop-items': case 'drop-gear': return 'uiDeposit'
    case 'take-fuel': case 'take-loot': case 'take-loot-gear': case 'claim-output': return 'uiWithdraw'
    default: return 'uiConfirm'
  }
}

/** Sounds follow the server's answer, never the click. What the world itself shows has no message and no sound here. */
export function useOutcomeCue(state: RequestProgress, onCue: OnlinePanelProps['onCue']) {
  const { phase, message } = state
  useEffect(() => {
    if (phase === 'done' && message) onCue?.(doneCue(state))
    if (phase === 'refused') onCue?.('uiReject')
    // A new callback is not a new outcome.
  }, [phase])
}

/** The state that an open panel shows. */
export function usePanel({ requests, onCue }: Pick<OnlinePanelProps, 'requests' | 'onCue'>): PanelState {
  const state = useSyncExternalStore(requests.subscribe, requests.state)
  useOutcomeCue(state, onCue)
  useEffect(() => () => requests.clear(), [requests])
  return state
}

const offerKinds = ['submit-transfer', 'review-transfer', 'confirm-transfer-death']

/** Whether the pod offer that this panel showed ended without this player's doing. */
export function useEndedOffer(proposalId: string | undefined, { phase, intent }: PanelState, requests: ShipRequests) {
  const [shown, setShown] = useState(proposalId)
  if (proposalId && proposalId !== shown) setShown(proposalId)
  // While a request is open or was refused, its own outcome tells what happened.
  const settled = intent?.kind === 'commit-transfer' || intent?.kind === 'review-transfer' && intent.decision === 'reject'
  const ended = !!shown && !proposalId && (phase === 'idle' || phase === 'done' && !settled)
  // What was said about the open offer is out of date now.
  useEffect(() => { if (ended && intent && offerKinds.includes(intent.kind)) requests.clear() }, [ended])
  return ended
}

const priorities: Readonly<Record<PanelState['phase'], FeedbackPriority>> =
  { idle: 'status', waiting: 'pending', unanswered: 'error', done: 'confirmation', refused: 'error' }

/** A lost connection matters more than the last outcome. */
export function PanelFeedback({ state: { phase, message, blocked, live } }: { state: PanelState }) {
  const settled = phase === 'idle' || phase === 'done' || phase === 'refused'
  return <StatusMessage label="Server feedback" priority={settled && blocked ? 'error' : priorities[phase]}>{settled && blocked || (phase === 'unanswered' && !live ? `Connection lost. ${message}` : message)}</StatusMessage>
}

/** After a reconnect an unanswered request is asked again by itself. */
export const RetryAction = ({ requests, state }: { requests: ShipRequests; state: PanelState }) =>
  state.phase === 'unanswered' && state.live ? <Button onClick={() => requests.retry()}>Ask the server again</Button> : null

/** Shown when the server no longer lists the equipment for this character. */
export function UnavailablePanel({ title, eyebrow, state, onClose }: { title: string; eyebrow: string; state: PanelState; onClose: () => void }) {
  return <div className="expedition-ui resource-container"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}>
    <p>{state.blocked ?? `${title} is out of reach. Step closer to use it.`}</p>
  </EquipmentDialog></div>
}
