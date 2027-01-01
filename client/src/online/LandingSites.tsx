import { formatDistance } from '../metricFormat.ts'
import { Field } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import type { PublishedWorld } from './worlds.ts'
import { coordinatesOf, directionAt, fromStartM, type SiteChoice } from './landingSite.ts'

const kinds = [['left', 'The site it left'], ['home', 'Its home site'], ['place', 'Another place']] as const

/** Where the Scout should land. Core judges the ground when the landing is planned. */
export function LandingSites({ world, choice, onChoice }: { world: PublishedWorld; choice: SiteChoice; onChoice: (choice: SiteChoice) => void }) {
  return <div role="group" aria-label="Landing site">
    <p>Landing site</p>
    <div className="cockpit-choices">{kinds.map(([kind, label]) =>
      <Button key={kind} variant="secondary" active={choice.kind === kind} onClick={() => onChoice({ ...choice, kind })}>{label}</Button>)}</div>
    {choice.kind === 'place' && <Place world={world} choice={choice} onChoice={onChoice} />}
  </div>
}

function Place({ world, choice, onChoice }: Parameters<typeof LandingSites>[0]) {
  const coordinates = coordinatesOf(choice), direction = coordinates && directionAt(coordinates)
  const climate = direction && world.climateAt(direction)
  return <>
    <div className="cockpit-fields">
      {(['latitude', 'longitude'] as const).map(axis => <Field key={axis} label={axis === 'latitude' ? 'Latitude °' : 'Longitude °'}>
        <input value={choice[axis]} inputMode="decimal" autoComplete="off" maxLength={12} onChange={event => onChoice({ ...choice, [axis]: event.target.value })} /></Field>)}
    </div>
    {direction && climate ? <dl className="flight-plan">
      <div><dt>From the starting area</dt><dd>{formatDistance(fromStartM(direction, world.planet))}</dd></div>
      <div><dt>Temperature outside</dt><dd>{climate.temperatureC} °C</dd></div>
      <div><dt>Radiation outside</dt><dd>{climate.radiation ? `${climate.radiation} HP/s` : 'None'}</dd></div>
    </dl> : <p>Latitude goes from −90 to 90 and longitude from −180 to 180. The starting area is at 0, 0.</p>}
  </>
}
