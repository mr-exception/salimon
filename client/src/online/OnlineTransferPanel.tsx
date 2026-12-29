import { useEffect, useRef, useState } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { ClockIcon, KeyIcon, PersonIcon, PodIcon, StatusIcon, TransferIcon } from '../ui/icons.tsx'
import { Decision, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { momentAt } from './cockpitWorld.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { clockTime, duration } from './time.ts'
import { PanelFeedback, RetryAction, useEndedOffer, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Stasis transfer', eyebrow = 'Move into the pod of another Scout'
const losses = 'Everything that your character carries and wears stays behind where it stands now, and anyone can take it.'
type PartProps = { readonly state: PanelState; readonly requests: ShipRequests }

/** The traveler's side of a pod transfer. It works anywhere. The host needs to stand at the pod.
 * The own code is on the left, and the pod that someone offers for it on the right. */
export function OnlineTransferPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const request = state.self?.transferRequest
  const ended = useEndedOffer(request?.proposalId, state, requests)
  if (!state.self) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  return <div className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<TransferIcon />} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn><OwnCode state={state} requests={requests} /></PanelColumn>
      <PanelColumn>
        {request ? <PodOffer key={request.proposalId} request={request} state={state} requests={requests} />
          : <PanelSection title="Pod offer" icon={<PodIcon />} status="No open offer">
            <StatusMessage>{ended ? 'The offer has ended. You did not move. The owner can offer the pod again while your code works.' : ''}</StatusMessage>
            <p>An offer appears here when the owner of a Scout enters your code at the pod. You read it first, and nothing moves before you confirm it.</p>
          </PanelSection>}
      </PanelColumn>
    </PanelColumns>
  </EquipmentDialog></div>
}

function OwnCode({ state: { self, binding, clock, closed }, requests }: PartProps) {
  const code = binding?.code
  // Core's time decides. The clock of the computer can be wrong.
  const leftS = code && clock ? (Date.parse(code.expiresAt) - Date.parse(momentAt(clock.epochS))) / 1000 : undefined
  const expired = leftS !== undefined && leftS <= 0
  return <PanelSection title="Your transfer code" icon={<KeyIcon />} status={code ? expired ? 'Expired' : 'Active' : 'No code shown'}>
    <p>Tell the code only to the owner of the Scout that you want to move to. The owner enters it at the pod.</p>
    {code && !expired && <>
      <p className="transfer-code">Your code: <strong>{code.text}</strong></p>
      <PanelRows label="Code validity"><PanelRow icon={<ClockIcon />} name={`Valid until ${clockTime(code.expiresAt)}`} detail="It is shown only here and works for one move."
        value={leftS !== undefined && `${duration(leftS)} left`} /></PanelRows>
    </>}
    {expired && <StatusMessage>{`Your code expired at ${clockTime(code!.expiresAt)}. Create a new one to get an offer.`}</StatusMessage>}
    {!code && <p>A code works for one hour. One that you created before you loaded this page again is not shown any more, but it still works until it expires or you cancel it.</p>}
    {self?.transferRequest && <p>A new code or cancelling the code also ends the open offer.</p>}
    <div className="ui-row-actions">
      <Button variant={code && !expired ? 'secondary' : 'primary'} unavailable={!!closed}
        onClick={() => requests.send({ kind: 'issue-transfer-code' }, 'Your new code is ready. Earlier codes no longer work.')}>Create a {code && 'new '}code</Button>
      <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'revoke-transfer-code' }, 'No code of yours works now.')}>Cancel my code</Button>
    </div>
  </PanelSection>
}

function PodOffer({ request: { proposalId, expiresAt }, state: { answer, closed, binding }, requests }: PartProps & {
  request: { readonly proposalId: string; readonly expiresAt: string }
}) {
  // The next answer replaces the one with the names, and the last step still has to say whose pod it is.
  const [terms, setTerms] = useState<{ readonly host: string; readonly ship: string }>()
  if (!terms && answer?.kind === 'prompt' && answer.proposalId === proposalId) setTerms({ host: String(answer.hostName), ship: String(answer.shipName) })
  // An offer lasts a minute. In a narrow window it would arrive below the code, out of sight.
  const section = useRef<HTMLDivElement>(null)
  useEffect(() => { section.current!.scrollIntoView({ block: 'nearest' }) }, [])
  const approved = binding?.approvedId === proposalId
  const review = (decision: 'read' | 'approve' | 'reject', done: string) => requests.send({ kind: 'review-transfer', proposalId, decision }, done)
  const read = (name: string) => <Button variant={approved ? 'secondary' : 'primary'} unavailable={!!closed} onClick={() => review('read', approved ? 'This is the offer that you accepted.' : 'Read the offer before you decide.')}>{name}</Button>
  const reject = <Button variant="secondary" unavailable={!!closed} onClick={() => review('reject', 'You rejected the offer.')}>Reject</Button>
  return <div ref={section}><PanelSection title="Pod offer" icon={<PodIcon />} status={approved ? 'Accepted, not moved yet' : 'Waiting for your answer'}>
    <PanelRows label="Offer">
      {terms && <PanelRow icon={<PersonIcon />} name="Offered by" value={terms.host} />}
      {terms && <PanelRow icon={<PodIcon />} name="Pod in" value={terms.ship} />}
      <PanelRow icon={<ClockIcon />} name={approved ? 'Move before' : 'Answer before'} value={clockTime(expiresAt)} />
      <PanelRow icon={<StatusIcon />} name="Your current pod" value={binding?.podId ? 'You give it up' : 'You have none'} />
    </PanelRows>
    <p>{!terms && 'Someone offers you a pod. '}If you move, you return to that pod from now on. Every Scout stays with its owner.</p>
    {approved ? <>
      {!terms && <div className="ui-row-actions">{read('Read the offer again')}</div>}
      <Decision key="move" warning={losses} detail={<p>You cannot undo the move.</p>}>
        <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'commit-transfer', proposalId }, 'You moved. This pod is yours now.')}>Move now and leave everything behind</Button>{reject}
      </Decision>
    </> : terms ? <Decision key="accept" warning={losses} detail={<p>Nothing moves yet when you accept. You confirm the move in the next step.</p>}>
      <Button unavailable={!!closed} onClick={() => review('approve', 'You accepted. Nothing has moved yet.')}>Accept the offer</Button>{reject}
    </Decision> : <div className="ui-row-actions">{read('Read the offer')}{reject}</div>}
  </PanelSection></div>
}
