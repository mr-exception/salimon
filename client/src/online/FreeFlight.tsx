import type { FreeFlightFrame } from '../../../core/src/gameplay-network/protocol.ts'
import type { ReactNode } from 'react'
import type { Vec3 } from '../math.ts'
import { formatEnergy, formatSpeed } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { QueueIcon } from '../ui/icons.tsx'
import { Field, PanelSection } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import { momentAt } from './cockpitWorld.ts'
import { axisNames, describe, draftOf, emptyQueue, endText, heights, outdated, planOf, programOf, refusalText, seenFrom, span, startOf, type FreeDraft, type FreeKind, type FreePlan } from './freeFlight.ts'
import { meetable, MeetingTargets } from './MeetingTargets.tsx'
import type { PublishedWorld } from './worlds.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { clockTime, duration } from './time.ts'

/** What the pilot is preparing. It outlives a look at other programs. */
export interface FreeAim {
  readonly draft: FreeDraft
  setDraft(draft: FreeDraft): void
  /** The queue that the last forecast was made for. */
  readonly plannedFor: string | undefined
  setPlannedFor(queueRevision: string): void
}
interface Props {
  readonly state: PanelState
  readonly requests: ShipRequests
  readonly aim: FreeAim
}

/** Core's forecast for what the form shows now, and why it is out of date. */
export function currentPlan(state: PanelState, plannedFor: string | undefined): { readonly plan?: FreePlan; readonly old?: string } {
  const plan = planOf(state), { scout, self, clock } = state
  const old = plan && scout && clock ? outdated(plan, plannedFor, { tick: clock.tick, queue: self?.ship?.autopilot ?? emptyQueue, scout }) : undefined
  return old ? { old } : plan ? { plan } : {}
}

const contactsOf = ({ scout }: PanelState) => scout?.scanner?.contacts ?? []
/** The local time of a tick by Core's clock, not by the one of this computer. */
const atTick = ({ clock }: PanelState, tick: number) => clockTime(momentAt(clock!.epochS, (tick - clock!.tick) / 60))
function whenText(state: PanelState, tick: number) {
  const seconds = (tick - state.clock!.tick) / 60
  return `${atTick(state, tick)}, ${seconds > 0 ? `in ${span(seconds)}` : seconds > -1 ? 'now' : `${span(-seconds)} ago`}`
}

/** Core tells more of them, but the form should stay close. */
const shownOutcomes = 3

/** What flies now, what comes next, what the queue waits for and how the last programs ended. All of it is what Core reports. */
export function FlightQueue({ state, requests, onAgain }: Pick<Props, 'state' | 'requests'> & { onAgain: (draft: FreeDraft) => void }) {
  const { autopilot } = state.self!.ship!, { blocked } = state, contacts = contactsOf(state)
  if (!autopilot || !(autopilot.active || autopilot.queue.length || autopilot.outcomes.length)) return null
  const { active, queue, held, outcomes, revision: queueRevision } = autopilot
  return <PanelSection title="Flight queue" icon={<QueueIcon />} status={held && queue.length > 0 ? 'Waits for you' : `${queue.length} waiting`}>
    {active && <p><strong>Now:</strong> {describe(active.program, contacts)} · started {whenText(state, Number(active.startTick))} · {formatEnergy(active.usedJ)} used</p>}
    {held && queue.length > 0 && <><StatusMessage tone="caution">{`The queue waits for you. ${refusalText(held, contacts)}`}</StatusMessage>
      <Button unavailable={!!blocked} disabledReason={active && 'A program is still running.'} onClick={() => requests.send({ kind: 'resume-queue', queueRevision }, 'The queue goes on.')}>Let the queue go on</Button></>}
    {queue.length > 0 ? <>
      <ol className="cockpit-list" aria-label="Queued programs">{queue.map(({ id, program, startTick }, place) => <li key={id}>
        <span>{place === 0 && <strong>Next: </strong>}{describe(program, contacts)}{startTick !== undefined ? ` · not before ${whenText(state, Number(startTick))}` : place || active ? ' · right after the one before' : ''}</span>
        <Button variant="secondary" unavailable={!!blocked} aria-label={`Remove: ${describe(program, contacts)}`} onClick={() => requests.send({ kind: 'drop-queued', programId: id, queueRevision }, 'The program was removed.')}>Remove</Button>
      </li>)}</ol>
      {queue.length > 1 && <Button variant="secondary" unavailable={!!blocked} onClick={() => requests.send({ kind: 'drop-queued', queueRevision }, 'The queue is empty.')}>Empty the queue</Button>}
      <p>Queued programs start by themselves, also while you are away.</p>
    </> : <p>Nothing is queued.</p>}
    {outcomes.length > 0 && <ul className="cockpit-list" aria-label="Last programs" aria-live="polite">{outcomes.slice(-shownOutcomes).reverse().map(({ id, program, why, startTick, endTick, usedJ }) => <li key={id + endTick}>
      <span>{endText(why)} · {describe(program, contacts)}{why !== 'done' && ' was left'} · {span((Number(endTick) - Number(startTick)) / 60)} until {atTick(state, Number(endTick))} · {formatEnergy(usedJ)}</span>
      {why !== 'done' && <Button variant="secondary" aria-label={`Prepare again: ${describe(program, contacts)}`} onClick={() => onAgain(draftOf(program))}>Prepare again</Button>}
    </li>)}</ul>}
  </PanelSection>
}

