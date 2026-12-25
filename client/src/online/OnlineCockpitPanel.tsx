import { useEffect, useRef, useState } from 'react'
import type { FlightProgramKind, FlightStatus, LandingSite } from '../../../core/src/gameplay-network/protocol.ts'
import type { Vec3 } from '../math.ts'
import { formatDistance, formatEnergy, formatSpeed } from '../metricFormat.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { cockpitText } from '../ui/interfaceText.ts'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { LandingSites } from './LandingSites.tsx'
import { choiceAt, coordinatesOf, directionAt, noChoice, siteOf, type SiteChoice } from './landingSite.ts'
import { ModuleService } from './ModuleService.tsx'
import { loadViewport, OnlineCockpitView } from './OnlineCockpitView.tsx'
import type { PanelState } from './shipRequests.ts'
import { duration } from './time.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import type { OnlineFlight } from './world.ts'
import '../equipmentUi.css'

const title = 'Scout cockpit', eyebrow = 'Scout / Programmed flight'
const programNames = { takeoff: 'takeoff', landing: 'landing' } as const satisfies Record<FlightProgramKind, string>
const situations = {
  takeoff: 'Taking off into orbit', orbit: 'In orbit', landing: 'On its way to a landing',
  drifting: 'Drifting without thrust', down: 'Down away from its site',
} as const satisfies Record<FlightStatus, string>

/** Only what Core reports about a ship that is away from its site. */
export function OnlineFlightStatus({ flight }: { flight: OnlineFlight }) {
  return <p className="flight-status">{situations[flight.status]} · Altitude {formatDistance(flight.altitudeM)} · Speed {formatSpeed(flight.speedMps)}</p>
}

type Forecast = Readonly<Record<'seconds' | 'energyJ' | 'reserveJ' | 'thrusterWear' | 'freeJ', number>> & {
  readonly program: FlightProgramKind; readonly site?: LandingSite; readonly touchdownMps?: number
}
const forecastOf = (answer: PanelState['answer']) => answer?.kind === 'flight-forecast' ? answer as unknown as Forecast : undefined

/** Which program can start from here. */
function nextProgram(flight: OnlineFlight | undefined): FlightProgramKind | undefined {
  if (!flight) return 'takeoff'
  return flight.status === 'orbit' ? 'landing' : undefined
}

export function OnlineCockpitPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self, scout, blocked, closed, live, phase } = state, ship = self?.ship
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
  useEffect(() => { if (powered && scout?.owned) loadViewport().catch(() => {}) }, [powered, scout?.owned])

  if (!self || !ship || !scout) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { flight } = scout, { thruster } = ship.modules
  const programmed = flight?.status === 'takeoff' || flight?.status === 'landing'
  const status = <>
    {flight ? <OnlineFlightStatus flight={flight} /> : <p>Landed · Entry door {scout.closed ? 'closed' : 'open'}</p>}
    <p>Energy reserve: {formatEnergy(ship.chargeJ)} / {formatEnergy(ship.capacityJ)} · Thrusters: {thruster.condition} / {thruster.maximum} points</p>
  </>
  const programs = seated && <Programs state={state} flight={flight} requests={requests} choice={choice} onChoice={choose} />
  const place = choice.kind === 'place' ? coordinatesOf(choice) : undefined
  const picking = choice.kind === 'place' && nextProgram(flight) === 'landing'
    ? { direction: place && directionAt(place), choose: (direction: Vec3) => choose(choiceAt(direction)) } : undefined
  const parts = { feedback: <PanelFeedback state={state} />, actions: <RetryAction requests={requests} state={state} /> }
  return <div className="expedition-ui online-panel equipment-panel">{viewing
    ? <OnlineCockpitView title={title} eyebrow={eyebrow} scout={scout} status={status} programs={programs} picking={picking} {...parts} onExit={() => setLeaving(true)} />
    : <EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose} {...parts}>
      <section aria-label="Flight">
        {status}
        {!scout.owned ? <p>Only the owner of this Scout can fly it.</p>
          : !seated ? <Button unavailable={!!blocked} disabledReason={powered ? undefined : 'The Scout has no energy.'}
            onClick={() => requests.send({ kind: 'interact', action: 'sit', targetId: ship.id + ':cockpit' }, 'You are in the pilot chair.')}>Take the pilot chair</Button>
          : <div className="module-service-row">
            <Button disabledReason={powered ? undefined : 'The Scout has no energy.'} onClick={() => setLooking(true)}>{cockpitText.open}</Button>
            <Button variant="secondary" unavailable={!!closed} onClick={() => setLeaving(true)}>{cockpitText.leave}</Button>
          </div>}
        {programs}
      </section>
      {!seated && (programmed ? <p>The thrusters are in use. They can be repaired after the flight program ends.</p>
        : <ModuleService module="thruster" view={thruster} requests={requests} state={state} upgradeDenial={flight && 'The thrusters are needed until the Scout has landed.'} />)}
    </EquipmentDialog>}
  </div>
}

