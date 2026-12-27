import { useState } from 'react'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { ModuleService } from './ModuleService.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { clockTime, duration } from './time.ts'
import { PanelFeedback, RetryAction, useEndedOffer, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../equipmentUi.css'

const title = 'Stasis pod', eyebrow = 'Safe logout and recovery'

/** Rest and log out in the pod, claim someone else's, keep it working, or give the one in the own Scout to another traveler. */
export function OnlinePodPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, scout, binding, closed } = state
  if (!self || !scout) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const inside = scout.posture === 'in-pod', here = self.pod
  const pod = self.ship?.modules.pod
  return <div className="expedition-ui online-panel equipment-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    {inside ? <Logout state={state} requests={requests} /> : <section aria-label="Enter">
      <p>{binding?.podId ? 'You can only log out safely inside the pod that is assigned to you. Your character keeps everything and rests there.'
        : 'No pod is assigned to you. If you leave the world without one, your character dies for good.'}</p>
      {here?.state === 'own' && <Button unavailable={!!closed} onClick={() => requests.send({ kind: 'interact', action: 'enter-pod', targetId: here.id }, 'You are in the pod.')}>Enter the pod</Button>}
      {here?.state === 'foreign' && <Claim podId={here.id} replaces={!!binding?.podId} state={state} requests={requests} />}
      {here?.state === 'occupied' && <p>Someone is inside this pod.</p>}
      {here?.state === 'broken' && <p>This pod does not work. {pod?.status === 'broken' ? 'It is worn out. Repair it first.' : 'It has no energy or is worn out.'}</p>}
    </section>}
    {!inside && here?.assigned && <Unassign podId={here.id} own={binding?.podId === here.id} state={state} requests={requests} />}
    {!inside && pod && <ModuleService module="pod" view={pod} requests={requests} state={state} />}
    {!inside && scout.owned && (here?.state === 'own' || here?.state === 'foreign') && <GiveAway podId={here.id} own={here.state === 'own'} state={state} requests={requests} />}
  </EquipmentDialog></div>
}

/** Take over a pod by entering it. Core asks again before that kills a character asleep in it. */
function Claim({ podId, replaces, state: { answer, closed }, requests }: { podId: string; replaces: boolean; state: PanelState; requests: ShipRequests }) {
  const done = 'You are in the pod. It is yours now.'
  const confirmationId = answer?.kind === 'confirm-claim' && answer.podId === podId ? String(answer.confirmationId) : undefined
  if (confirmationId !== undefined) return <>
    <StatusMessage priority="critical">Another character sleeps in this pod while its player is away. If you take the pod, that character dies for good, and everything it carries stays here.</StatusMessage>
    <div className="gear-actions">
      <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-claim', podId, confirmationId }, done)}>Take the pod and let the character die</Button>
      <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'cancel-claim', confirmationId }, 'You left the pod alone.')}>Leave the pod alone</Button>
    </div>
  </>
  return <>
    <p>This pod is not yours. If you enter it, it becomes yours{replaces && ', and you give up the one that you have now'}. Whoever had it loses it. The Scout stays with its owner.</p>
    <Button unavailable={!!closed} onClick={() => requests.send({ kind: 'interact', action: 'enter-pod', targetId: podId }, done)}>Enter and take this pod</Button>
  </>
}

/** End an assignment without taking the pod. Core asks again before that kills a character asleep in it. */
function Unassign({ podId, own, state: { answer, closed }, requests }: { podId: string; own: boolean; state: PanelState; requests: ShipRequests }) {
  const [asked, setAsked] = useState(false)
  const done = own ? 'You have no pod now.' : 'The pod belongs to nobody now.'
  const confirmationId = answer?.kind === 'confirm-unassign' && answer.podId === podId ? String(answer.confirmationId) : undefined
  return <section className="module-service" aria-label="End the assignment">
    <h3>End the assignment</h3>
    {confirmationId !== undefined ? <>
      <StatusMessage priority="critical">A character sleeps in this pod while its player is away. If you end the assignment, that character dies for good, and everything it carries stays here.</StatusMessage>
      <div className="gear-actions">
        <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-unassign', podId, confirmationId }, done)}>End it and let the character die</Button>
        <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'cancel-unassign', confirmationId }, 'You left the assignment alone.')}>Leave the assignment alone</Button>
      </div>
    </> : asked && own ? <>
      <StatusMessage priority="critical">Without a pod you cannot log out safely, and your character dies for good when it leaves the world.</StatusMessage>
      <div className="gear-actions">
        <Button variant="danger" unavailable={!!closed} onClick={() => { setAsked(false); requests.send({ kind: 'unassign-pod', podId }, done) }}>Give up my pod</Button>
        <Button variant="secondary" onClick={() => setAsked(false)}>Keep my pod</Button>
      </div>
    </> : <>
      <p>{own ? 'You can give up this pod without taking another one. It stays here, and anyone can take it.'
        : 'You can end the assignment without taking the pod. Whoever has it then has no pod, cannot log out safely and dies for good when it leaves the world.'} The Scout stays with its owner.</p>
      <Button variant="danger" unavailable={!!closed} onClick={() => own ? setAsked(true) : requests.send({ kind: 'unassign-pod', podId }, done)}>{own ? 'Give up my pod…' : 'End the assignment'}</Button>
    </>}
  </section>
}