const kinds = [['orient', 'Turn'], ['burn', 'Burn'], ['coast', 'Coast'], ['velocity', 'Reach a velocity'], ['match', 'Brake or match'], ['capture', 'Return to orbit']] as const satisfies readonly (readonly [FreeKind, string])[]
const frames = [['orbit', 'Orbit'], ['planet', 'Planet'], ['target', 'Ship or station']] as const satisfies readonly (readonly [FreeFlightFrame['kind'], string])[]
const frameHelp: Readonly<Record<FreeFlightFrame['kind'], string>> = {
  orbit: 'Ahead is the way around the planet, and Up points away from it. Speeds are relative to a round orbit at this height.',
  planet: 'The axes of the map, fixed to the planet. Speeds are relative to its centre.',
  target: 'Seen from your Scout towards the target. Speeds are relative to it.',
}
const starts = [['now', 'Now'], ['next', 'After the queue'], ['later', 'At a time']] as const
const unit = (axis: number, sign: number) => [0, 1, 2].map(at => at === axis ? String(sign) : '0') as unknown as FreeDraft['direction']

function Choices<T extends string>({ label, choices, chosen, onChoice }: { label: string; choices: readonly (readonly [T, string])[]; chosen: T; onChoice: (choice: T) => void }) {
  return <div role="group" aria-label={label}><p>{label}</p><div className="cockpit-choices">{choices.map(([choice, name]) =>
    <Button key={choice} variant="secondary" active={choice === chosen} onClick={() => onChoice(choice)}>{name}</Button>)}</div></div>
}
const Entry = ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) =>
  <Field label={label}><input value={value} inputMode="decimal" autoComplete="off" maxLength={14} onChange={event => onChange(event.target.value)} /></Field>

