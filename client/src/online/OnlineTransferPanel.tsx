import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { clockTime } from './time.ts'
import { PanelFeedback, RetryAction, useEndedOffer, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../equipmentUi.css'

const title = 'Stasis transfer', eyebrow = 'Move into the pod of another Scout'
const losses = 'Everything that your character carries and wears stays behind where it stands now, and anyone can take it.'

/** The traveler's side of a pod transfer. It works anywhere. The host needs to stand at the pod. */
export function OnlineTransferPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, binding, closed } = state
  const ended = useEndedOffer(self?.transferRequest?.proposalId, state, requests)
  if (!self) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const code = binding?.code
  return <div className="expedition-ui online-panel equipment-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    {self.transferRequest && <PodOffer request={self.transferRequest} state={state} requests={requests} />}
    <StatusMessage>{ended ? 'The offer has ended. You did not move. The owner can offer the pod again with the same code.' : ''}</StatusMessage>
    <section aria-label="Transfer code">
      <p>Create a code and tell it only to the owner of the Scout that you want to move to. The owner enters it at the pod. You decide at the end whether you move.</p>
      {code && <p className="transfer-code">Your code: <strong>{code.text}</strong><small>Valid until {clockTime(code.expiresAt)}. It is shown only here and works once.</small></p>}
      <div className="gear-actions">
        <Button variant={code ? 'secondary' : 'primary'} unavailable={!!closed}
          onClick={() => requests.send({ kind: 'issue-transfer-code' }, 'Your new code is ready. Earlier codes no longer work.')}>Create a {code && 'new '}code</Button>
        <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'revoke-transfer-code' }, 'No code of yours works now.')}>Cancel my code</Button>
      </div>
    </section>
  </EquipmentDialog></div>
}

function PodOffer({ request: { proposalId, expiresAt }, state: { answer, closed, binding }, requests }: {
  request: { readonly proposalId: string; readonly expiresAt: string }; state: PanelState; requests: ShipRequests
}) {
  const review = (decision: 'read' | 'approve' | 'reject', done: string) => requests.send({ kind: 'review-transfer', proposalId, decision }, done)
  const reject = <Button variant="secondary" unavailable={!!closed} onClick={() => review('reject', 'You rejected the offer.')}>Reject</Button>
  const approved = binding?.approvedId === proposalId
  const prompt = answer?.kind === 'prompt' && answer.proposalId === proposalId ? answer : undefined
  return <section className="module-service" aria-label="Offered pod">
    <h3>Someone offers you a pod</h3>
    <p>Answer before {clockTime(expiresAt)}.</p>
    {approved ? <>
      <StatusMessage priority="critical">{losses}</StatusMessage>
      <div className="gear-actions"><Button variant="danger" unavailable={!!closed}
        onClick={() => requests.send({ kind: 'commit-transfer', proposalId }, 'You moved. This pod is yours now.')}>Move now and leave everything behind</Button>{reject}</div>
    </> : prompt ? <>
      <p><strong>{String(prompt.hostName)}</strong> offers you the pod in <strong>{String(prompt.shipName)}</strong>. You give up your current pod and return there from now on.</p>
      <StatusMessage priority="critical">{losses}</StatusMessage>
      <div className="gear-actions"><Button unavailable={!!closed} onClick={() => review('approve', 'You accepted. Nothing has moved yet.')}>Accept the offer</Button>{reject}</div>
    </> : <div className="gear-actions"><Button unavailable={!!closed} onClick={() => review('read', 'Read the offer before you decide.')}>Read the offer</Button>{reject}</div>}
  </section>
}