interface Estimate {
  readonly confirmationId: string
  /** `firstFailureTick` is null when the pod outlasts the forecast. */
  readonly warning: { readonly survivedTicks: number; readonly firstFailureTick: number | null; readonly cause: string | null; readonly lowReserve: boolean }
}

function Logout({ state: { answer, closed }, requests }: { state: PanelState; requests: ShipRequests }) {
  const estimate = answer?.kind === 'confirm-logout' ? answer as unknown as Estimate : undefined
  if (!estimate) return <section aria-label="Log out">
    <p>You are in your pod. Walk to step out.</p>
    <Button unavailable={!!closed} onClick={() => requests.send({ kind: 'prepare-logout' }, 'Check the estimate before you log out.')}>Prepare to log out</Button>
  </section>
  const { confirmationId, warning: { survivedTicks, firstFailureTick, cause, lowReserve } } = estimate
  const lasts = duration(survivedTicks / 60)
  return <section aria-label="Log out">
    <StatusMessage priority={firstFailureTick === null ? 'status' : 'critical'}>{firstFailureTick === null
      ? `The pod is expected to keep your character alive for at least ${lasts}.`
      : `The pod is expected to fail in about ${lasts}, because ${cause === 'wear' ? 'it wears out' : 'its power runs out'}. Your character dies then unless you return or someone helps first.`}</StatusMessage>
    {lowReserve && <p>The energy reserve of the Scout runs low in that time.</p>}
    <p>This is an estimate. Everything that uses energy aboard can change it while you are away.</p>
    <div className="gear-actions">
      <Button variant={firstFailureTick === null ? 'primary' : 'danger'} unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-logout', confirmationId }, '')}>Log out now</Button>
      <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'cancel-logout', confirmationId }, 'You stay in the world.')}>Stay in the world</Button>
    </div>
  </section>
}

/** Assign the pod of the own Scout to someone with a code. It need not be the owner's own pod. */
function GiveAway({ podId, own, state, requests }: { podId: string; own: boolean; state: PanelState; requests: ShipRequests }) {
  const [code, setCode] = useState('')
  const { self, closed } = state, open = self?.podOffer, offer = open?.podId === podId ? open : undefined
  const ended = useEndedOffer(offer?.proposalId, state, requests)
  const complete = /^[A-Za-z0-9]{8}$/.test(code)
  return <section className="module-service" aria-label="Give the pod away">
    <h3>Give the pod to another traveler</h3>
    <p>The other traveler creates a transfer code and tells it to you. {own ? 'If they accept, this pod is no longer yours. Without a pod you cannot log out safely, and your character dies for good when it leaves the world.'
      : 'If they accept, the pod is theirs, and whoever has it now loses it. Your own pod does not change.'}</p>
    <form className="module-service-row" onSubmit={event => {
      event.preventDefault()
      if (complete) requests.send({ kind: 'submit-transfer', podId, code }, 'The offer was sent. The other traveler has to accept it.')
    }}>
      <label>Transfer code<input value={code} maxLength={8} autoComplete="off" spellCheck={false} onChange={event => setCode(event.target.value.trim())} /></label>
      <Button type="submit" variant="danger" unavailable={!!closed} disabledReason={complete ? undefined : 'A code has 8 letters and digits.'}>{own ? 'Offer my pod' : 'Offer this pod'}</Button>
    </form>
    {offer && <p>The offer is open until {clockTime(offer.expiresAt)}.</p>}
    <StatusMessage>{ended ? 'Your offer has ended, and the pod did not change hands. The code still works until it expires.' : ''}</StatusMessage>
    {offer?.confirm && <>
      <StatusMessage priority="critical">Another character sleeps in this pod while its player is away. It dies for good if you give the pod away.</StatusMessage>
      <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-transfer-death', proposalId: offer.proposalId, ...offer.confirm! },
        'You confirmed the death of the sleeping character. The other traveler can move in now.')}>Let the sleeping character die</Button>
    </>}
  </section>
}
