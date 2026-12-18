import { useState } from 'react'
import * as q from './exact.ts'
import { discoveredJumpDirection, type JumpIntent } from './jumpDrive.ts'
import { type JumpNavigation, type NavigationFixture } from './jumpNavigation.ts'
import { DISTANCE_UNITS, jumpDistance, quoteJump, BASE_JUMP_PERCENT, type DistanceFields } from './jumpPricing.ts'
import { moduleFactor } from './moduleProgression.ts'
import './jumpDrivePanel.css'

const initialFields: DistanceFields = { years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0 }
const units = Object.keys(DISTANCE_UNITS) as (keyof DistanceFields)[]
const format = new Intl.NumberFormat('en', { maximumSignificantDigits: 6 })
const joules = (quanta: bigint) => `${format.format(Number(quanta) / 60)} J`

interface PanelProps {
  readonly state: JumpNavigation
  readonly fixture: NavigationFixture
  readonly actor: string
  readonly targetLabels?: ReadonlyMap<string, string>
  readonly submit: (intent: JumpIntent, tick: number) => void
  readonly cancel: (id: string) => void
}

export function JumpDrivePanel({ state, fixture, actor, targetLabels, submit, cancel }: PanelProps) {
  const [fields, setFields] = useState(initialFields)
  const [target, setTarget] = useState('')
  const [delay, setDelay] = useState(0)
  const [submitError, setSubmitError] = useState('')
  const { jump } = state
  const { environment } = fixture
  const pending = jump.pending
  const canOperate = actor === jump.ownerId && !!jump.drive && !jump.drive.commissioning
  let quote: ReturnType<typeof quoteJump> | undefined
  let amount = q.ZERO
  let error = ''
  try {
    amount = target ? discoveredJumpDirection(jump.position, target, environment.chart).lightSeconds : jumpDistance(fields)
    if (q.cmp(amount, q.ZERO) > 0) {
      const percent = jump.drive ? q.number(q.mul(q.ratio(BigInt(BASE_JUMP_PERCENT)), moduleFactor(environment.definition, jump.drive, 'n'))) : BASE_JUMP_PERCENT
      quote = quoteJump({ massKg: jump.massKg, speedMps: Math.hypot(...jump.velocity), percent, lightSeconds: amount, impulsePerJoule: 1 })
    }
  } catch (reason) { error = reason instanceof Error ? reason.message : 'Quote unavailable' }
  const deficit = quote ? quote.chargeQ - BigInt(jump.power.freeQ) : 0n
  const latest = state.lastResult
  if (pending) return <section className="jump-console" aria-labelledby="jump-drive-title">
    <h1 id="jump-drive-title">Spatial Jump Drive</h1>
    <div className="jump-staging" role="status">Quantum transition · Verifying destination</div>
    <p>{joules(BigInt(pending.chargeQ))} reserved</p>
    {actor === jump.ownerId && <button onClick={() => cancel(pending.id)}>Cancel jump</button>}
  </section>
  return <section className="jump-console" aria-labelledby="jump-drive-title">
    <h1 id="jump-drive-title">Spatial Jump Drive</h1>
    {!jump.drive && <p>Drive installation required.</p>}
    {jump.drive?.commissioning && <p>Upgrade commissioning in progress.</p>}
    <label>Discovered destination<select value={target} onChange={event => setTarget(event.currentTarget.value)}>
      <option value="">Current heading</option>
      {[...environment.chart.keys()].map(id => <option key={id} value={id}>{targetLabels?.get(id) ?? id}</option>)}
    </select></label>
    <fieldset disabled={!!target}>
      <legend>Light-travel distance</legend>
      {units.map(unit => <label key={unit}>{unit}<input aria-label={unit} type="number" min="0" step="any" value={Number.isFinite(fields[unit]) ? fields[unit] : ''}
        onChange={event => setFields({ ...fields, [unit]: event.currentTarget.value === '' ? 0 : event.currentTarget.valueAsNumber })} /></label>)}
    </fieldset>
    <dl><div><dt>Distance</dt><dd>{format.format(q.number(amount))} light-seconds</dd></div>
      <div><dt>Unreserved charge</dt><dd>{joules(BigInt(jump.power.freeQ))}</dd></div>
      {quote && <><div><dt>Estimated cost</dt><dd>{joules(quote.chargeQ)}</dd></div>
        <div><dt>Jump funding</dt><dd>{deficit > 0n ? `${joules(deficit)} short at current charge` : 'Currently sufficient for the jump'}</dd></div></>}
    </dl>
    {target && <p>Paid alignment and arrival clearance will be checked at execution.</p>}
    {!jump.enginesOff && <p>Jump unavailable — shut down propulsion engines</p>}
    <label>Schedule after (seconds)<input type="number" min="0" step="1" value={Number.isFinite(delay) ? delay : ''}
      onChange={event => setDelay(event.currentTarget.valueAsNumber)} /></label>
    <button disabled={!canOperate || !quote || !!error || !Number.isSafeInteger(delay) || delay < 0 || !jump.enginesOff || (!delay && deficit > 0n)} onClick={() => {
      try {
        submit(target ? { kind: 'discovered', targetId: target } : { kind: 'manual', lightSeconds: q.encode(amount) }, state.tick + Math.max(1, delay * 60))
        setSubmitError('')
      } catch (reason) { setSubmitError(reason instanceof Error ? reason.message : 'Jump could not be queued') }
    }}>{delay ? 'Schedule jump' : 'Begin jump'}</button>
    {(error || submitError) && <p role="alert">{error || submitError}</p>}
    {state.queue.length > 0 && <ul aria-label="Scheduled jumps">{state.queue.map(entry => <li key={entry.id}>
      {entry.intent.kind === 'discovered' ? targetLabels?.get(entry.intent.targetId) ?? entry.intent.targetId : 'Current heading'} <span>{entry.turn ? 'Aligning' : 'Queued'}</span>
      {actor === jump.ownerId && <button onClick={() => cancel(entry.id)}>Cancel jump</button>}</li>)}</ul>}
    {latest === 'arrived' ? <p role="status">Arrival committed.</p>
      : latest && <p role="status">Jump {latest === 'unsafe' ? 'rejected' : latest}.</p>}
  </section>
}