function Programs({ state: { self, scout, blocked, answer }, flight, requests, choice, onChoice }: {
  state: PanelState; flight: OnlineFlight | undefined; choice: SiteChoice; onChoice: (choice: SiteChoice) => void
} & Pick<OnlinePanelProps, 'requests'>) {
  const { revision: shipRevision, modules: { thruster } } = self!.ship!
  const program = nextProgram(flight)
  if (!program) return flight!.status === 'takeoff' || flight!.status === 'landing'
    ? <div className="flight-program"><p>The flight goes on by itself, also while you are away or disconnected.</p>
        <Button variant="danger" unavailable={!!blocked} onClick={() => requests.send({ kind: 'cancel-flight', shipRevision }, 'The flight program was stopped.')}>Stop the flight program</Button></div>
    : <p>No flight program can start from here.</p>
  const name = programNames[program]
  const denial = !scout!.closed ? 'Close the entry door first.' : thruster.upgrading ? 'The thrusters are being upgraded.'
    : thruster.status === 'broken' ? 'The thrusters are worn out. Repair them first.' : undefined
  const landing = program === 'landing', site = landing ? siteOf(choice) : undefined, chosen = site && { site }
  const nowhere = landing && choice.kind === 'place' && !site ? 'Choose a place on the planet, or type its coordinates.' : undefined
  const forecast = forecastOf(answer), current = forecast?.program === program && !nowhere && String(forecast.site) === String(site) ? forecast : undefined
  return <div className="flight-program">
    {landing && <LandingSites choice={choice} onChoice={onChoice} />}
    <Button variant={current ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={denial ?? nowhere}
      onClick={() => requests.send({ kind: 'forecast-flight', program, ...chosen }, `The ${name} is planned. Nothing has started yet.`)}>Plan {name}</Button>
    {current && <Plan forecast={current} name={name} condition={thruster.condition} blocked={blocked} denial={denial}
      onStart={() => requests.send({ kind: 'start-flight', program, ...chosen, shipRevision }, `The ${name} has started. It takes about ${duration(current.seconds)}.`)} />}
  </div>
}

function Plan({ forecast: { seconds, energyJ, reserveJ, thrusterWear, freeJ, touchdownMps }, name, condition, blocked, denial, onStart }: {
  forecast: Forecast; name: string; condition: number; blocked: string | undefined; denial: string | undefined; onStart: () => void
}) {
  const shortage = freeJ < reserveJ ? 'There is not enough free energy for this flight and its margin.'
    : condition + 1 < thrusterWear * reserveJ / energyJ ? 'The thrusters are too worn for this flight and its margin.' : undefined
  return <section aria-label={`Planned ${name}`}>
    <dl className="flight-plan">
      <div><dt>Duration</dt><dd>{duration(seconds)}</dd></div>
      <div><dt>Expected energy</dt><dd>{formatEnergy(energyJ)}</dd></div>
      <div><dt>Set aside with margin</dt><dd>{formatEnergy(reserveJ)} of {formatEnergy(freeJ)} free</dd></div>
      <div><dt>Thruster wear</dt><dd>{Math.ceil(thrusterWear)} points</dd></div>
      {touchdownMps !== undefined && <div><dt>Touchdown speed</dt><dd>{formatSpeed(touchdownMps)}</dd></div>}
    </dl>
    <StatusMessage priority="status">Everyone aboard flies along. The door stays closed until the Scout has landed.</StatusMessage>
    <Button unavailable={!!blocked} disabledReason={denial ?? shortage} onClick={onStart}>Start {name}</Button>
  </section>
}
