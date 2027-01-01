import { useEffect, useMemo, useRef, useState } from 'react'
import type { FlightProgramKind, FlightStatus, LandingSite, ShipView } from '../../../core/src/gameplay-network/protocol.ts'
import type { Vec3 } from '../math.ts'
import { formatDistance, formatEnergy, formatSpeed } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { CockpitIcon, DockIcon, FlightPlanIcon, StatusIcon, TurnIcon, UpgradeIcon } from '../ui/icons.tsx'
import { cockpitText } from '../ui/interfaceText.ts'
import { PanelColumn, PanelColumns, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { currentPlan, FlightQueue, FreePrograms, type FreeAim } from './FreeFlight.tsx'
import { freshDraft, plannedPaths, startsNow, type FreeDraft } from './freeFlight.ts'
import { LandingSites } from './LandingSites.tsx'
import { choiceAt, coordinatesOf, directionAt, noChoice, siteOf, type SiteChoice } from './landingSite.ts'
import { meetable, MeetingTargets } from './MeetingTargets.tsx'
import { ModuleCondition, ModuleService } from './ModuleService.tsx'
import { loadViewport, OnlineCockpitView } from './OnlineCockpitView.tsx'
import type { PanelState } from './shipRequests.ts'
import { StabilizerControls } from './StabilizerControls.tsx'
import { duration } from './time.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import { besideScout, type AboardScout, type OnlineFlight } from './world.ts'
import { report } from '../clientLog.ts'

const title = 'Scout cockpit', eyebrow = 'Scout / Programmed flight'
const programNames = { takeoff: 'takeoff', landing: 'landing', meeting: 'meeting', docking: 'docking', undocking: 'undocking', steadying: 'steadying' } as const satisfies Record<FlightProgramKind, string>
const situations = {
  takeoff: 'Taking off into orbit', orbit: 'In orbit', landing: 'On its way to a landing',
  meeting: 'On its way to another Scout or a wreck', holding: 'Waiting 50 m behind another Scout', docking: 'Docking with another Scout', docked: 'Docked with another Scout', undocking: 'Backing away from another Scout', settling: 'Returning to a round orbit', steadying: 'Stopping its turn',
  orient: 'Turning to a new direction', burn: 'Burning', coast: 'Coasting until its next program', velocity: 'Changing its velocity', capture: 'Returning to the default orbit',
  drifting: 'Drifting without thrust', down: 'Down away from its site',
} as const satisfies Record<FlightStatus, string>

const atStation: Readonly<Partial<Record<FlightStatus, string>>> = {
  meeting: 'On its way to the station', holding: 'Waiting 50 m from the station', docking: 'Docking with the station', docked: 'Docked with the station', undocking: 'Backing away from the station',
}
const atWreck: Readonly<Partial<Record<FlightStatus, string>>> = {
  holding: 'Waiting 50 m behind a wreck', docking: 'Docking with a wreck', docked: 'Docked with a wreck', undocking: 'Backing away from a wreck',
}
const situationOf = ({ status, port }: OnlineFlight, wreck: boolean | undefined) => port !== undefined && atStation[status] || wreck && atWreck[status] || situations[status]
const degreesPerS = (spin: Vec3) => (Math.hypot(...spin) * 180 / Math.PI).toLocaleString('en', { maximumFractionDigits: 2 })

const programmed = (flight: OnlineFlight | undefined) => !!flight && !['orbit', 'docked', 'drifting', 'down'].includes(flight.status)

/** What stopping a program does, where the ship does not simply drift on. */
const stopped: Readonly<Partial<Record<FlightStatus, string>>> = { meeting: 'The Scout returns to a round orbit.', docking: 'The Scout backs off to its waiting place.' }

/** Only what Core reports about a ship that is away from its site. */
export function OnlineFlightStatus({ scout, flight, held }: { scout: AboardScout; flight: OnlineFlight; held?: boolean }) {
  return <p className="ui-context flight-status">{situationOf(flight, besideScout(scout)?.wreck)} · Altitude {formatDistance(flight.altitudeM)} · Speed {formatSpeed(flight.speedMps)}{flight.spin && ` · Turning ${degreesPerS(flight.spin)}° each second`}{held && ' · The flight queue waits for you'}</p>
}

/** What Core last reported about the flight, the energy and the thrusters. */
function Telemetry({ scout, ship, className }: { scout: AboardScout; ship: ShipView; className: string }) {
  const { flight } = scout, { thruster } = ship.modules
  return <dl className={`${className} flight-status`}>
    <div className="flight-state"><dt>State</dt><dd>{flight ? situationOf(flight, besideScout(scout)?.wreck) : `Landed, entry door ${scout.closed ? 'closed' : 'open'}`}</dd></div>
    {flight && <>
      <div><dt>Altitude</dt><dd>{formatDistance(flight.altitudeM)}</dd></div>
      <div><dt>Speed</dt><dd>{formatSpeed(flight.speedMps)}</dd></div>
      {flight.spin && <div><dt>Turning</dt><dd>{degreesPerS(flight.spin)}° each second</dd></div>}
    </>}
    <div><dt>Energy reserve</dt><dd>{formatEnergy(ship.chargeJ)} / {formatEnergy(ship.capacityJ)}</dd></div>
    <div><dt>Thrusters</dt><dd>{thruster.condition} / {thruster.maximum}{thruster.status === 'broken' && ', worn out'}</dd></div>
    {ship.autopilot?.held && ship.autopilot.queue.length > 0 && <div><dt>Flight queue</dt><dd>Waits for you</dd></div>}
  </dl>
}

type Forecast = Readonly<Record<'seconds' | 'energyJ' | 'reserveJ' | 'thrusterWear' | 'freeJ', number>> & {
  readonly program: FlightProgramKind; readonly site?: LandingSite; readonly targetId?: string; readonly touchdownMps?: number
}
const forecastOf = (answer: PanelState['answer']) => answer?.kind === 'flight-forecast' ? answer as unknown as Forecast : undefined

/** From orbit the pilot lands, meets another ship or the station, or flies freely. */
type Goal = 'landing' | 'meeting' | 'free'
/** Which program can start from here. */
function nextProgram(flight: OnlineFlight | undefined, goal: Goal): FlightProgramKind | undefined {
  if (!flight) return 'takeoff'
  return flight.status === 'orbit' ? flight.spin ? 'steadying' : goal === 'free' ? undefined : goal : flight.status === 'holding' ? 'docking' : flight.status === 'docked' ? 'undocking' : undefined
}
const goals = (station: boolean) => [['landing', 'Land'], ['meeting', station ? 'Meet a ship or the station' : 'Meet a ship'], ['free', 'Fly freely']] as const
const freely: readonly FlightStatus[] = ['orient', 'burn', 'coast', 'velocity', 'capture']

export function OnlineCockpitPanel({ requests, chart, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, clock, scout, blocked, closed, live, phase } = state, ship = self?.ship
  const seated = scout?.posture === 'seated', powered = !!ship && ship.chargeJ > 0
  // Sitting down opens the view, and so does using the cockpit again. Returning power alone does not.
  const [looking, setLooking] = useState(seated && powered)
  const sat = useRef(seated)
  useEffect(() => {
    if (seated && !sat.current && powered) setLooking(true)
    sat.current = seated
  }, [seated, powered])
  const viewing = looking && seated && powered
  const [choice, setChoice] = useState(noChoice)
  // A plan and its message belong to one site.
  const choose = (next: SiteChoice) => { requests.clear(); setChoice(next) }
  const [goal, setGoal] = useState<Goal>('landing')
  const [targetId, setTarget] = useState<string>()
  const [draft, setDraft] = useState(freshDraft), [plannedFor, setPlannedFor] = useState<string>()
  // A forecast belongs to exactly what the form says.
  const free: FreeAim = { draft, setDraft(next) { requests.clear(); setDraft(next) }, plannedFor, setPlannedFor }
  const { plan } = currentPlan(state, plannedFor), forecast = plan?.forecast
  const planned = useMemo(() => forecast && plannedPaths(forecast), [forecast])
  const aim = { goal, targetId, setGoal(next: Goal) { requests.clear(); setGoal(next) }, setTarget(next: string) { requests.clear(); setTarget(next) } }
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    // The view ends with its power or its pilot. The world shows why.
    if (looking && live && !(seated && powered)) onClose()
  }, [looking, live, seated, powered, onClose])
  useEffect(() => {
    if (!leaving) return
    // A request that is on its way ends first. Without an answer or a connection the pilot stays in the chair.
    if (live && phase === 'waiting') return
    if (!closed && ship) requests.send({ kind: 'interact', action: 'stand', targetId: ship.id + ':cockpit' }, 'You left the pilot chair.')
    onClose()
  }, [leaving, live, phase, closed, ship, requests, onClose])
  // The view is large. It starts to load while the pilot is still on the way.
  useEffect(() => { if (powered && scout?.owned) loadViewport().catch((error: unknown) => report('warn', '3D view did not load', {}, error)) }, [powered, scout?.owned])

  if (!self || !ship || !scout || !clock) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { flight } = scout, { thruster } = ship.modules
  const beside = scout.beside?.find(({ id }) => id === ship.stabilizers.beside?.shipId), spinBeside = beside?.flight?.spin
  const docking = ship.docking === 'allowed'
  const consent = <PanelSection title="Docking" icon={<DockIcon />} status={docking ? 'Allowed' : 'Refused'}>
    <p>{docking ? 'Other Scouts may dock with yours.' : 'Other Scouts may not dock with yours.'}</p>
    <Button variant="secondary" unavailable={!!closed} onClick={() => requests.send({ kind: 'interact', action: docking ? 'refuse-docking' : 'allow-docking', targetId: ship.id + ':cockpit' },
      docking ? 'Nobody may dock now.' : 'Another Scout that waits beside yours may dock now.')}>{docking ? 'Refuse docking' : 'Allow docking'}</Button>
  </PanelSection>
  const programs = seated && <Programs state={state} flight={flight} requests={requests} choice={choice} onChoice={choose} aim={aim} free={free} />
  const neighbours = seated && <>{consent}<StabilizerControls ship={ship} wreck={!!beside?.wreck} turning={spinBeside && degreesPerS(spinBeside)} requests={requests} state={state} /></>
  const place = choice.kind === 'place' ? coordinatesOf(choice) : undefined
  const picking = choice.kind === 'place' && nextProgram(flight, goal) === 'landing'
    ? { direction: place && directionAt(place), choose: (direction: Vec3) => choose(choiceAt(direction)) } : undefined
  const parts = { feedback: <PanelFeedback state={state} />, actions: <RetryAction requests={requests} state={state} /> }
  return <div className="expedition-ui online-panel cockpit">{viewing
    ? <OnlineCockpitView title={title} eyebrow={eyebrow} scout={scout} clock={clock} telemetry={<Telemetry scout={scout} ship={ship} className="cockpit-readings" />} programs={<>{programs}{neighbours}</>} picking={picking} planned={planned} chart={chart} state={state} requests={requests} {...parts} onExit={() => setLeaving(true)} />
    : <EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<CockpitIcon />} onDismiss={onClose} {...parts}>
      <PanelColumns>
        <PanelColumn>
          <PanelSection title="Flight state" icon={<StatusIcon />}>
            <Telemetry scout={scout} ship={ship} className="flight-plan" />
            {!scout.owned ? <p>Only the owner of this Scout can fly it.</p>
              : !seated ? <Button variant="mechanical" unavailable={!!blocked} disabledReason={powered ? undefined : 'The Scout has no energy.'}
                onClick={() => requests.send({ kind: 'interact', action: 'sit', targetId: ship.id + ':cockpit' }, 'You are in the pilot chair.')}>Take the pilot chair</Button>
              : <div className="ui-row-actions">
                <Button disabledReason={powered ? undefined : 'The Scout has no energy.'} onClick={() => setLooking(true)}>{cockpitText.open}</Button>
                <Button variant="secondary" unavailable={!!closed} onClick={() => setLeaving(true)}>{cockpitText.leave}</Button>
              </div>}
          </PanelSection>
          {neighbours}
        </PanelColumn>
        <PanelColumn>
          {programs || <>
            <PanelSection title="Thrusters" icon={<UpgradeIcon />}>
              <ModuleCondition view={thruster} />
              {programmed(flight) && <p>The thrusters are in use. They can be repaired after the flight program ends.</p>}
            </PanelSection>
            {!programmed(flight) && <ModuleService module="thruster" view={thruster} requests={requests} state={state} upgradeDenial={flight && 'The thrusters are needed until the Scout has landed.'} />}
          </>}
        </PanelColumn>
      </PanelColumns>
    </EquipmentDialog>}
  </div>
}

