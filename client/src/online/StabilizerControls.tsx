import type { ShipView, StabilizerProgram, StabilizerView } from '../../../core/src/gameplay-network/protocol.ts'
import { SCOUT_MOUNTS } from '../../../core/src/stabilization/scout-units.ts'
import { TurnIcon } from '../ui/icons.tsx'
import { PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import { durabilityText, wholeHp } from './cargo.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

const mounts = Object.keys(SCOUT_MOUNTS)
const mountNames: Readonly<Record<string, string>> = { 'bow-port': 'Bow, port side', 'bow-starboard': 'Bow, starboard side', 'aft-port': 'Stern, port side', 'aft-starboard': 'Stern, starboard side' }
const nameOf = (mount: string) => mountNames[mount] ?? mount

const programs = [
  { program: 'stop', label: 'Stop its turn', doing: 'They stop its turn.' },
  { program: 'match', label: 'Turn with the station', doing: 'They turn it as fast as the station.' },
  { program: 'align', label: 'Point it like your Scout', doing: 'They point it like your Scout, and then stop it.' },
  { program: 'maintain', label: 'Hold it like your Scout', doing: 'They hold it like your Scout until you end that.' },
] as const satisfies readonly { readonly program: StabilizerProgram; readonly label: string; readonly doing: string }[]

interface Props {
  readonly ship: ShipView
  /** The hull beside is a wreck. Nobody owns it, so anyone may turn it and take what is on it. */
  readonly wreck: boolean
  /** How the hull beside turns, in degrees each second. */
  readonly turning: string | undefined
  readonly requests: ShipRequests
  readonly state: PanelState
}

/** From the pilot chair: consent for the own hull, units on it, and the ones that work on the ship or wreck beside. */
export function StabilizerControls({ ship, wreck, turning, requests, state: { blocked, closed } }: Props) {
  const { allowed, stored, hull, beside } = ship.stabilizers, shipRevision = ship.revision
  const act = (action: 'allow-stabilizers' | 'refuse-stabilizers' | 'stabilizers-idle' | `stabilizers-${StabilizerProgram}`, done: string) =>
    requests.send({ kind: 'interact', action, targetId: ship.id + ':cockpit' }, done)
  const take = (id: string) => requests.send({ kind: 'take-stabilizer', gearId: id, shipRevision }, 'The stabilizer is in your storage.')
  const consent = <>
    <p>{allowed ? 'A Scout beside yours may turn it with stabilizers.' : 'Other Scouts may not put stabilizers on yours.'}</p>
    <Button variant="secondary" unavailable={!!closed} onClick={() => allowed ? act('refuse-stabilizers', 'Stabilizers on your Scout stop working.')
      : act('allow-stabilizers', 'A Scout that waits beside yours may use stabilizers on it now.')}>{allowed ? 'Refuse stabilizers' : 'Allow stabilizers'}</Button>
  </>
  return <PanelSection title="Stabilizers" icon={<TurnIcon />} status={allowed ? 'Allowed' : 'Refused'}>
    {consent}
    {hull.length > 0 && <div><p>On your hull. Your Scout can only leave when they are off.</p>
      <Units units={hull} label="Take off" title="Stabilizers on your Scout" blocked={blocked} onTake={take} /></div>}
    {beside && <Beside beside={beside} wreck={wreck} turning={turning} stored={stored} blocked={blocked} closed={closed} onTake={take} act={act}
      onSend={(gearId, mount) => requests.send({ kind: 'send-stabilizer', gearId, mount, shipRevision }, wreck ? 'The stabilizer is on the wreck.' : 'The stabilizer is on the other Scout.')} />}
  </PanelSection>
}

function Units({ units, title, label, blocked, onTake }: { units: readonly StabilizerView[]; title: string; label: string; blocked: string | undefined; onTake: (id: string) => void }) {
  return <PanelRows label={title}>{units.map(({ id, mount, remaining }) => <PanelRow key={id} name={nameOf(mount)} detail={durabilityText(remaining)}>
    <Button variant="secondary" unavailable={!!blocked} aria-label={`${label}: ${nameOf(mount)}`} onClick={() => onTake(id)}>{label}</Button>
  </PanelRow>)}</PanelRows>
}

function Beside({ beside: { allowed, hull, program }, wreck, turning, stored, blocked, closed, act, onSend, onTake }: {
  beside: NonNullable<ShipView['stabilizers']['beside']>; stored: ShipView['stabilizers']['stored']; onSend: (gearId: string, mount: string) => void
  onTake: (id: string) => void; act: (action: 'stabilizers-idle' | `stabilizers-${StabilizerProgram}`, done: string) => void
} & Pick<Props, 'wreck' | 'turning'> & Pick<PanelState, 'blocked' | 'closed'>) {
  const own = hull.filter(unit => unit.own), left = wreck ? hull.filter(unit => !unit.own) : [], other = wreck ? 'wreck' : 'other Scout'
  const working = own.some(({ remaining }) => remaining !== '0/1')
  const mount = mounts.find(place => !hull.some(unit => unit.mount === place))
  // The best unit goes first.
  const [next] = stored.filter(({ remaining }) => remaining !== '0/1').sort((a, b) => wholeHp(b.remaining) - wholeHp(a.remaining))
  const refused = allowed ? undefined : 'The other owner does not allow stabilizers. They can allow it from their pilot chair.'
  return <>
    <h4>Stabilizers on the {wreck ? 'wreck' : 'Scout'} beside yours</h4>
    <p>{turning === undefined ? `The ${other} does not turn.` : `The ${other} turns ${turning}° each second.`} Stabilizers turn it with energy from yours, and never push it away. You have {stored.length || 'no'} {stored.length === 1 ? 'stabilizer' : 'stabilizers'} in storage.</p>
    {own.length > 0 && <Units units={own} label="Take back" title="Stabilizers that you sent" blocked={blocked} onTake={onTake} />}
    {left.length > 0 && <Units units={left} label="Take" title="Stabilizers that others left" blocked={blocked} onTake={onTake} />}
    {(next || own.length === 0) && <Button variant={own.length ? 'secondary' : 'primary'} unavailable={!!blocked}
      disabledReason={refused ?? (!next ? 'Make a stabilizer at the Gear Crafting Bench and put it into Scout Storage.' : !mount ? 'Every place on its hull is taken.' : undefined)}
      onClick={() => onSend(next!.id, mount!)}>Send a stabilizer</Button>}
    {own.length > 0 && <>
      {program && <p>{programs.find(entry => entry.program === program)!.doing}</p>}
      <div role="group" aria-label="What the stabilizers do" className="cockpit-choices">
        {programs.map(({ program: kind, label, doing }) => <Button key={kind} variant="secondary" active={program === kind} unavailable={!!closed}
          disabledReason={refused ?? (working ? undefined : 'They are worn out. Take them back and repair them.')} onClick={() => act(`stabilizers-${kind}`, doing)}>{label}</Button>)}
        {program && <Button variant="danger" unavailable={!!closed} onClick={() => act('stabilizers-idle', 'The stabilizers rest.')}>End the program</Button>}
      </div></>}
  </>
}