/** Prepare one program, ask Core what it would do, and only then start or queue it. */
export function FreePrograms({ state, requests, aim: { draft, setDraft, plannedFor, setPlannedFor } }: Props) {
  const { scout, clock, blocked, self } = state, { flight } = scout!, ship = self!.ship!
  const { autopilot = emptyQueue } = ship, { queue, revision: queueRevision } = autopilot
  const targets = meetable(scout!), change = (part: Partial<FreeDraft>) => setDraft({ ...draft, ...part })
  if (!flight || !clock) return null
  const program = programOf(draft, targets), start = startOf(draft, clock.tick, autopilot)
  const problem = typeof program === 'string' ? program : typeof start === 'string' ? start : undefined
  const framed = draft.kind === 'orient' || draft.kind === 'velocity' || draft.kind === 'match'
  const target = draft.frame === 'target' ? targets.find(({ id }) => id === draft.targetId) : undefined
  const { plan, old } = currentPlan(state, plannedFor), contacts = contactsOf(state)
  return <section aria-label="Free flight" className="free-flight">
    <Choices label="Program" choices={kinds} chosen={draft.kind} onChoice={kind => change({ kind })} />
    {framed && <>
      <Choices label="Seen from" choices={frames} chosen={draft.frame} onChoice={frame => change({ frame })} />
      <p className="online-cockpit__help">{frameHelp[draft.frame]}</p>
      {draft.frame === 'target' && <MeetingTargets label="Target" scout={scout!} chosen={target?.id} onChoice={targetId => change({ targetId })} />}
    </>}
    {draft.kind === 'orient' && <Vector label="Point the bow" kind={draft.frame} value={draft.direction} onChange={direction => change({ direction })}>
      <div className="cockpit-choices">{axisNames[draft.frame].flatMap((names, axis) => names.map((name, side) => {
        const direction = unit(axis, side ? -1 : 1)
        return <Button key={name} variant="secondary" active={direction.join() === draft.direction.join()} onClick={() => change({ direction })}>{name}</Button>
      }))}</div></Vector>}
    {draft.kind === 'velocity' && <Vector label="Velocity in m/s" kind={draft.frame} value={draft.velocityMps} onChange={velocityMps => change({ velocityMps })} />}
    {draft.kind === 'match' && <p>{draft.frame === 'orbit' ? 'The Scout ends in a round orbit at its height.' : draft.frame === 'target' ? 'The Scout ends with the velocity of the target, and keeps its distance.'
      : 'Standing still above the planet would be a fall, so the server refuses it from any orbit.'}</p>}
    {draft.kind === 'burn' && <>
      <Choices label="Thrust" choices={[['ahead', 'Ahead'], ['reverse', 'Reverse']]} chosen={draft.mode} onChoice={mode => change({ mode })} />
      <div className="cockpit-fields"><Entry label="Thrust %" value={draft.percent} onChange={percent => change({ percent })} />
        {draft.timed && <Entry label="Seconds" value={draft.burnS} onChange={burnS => change({ burnS })} />}</div>
      <Choices label="How long" choices={[['timed', 'For a time'], ['on', 'Until I stop it']]} chosen={draft.timed ? 'timed' : 'on'} onChoice={choice => change({ timed: choice === 'timed' })} />
      <p className="online-cockpit__help">The engines push along the hull, so turn the bow first. A burn ends by itself after an hour or at the limits of free flight.</p>
    </>}
    {draft.kind === 'coast' && <div className="cockpit-fields"><Entry label="Minutes" value={draft.coastMin} onChange={coastMin => change({ coastMin })} /></div>}
    {draft.kind === 'capture' && <p>The Scout returns to the round default orbit. From there it can land or meet someone.</p>}
    <Present world={scout!.world} flight={flight} kind={framed ? draft.frame : 'orbit'} target={target} />
    <Choices label="Start" choices={starts} chosen={draft.start} onChoice={start => change({ start })} />
    {draft.start === 'later' && <><div className="cockpit-fields"><Entry label="Minutes from now" value={draft.startMin} onChange={startMin => change({ startMin })} /></div>
      {typeof start !== 'string' && <p>{`Not before ${atTick(state, Number(start.when))}.`}</p>}</>}
    <Button variant={plan ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={problem} onClick={() => {
      if (typeof program === 'string' || typeof start === 'string') return
      setPlannedFor(queueRevision)
      requests.send({ kind: 'forecast-free', program, ...start }, 'The program is planned. Nothing has started yet.')
    }}>Plan the program</Button>
    {old && <StatusMessage tone="caution">{`The forecast is out of date, because ${old}. Plan it again.`}</StatusMessage>}
    {plan && <Forecast plan={plan} state={state} title={describe(plan.program, contacts)}>
      {plan.when === undefined
        ? <Button variant="mechanical" unavailable={!!blocked} onClick={() => requests.send({ kind: 'start-free', program: plan.program, shipRevision: ship.revision }, 'The program has started.')}>Start it now</Button>
        : <Button variant="mechanical" unavailable={!!blocked} onClick={() => requests.send({ kind: 'queue-free', program: plan.program, start: plan.when!, queueRevision }, queue.length || autopilot.active ? 'The program waits in the queue.' : 'The program is queued.')}>Put it in the queue</Button>}
    </Forecast>}
  </section>
}

function Vector({ label, kind, value, onChange, children }: { label: string; kind: FreeFlightFrame['kind']; value: FreeDraft['direction']; onChange: (value: FreeDraft['direction']) => void; children?: ReactNode }) {
  return <div role="group" aria-label={label}><p>{label}</p>{children}
    <div className="cockpit-fields cockpit-fields--three">{axisNames[kind].map(([name], axis) =>
      <Entry key={name} label={name} value={value[axis]!} onChange={text => onChange(value.map((old, at) => at === axis ? text : old) as unknown as FreeDraft['direction'])} />)}</div>
  </div>
}

const signed = (value: number, text: string) => value < 0 ? '−' + text.replace('-', '') : text
/** What the last report says, along the same axes. */
function Present({ world: { planet }, flight, kind, target }: { world: PublishedWorld; flight: Parameters<typeof seenFrom>[1]; kind: FreeFlightFrame['kind']; target: Parameters<typeof seenFrom>[2] }) {
  const now = seenFrom(kind, flight, target, planet)
  if (!now) return null
  const row = (vector: Vec3, text: (value: number) => string) => axisNames[kind].map(([name], axis) => `${name} ${signed(vector[axis]!, text(vector[axis]!))}`).join(' · ')
  return <dl className="flight-plan" aria-label="Now">
    <div><dt>Velocity now</dt><dd>{row(now.velocityMps, value => formatSpeed(Math.round(value * 10) / 10))}</dd></div>
    <div><dt>The bow points</dt><dd>{row(now.bow, value => (Math.round(value * 100) / 100 || 0).toFixed(2))}</dd></div>
  </dl>
}

function Forecast({ plan: { when, forecast }, state, title, children }: { plan: FreePlan; state: PanelState; title: string; children: ReactNode }) {
  const { startTick, seconds, energyJ, reserveJ, returnJ, freeJ, thrusterWear, ended, path, lap } = forecast, { planet } = state.scout!.world, start = Number(startTick)
  return <section aria-label="Planned program" className="cockpit-forecast">
    <h4>{title}</h4>
    <dl className="flight-plan">
      <div><dt>Start</dt><dd>{when === undefined ? 'As soon as you start it' : whenText(state, start)}</dd></div>
      <div><dt>Duration</dt><dd>{span(seconds)}</dd></div>
      <div><dt>Expected energy</dt><dd>{formatEnergy(energyJ)}</dd></div>
      <div><dt>Set aside with margin</dt><dd>{formatEnergy(reserveJ)} of {formatEnergy(freeJ)} free</dd></div>
      <div><dt>Kept for the way back</dt><dd>{formatEnergy(returnJ)}</dd></div>
      <div><dt>Thruster wear</dt><dd>{Math.ceil(thrusterWear)} points</dd></div>
      <div><dt>Height on the way</dt><dd>{heights(path, planet)}</dd></div>
      <div><dt>Height during the lap after it</dt><dd>{heights(lap, planet)}</dd></div>
    </dl>
    {ended === 'limits' && <StatusMessage priority="status">{`It stops early, at the limits of free flight, after ${duration(seconds)}. Then the rest of the queue waits for you.`}</StatusMessage>}
    <p>This is what the server expects now. It checks everything again when the program starts.</p>
    {children}
  </section>
}