function Programs({ state, flight, requests, choice, onChoice, aim: { goal, targetId, setGoal, setTarget }, free }: {
  state: PanelState; flight: OnlineFlight | undefined; choice: SiteChoice; onChoice: (choice: SiteChoice) => void
  free: FreeAim
  aim: { readonly goal: Goal; readonly targetId: string | undefined; setGoal(goal: Goal): void; setTarget(id: string): void }
} & Pick<OnlinePanelProps, 'requests'>) {
  const { self, scout, blocked, answer } = state, { revision: shipRevision, modules: { thruster } } = self!.ship!
  const program = nextProgram(flight, goal), flies = !!flight && freely.includes(flight.status), beside = besideScout(scout!), wreck = !!beside?.wreck
  const running = programmed(flight) && <PanelSection title="Under way" icon={<TurnIcon />}>
    <p>The flight goes on by itself, also while you are away or disconnected.{flight!.status === 'holding' && flight!.port === undefined && (wreck ? ' It ends when the wreck is gone.' : ' It ends when the other Scout leaves.')}</p>
    {!['settling', 'undocking'].includes(flight!.status) && <Button variant="danger" unavailable={!!blocked} onClick={() => requests.send({ kind: 'cancel-flight', shipRevision },
      stopped[flight!.status] ?? (flies ? 'The program was stopped. The Scout keeps its motion.' : undefined) ?? 'The flight program was stopped.')}>Stop the flight program</Button>}</PanelSection>
  const queue = <FlightQueue state={state} requests={requests} onAgain={(draft: FreeDraft) => { setGoal('free'); free.setDraft(draft) }} />
  // A Scout that drifts can only fly freely. A round default orbit leaves the choice.
  const choices = flight?.status === 'orbit' && !flight.spin && <div role="group" aria-label="Next flight" className="cockpit-choices">{goals(!!scout!.world.station).map(([kind, label]) =>
    <Button key={kind} variant="secondary" active={goal === kind} onClick={() => setGoal(kind)}>{label}</Button>)}</div>
  if (flies || !program && startsNow(flight)) return <>{running}{queue}<PanelSection title="Flight plan" icon={<FlightPlanIcon />}>{choices}<FreePrograms state={state} requests={requests} aim={free} /></PanelSection></>
  if (!program) return <>{running || <PanelSection title="Flight plan" icon={<FlightPlanIcon />}><p>No flight program can start from here.</p></PanelSection>}{queue}</>
  const name = programNames[program]
  const other = flight?.dockedTo === undefined || wreck ? undefined : beside
  const denial = !scout!.closed ? 'Close the entry door first.'
    : self!.ship!.autopilot?.queue.length && !['undocking', 'steadying'].includes(program) ? 'Empty the flight queue first. Its programs would start on the way.' : other && !other.closed ? 'Close the entry door of the other Scout too.' : thruster.upgrading ? 'The thrusters are being upgraded.'
    : thruster.status === 'broken' ? 'The thrusters are worn out. Repair them first.' : undefined
  const landing = program === 'landing', site = landing ? siteOf(choice) : undefined, meeting = program === 'meeting'
  const target = meeting ? meetable(scout!).find(({ id }) => id === targetId)?.id : undefined
  const chosen = { ...(site && { site }), ...(target && { targetId: target }) }
  const nowhere = landing && choice.kind === 'place' && !site ? 'Choose a place on the planet, or type its coordinates.'
    : meeting && !target ? 'Choose where to go first.' : undefined
  const forecast = forecastOf(answer), current = forecast?.program === program && !nowhere && String(forecast.site) === String(site) && forecast.targetId === target ? forecast : undefined
  return <>{running}{queue}<PanelSection title="Flight plan" icon={<FlightPlanIcon />}>
    {program === 'steadying' && <p>The Scout turns and nothing slows it. Stop its turn before it can fly anywhere else.</p>}
    {program === 'docking' && flight!.port !== undefined && <p>This port is kept for your Scout. The station lets everybody dock. Then you can walk into its hall, and into every other Scout there with an open door.</p>}
    {program === 'undocking' && flight!.port !== undefined && <p>The Scout turns along with the station until it has backed away from the port. Before you undock, everyone has to be where they want to stay.</p>}
    {program === 'docking' && flight!.port === undefined && <p>{wreck ? 'From here the Scout can dock with the wreck, because nobody owns it. Then you can walk across and take what lies there.' : 'From here the Scout can dock with the other one, if its owner allows it. Then you can walk across.'}</p>}
    {program === 'undocking' && flight!.port === undefined && <p>{wreck ? 'The Scout and the wreck drift as one. With your door open, people walk across. The wreck has no door, so nobody may stand in its opening when you undock.' : 'Both Scouts drift as one. With both doors open, people walk across. Before you undock, everyone has to be in the Scout where they want to stay.'}</p>}
    {choices}
    {landing && <LandingSites world={state.scout!.world} choice={choice} onChoice={onChoice} />}
    {meeting && <MeetingTargets scout={scout!} chosen={target} onChoice={setTarget} />}
    <Button variant={current ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={denial ?? nowhere}
      onClick={() => requests.send({ kind: 'forecast-flight', program, ...chosen }, `The ${name} is planned. Nothing has started yet.`)}>Plan {name}</Button>
    {current && <Plan forecast={current} name={name} condition={thruster.condition} blocked={blocked} denial={denial}
      onStart={() => requests.send({ kind: 'start-flight', program, ...chosen, shipRevision }, `The ${name} has started. It takes about ${duration(current.seconds)}.`)} />}
  </PanelSection></>
}

function Plan({ forecast: { seconds, energyJ, reserveJ, thrusterWear, freeJ, touchdownMps }, name, condition, blocked, denial, onStart }: {
  forecast: Forecast; name: string; condition: number; blocked: string | undefined; denial: string | undefined; onStart: () => void
}) {
  const shortage = freeJ < reserveJ ? 'There is not enough free energy for this flight and its margin.'
    : condition + 1 < thrusterWear * reserveJ / energyJ ? 'The thrusters are too worn for this flight and its margin.' : undefined
  return <section aria-label={`Planned ${name}`} className="cockpit-forecast">
    <h4>Planned {name}</h4>
    <dl className="flight-plan">
      <div><dt>Duration</dt><dd>{duration(seconds)}</dd></div>
      <div><dt>Expected energy</dt><dd>{formatEnergy(energyJ)}</dd></div>
      <div><dt>Set aside with margin</dt><dd>{formatEnergy(reserveJ)} of {formatEnergy(freeJ)} free</dd></div>
      <div><dt>Thruster wear</dt><dd>{Math.ceil(thrusterWear)} points</dd></div>
      {touchdownMps !== undefined && <div><dt>Touchdown speed</dt><dd>{formatSpeed(touchdownMps)}</dd></div>}
    </dl>
    <StatusMessage priority="status">Everyone aboard flies along. The door stays closed until the Scout has landed or docked.</StatusMessage>
    <Button variant="mechanical" unavailable={!!blocked} disabledReason={denial ?? shortage} onClick={onStart}>Start {name}</Button>
  </section>
}
