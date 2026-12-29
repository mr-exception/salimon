import { useState } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { EnterIcon, LeaveIcon, MineralIcon, PersonIcon, PodIcon, ShieldIcon, StatusIcon, TransferIcon } from '../ui/icons.tsx'
import { Decision, Field, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import { ModuleCondition, ModuleService } from './ModuleService.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { clockTime, duration } from './time.ts'
import { PanelFeedback, RetryAction, useEndedOffer, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Stasis pod', eyebrow = 'Safe logout and recovery'
type PartProps = { readonly state: PanelState; readonly requests: ShipRequests }

/** Rest and log out in the pod, claim someone else's, keep it working, or give the one in the own Scout to another traveler.
 * What a character does with the pod is on the left, and the pod itself on the right. */
export function OnlinePodPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, scout, binding } = state
  if (!self || !scout) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const inside = scout.posture === 'in-pod', here = self.pod
  const pod = self.ship?.modules.pod
  return <div className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<PodIcon />} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn>
        {inside ? <Logout state={state} requests={requests} /> : <Access state={state} requests={requests} />}
        {!inside && here?.assigned && <Unassign podId={here.id} own={binding?.podId === here.id} state={state} requests={requests} />}
        {!inside && scout.owned && (here?.state === 'own' || here?.state === 'foreign') && <GiveAway podId={here.id} own={here.state === 'own'} state={state} requests={requests} />}
      </PanelColumn>
      <PanelColumn>
        <PodStatus state={state} inside={inside} />
        {!inside && pod && <ModuleService module="pod" view={pod} requests={requests} state={state} />}
      </PanelColumn>
    </PanelColumns>
  </EquipmentDialog></div>
}

const podStates = { own: 'Ready', foreign: 'Ready', occupied: 'Someone is inside', broken: 'Does not work' } as const

function PodStatus({ state: { self, binding }, inside }: { state: PanelState; inside: boolean }) {
  const here = self?.pod, pod = self?.ship?.modules.pod
  const own = inside ? !!binding?.podId : here?.state === 'own' || !!here && binding?.podId === here.id
  return <PanelSection title="Pod status" icon={<StatusIcon />}>
    {pod && <ModuleCondition view={pod} />}
    <PanelRows label="Pod readings">
      {(inside || here) && <PanelRow icon={<PodIcon />} name="State" value={inside ? 'You are inside' : podStates[here!.state]} />}
      {(inside || here) && <PanelRow icon={<PersonIcon />} name="Assignment" value={own ? 'Assigned to you' : inside ? 'Not assigned to you' : here!.assigned ? 'Assigned to someone else' : 'Assigned to nobody'} />}
      {pod && <PanelRow icon={<ShieldIcon />} name="Durability level" value={pod.levels.durability ?? 0} />}
      {self?.cargo && <PanelRow icon={<MineralIcon />} name={`Carried ${itemName('mineral')}`} value={self.cargo.items.mineral ?? 0} />}
    </PanelRows>
  </PanelSection>
}

function Access({ state, requests }: PartProps) {
  const { self, binding, closed } = state, here = self?.pod
  return <PanelSection title="Access" icon={<EnterIcon />}>
    {binding?.podId ? <p>You can only log out safely inside the pod that is assigned to you. Your character keeps everything and rests there.</p>
      : <StatusMessage priority="critical" announce={false}>No pod is assigned to you. If you leave the world without one, your character dies for good.</StatusMessage>}
    {here?.state === 'own' && <Button variant="mechanical" unavailable={!!closed} onClick={() => requests.send({ kind: 'interact', action: 'enter-pod', targetId: here.id }, 'You are in the pod.')}>Enter the pod</Button>}
    {here?.state === 'foreign' && <Claim podId={here.id} replaces={!!binding?.podId} state={state} requests={requests} />}
    {here?.state === 'occupied' && <p>Someone is inside this pod.</p>}
    {here?.state === 'broken' && <p>This pod does not work. {self?.ship?.modules.pod.status === 'broken' ? 'It is worn out. Repair it first.' : 'It has no energy or is worn out.'}</p>}
  </PanelSection>
}

/** Take over a pod by entering it. Core asks again before that kills a character asleep in it. */
function Claim({ podId, replaces, state: { answer, closed }, requests }: PartProps & { podId: string; replaces: boolean }) {
  const done = 'You are in the pod. It is yours now.'
  const confirmationId = answer?.kind === 'confirm-claim' && answer.podId === podId ? String(answer.confirmationId) : undefined
  if (confirmationId !== undefined) return <Decision warning="Another character sleeps in this pod while its player is away. If you take the pod, that character dies for good, and everything it carries stays here.">
    <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-claim', podId, confirmationId }, done)}>Take the pod and let the character die</Button>
    <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'cancel-claim', confirmationId }, 'You left the pod alone.')}>Leave the pod alone</Button>
  </Decision>
  return <>
    <p>This pod is not yours. If you enter it, it becomes yours{replaces && ', and you give up the one that you have now'}. Whoever had it loses it. The Scout stays with its owner.</p>
    <Button variant="mechanical" unavailable={!!closed} onClick={() => requests.send({ kind: 'interact', action: 'enter-pod', targetId: podId }, done)}>Enter and take this pod</Button>
  </>
}

