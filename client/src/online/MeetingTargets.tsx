import { formatDistance } from '../metricFormat.ts'
import { length, sub } from '../math.ts'
import { Button } from '../ui/primitives.tsx'
import { coastedM, contactName } from './cockpitWorld.ts'
import type { AboardScout, OnlineContact } from './world.ts'

/** Flying Scouts, wrecks in orbit and the station, as the scanner found them, nearest first. */
export const meetable = ({ scanner }: Pick<AboardScout, 'scanner'>): readonly OnlineContact[] =>
  scanner?.contacts.filter(({ as, velocity }) => as !== 'unknown' && velocity) ?? []

/** What a flight aims at. Core judges it when the flight is planned. */
export function MeetingTargets({ label = 'Where to', scout, chosen, onChoice }: { label?: string; scout: AboardScout; chosen: string | undefined; onChoice: (id: string) => void }) {
  const targets = meetable(scout)
  return <div role="group" aria-label={label}>
    <p>{label}</p>
    {targets.length ? <div className="cockpit-choices cockpit-choices--long">{targets.map(contact =>
      <Button key={contact.id} variant="secondary" active={contact.id === chosen} onClick={() => onChoice(contact.id)}>
        {`${contactName(contact)} · ${formatDistance(length(sub(coastedM(contact, scout.world.planet), scout.positionM)))}`}</Button>)}</div>
      : <p>The scanner has not found {scout.world.station && 'the station, '}a wreck in orbit or another flying Scout yet.</p>}
  </div>
}