/** End an assignment without taking the pod. Core asks again before that kills a character asleep in it. */
function Unassign({ podId, own, state: { answer, closed }, requests }: PartProps & { podId: string; own: boolean }) {
  const [asked, setAsked] = useState(false)
  const done = own ? 'You have no pod now.' : 'The pod belongs to nobody now.'
  const confirmationId = answer?.kind === 'confirm-unassign' && answer.podId === podId ? String(answer.confirmationId) : undefined
  return <PanelSection title="End the assignment" icon={<LeaveIcon />}>
    {confirmationId !== undefined ? <Decision key="sleeper" warning="A character sleeps in this pod while its player is away. If you end the assignment, that character dies for good, and everything it carries stays here.">
      <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-unassign', podId, confirmationId }, done)}>End it and let the character die</Button>
      <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'cancel-unassign', confirmationId }, 'You left the assignment alone.')}>Leave the assignment alone</Button>
    </Decision> : asked && own ? <Decision key="own" warning="Without a pod you cannot log out safely, and your character dies for good when it leaves the world.">
      <Button variant="danger" unavailable={!!closed} onClick={() => { setAsked(false); requests.send({ kind: 'unassign-pod', podId }, done) }}>Give up my pod</Button>
      <Button variant="secondary" onClick={() => setAsked(false)}>Keep my pod</Button>
    </Decision> : <>
      <p>{own ? 'You can give up this pod without taking another one. It stays here, and anyone can take it.'
        : 'You can end the assignment without taking the pod. Whoever has it then has no pod, cannot log out safely and dies for good when it leaves the world.'} The Scout stays with its owner.</p>
      <Button variant="danger" unavailable={!!closed} onClick={() => own ? setAsked(true) : requests.send({ kind: 'unassign-pod', podId }, done)}>{own ? 'Give up my pod…' : 'End the assignment'}</Button>
    </>}
  </PanelSection>
}

interface Estimate {
  readonly confirmationId: string
  /** `firstFailureTick` is null when the pod outlasts the forecast. */
  readonly warning: { readonly survivedTicks: number; readonly firstFailureTick: number | null; readonly cause: string | null; readonly lowReserve: boolean }
}

function Logout({ state: { answer, closed, binding }, requests }: PartProps) {
  const estimate = answer?.kind === 'confirm-logout' ? answer as unknown as Estimate : undefined
  if (!estimate) return <PanelSection title="Log out" icon={<LeaveIcon />}>
    {binding?.podId ? <p>You are in your pod. Walk to step out.</p>
      : <StatusMessage priority="critical">This pod is not yours any more. You cannot log out safely in it, and your character dies for good if it leaves the world. Walk to step out.</StatusMessage>}
    <Button variant="mechanical" unavailable={!!closed} onClick={() => requests.send({ kind: 'prepare-logout' }, 'Check the estimate before you log out.')}>Prepare to log out</Button>
  </PanelSection>
  const { confirmationId, warning: { survivedTicks, firstFailureTick, cause, lowReserve } } = estimate
  const lasts = duration(survivedTicks / 60), safe = firstFailureTick === null
  return <PanelSection title="Log out" icon={<LeaveIcon />}>
    <Decision priority={safe ? 'status' : 'critical'} warning={safe
      ? `The pod is expected to keep your character alive for at least ${lasts}.`
      : `The pod is expected to fail in about ${lasts}, because ${cause === 'wear' ? 'it wears out' : 'its power runs out'}. Your character dies then unless you return or someone helps first.`}
      detail={<>
        {lowReserve && <p>The energy reserve of the Scout runs low in that time.</p>}
        <p>This is an estimate. Everything that uses energy aboard can change it while you are away.</p>
      </>}>
      <Button variant={safe ? 'mechanical' : 'danger'} unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-logout', confirmationId }, '')}>Log out now</Button>
      <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'cancel-logout', confirmationId }, 'You stay in the world.')}>Stay in the world</Button>
    </Decision>
  </PanelSection>
}

/** Assign the pod of the own Scout to someone with a code. It need not be the owner's own pod. */
function GiveAway({ podId, own, state, requests }: PartProps & { podId: string; own: boolean }) {
  const [code, setCode] = useState('')
  const { self, closed } = state, open = self?.podOffer, offer = open?.podId === podId ? open : undefined
  const ended = useEndedOffer(offer?.proposalId, state, requests)
  const complete = /^[A-Za-z0-9]{8}$/.test(code)
  return <PanelSection title="Transfer to another traveler" icon={<TransferIcon />}>
    <p>The other traveler creates a transfer code and tells it to you. {own ? 'If they accept, this pod is no longer yours. Without a pod you cannot log out safely, and your character dies for good when it leaves the world.'
      : 'If they accept, the pod is theirs, and whoever has it now loses it. Your own pod does not change.'}</p>
    <form className="ui-row-actions" onSubmit={event => {
      event.preventDefault()
      if (complete) requests.send({ kind: 'submit-transfer', podId, code }, 'The offer was sent. The other traveler has to accept it.')
    }}>
      <Field label="Transfer code"><input value={code} maxLength={8} autoComplete="off" spellCheck={false} onChange={event => setCode(event.target.value.trim())} /></Field>
      <Button type="submit" variant="danger" unavailable={!!closed} disabledReason={complete ? undefined : 'A code has 8 letters and digits.'}>{own ? 'Offer my pod' : 'Offer this pod'}</Button>
    </form>
    {offer && <p>The offer is open until {clockTime(offer.expiresAt)}.</p>}
    <StatusMessage>{ended ? 'Your offer has ended, and the pod did not change hands. The code still works until it expires.' : ''}</StatusMessage>
    {offer?.confirm && <Decision warning="Another character sleeps in this pod while its player is away. It dies for good if you give the pod away.">
      <Button variant="danger" unavailable={!!closed} onClick={() => requests.send({ kind: 'confirm-transfer-death', proposalId: offer.proposalId, ...offer.confirm! },
        'You confirmed the death of the sleeping character. The other traveler can move in now.')}>Let the sleeping character die</Button>
    </Decision>}
  </PanelSection>
}
