import { useEffect, useState } from 'react'
import { MAX_ROUTES } from '../../../core/src/exploration/chart.ts'
import { MAX_MARK_NAME, MAX_MARK_NOTE } from '../../../core/src/exploration/field-marks.ts'
import { length, sub } from '../math.ts'
import { formatDistance } from '../metricFormat.ts'
import { ChartIcon, FlightPlanIcon, OrbitIcon, TargetIcon } from '../ui/icons.tsx'
import { cockpitText, interfaceLocale } from '../ui/interfaceText.ts'
import { Field, PanelSection } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import type { VisibleWorld } from '../worldView/model.ts'
import { ago, bodyName, knowledge, measuredObject, routeEnds, type ChartState } from './chart.ts'
import { typed } from './notebook.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

/** The Scout itself, among the places where a route can begin. */
const HERE = ''

/** The player's own discoveries and routes. Choosing something here only moves the camera, never the Scout. */
export function ChartControls({ chart: { bodies, routes, read }, world, state, requests, selectedId, onSelect, onFocus, routeId, onRoute, onWhole }: {
  chart: ChartState; world: VisibleWorld; state: PanelState; requests: ShipRequests
  selectedId: string; onSelect(id: string): void; onFocus(id: string): void
  routeId: string | undefined; onRoute(id: string | undefined): void
  /** Shows all of the chosen route. Absent while none is drawn. */
  onWhole?: () => void
}) {
  const [query, setQuery] = useState('')
  const { live, clock, self } = state, now = clock!.tick, scanner = self?.scanner, planet = state.scout!.world
  const wanted = query.trim().toLocaleLowerCase(interfaceLocale)
  const matches = (...texts: string[]) => texts.some(text => text.toLocaleLowerCase(interfaceLocale).includes(wanted))
  const latest = scanner?.chart.bodies ?? '0', powered = !!scanner?.powered
  const known = bodies.map(body => ({ body, name: bodyName(body.id, planet), trust: knowledge(body, latest, powered), object: measuredObject(body, planet) }))
  const shown = known.filter(({ name, trust }) => matches(name, trust))
  const found = routes.filter(route => matches(route.name, route.note, routeEnds(route, planet))).reverse()
  const selected = known.find(({ object }) => object && object.id === selectedId), route = routes.find(({ id }) => id === routeId)
  return <>
    <PanelSection title="Navigation chart" icon={<ChartIcon />} status={live ? `${bodies.length} known` : 'Last seen'}>
    <p className="online-cockpit__help">{cockpitText.chart}</p>
    {!live && <p role="status">{cockpitText.chartStale}</p>}
    {!read ? live && <p role="status">{cockpitText.chartLoading}</p> : !bodies.length && <p>{cockpitText.chartEmpty}</p>}
    {(bodies.length > 0 || routes.length > 0) && <Field label="Search the chart"><input type="search" value={query} onChange={event => setQuery(event.target.value)} /></Field>}
    {bodies.length > 0 && <>
      <ul className="cockpit-list" aria-label="Known planets and stars">{shown.map(({ body, name, trust, object }) => <li key={body.id} data-trust={trust}>
        <Button variant="secondary" active={!!object && object.id === selectedId} disabledReason={object ? undefined : cockpitText.chartUnmeasured}
          onClick={() => onSelect(object!.id)} onDoubleClick={() => onFocus(object!.id)}>{name}</Button>
        <small>{trust}{body.observed && `, ${ago(body.observed.lastTick, now)}`}</small>
      </li>)}</ul></>}
    {wanted && !shown.length && !found.length && <p role="status">Nothing on the chart matches this search.</p>}
    </PanelSection>
    <PanelSection title="Selected place" icon={<TargetIcon />} status={selected?.name ?? world.ship.label}>
    {selected?.body.observed && selected.object && <dl className="flight-plan" aria-label={`Measurement of ${selected.name}`}>
      <div><dt>Distance to where it was</dt><dd>{formatDistance(length(sub(selected.object.positionM, world.ship.positionM)))}</dd></div>
      <div><dt>Last measured</dt><dd>{ago(selected.body.observed.lastTick, now)}</dd></div>
      <div><dt>First found</dt><dd>{selected.body.observed.firstTick === null ? 'Unknown' : ago(selected.body.observed.firstTick, now)}</dd></div>
      <div><dt>Measured by</dt><dd>Your Scout's scanner</dd></div>
      <div><dt>Place counted from</dt><dd>The centre of the planet</dd></div>
    </dl>}
    <div className="cockpit-choices">
      <Button variant="secondary" onClick={() => onFocus(selectedId)}>Focus selection</Button>
      <Button variant="secondary" onClick={() => onFocus(world.ship.id)}>Back to your Scout</Button>
    </div>
    </PanelSection>
    {routes.length > 0 && <PanelSection title="Saved routes" icon={<OrbitIcon />} status={`${routes.length} / ${MAX_ROUTES}`}>
      <ul className="cockpit-list" aria-label="Saved routes">{found.map(entry => <li key={entry.id}>
        <Button variant="secondary" active={entry.id === routeId} onClick={() => onRoute(entry.id === routeId ? undefined : entry.id)}>{entry.name}</Button>
        <small>{routeEnds(entry, planet)}, saved {ago(entry.recordedAtTick, now)}</small>
      </li>)}</ul>
    {route && <dl className="flight-plan" aria-label={`Route ${route.name}`}>
      <div><dt>Length, as measured then</dt><dd>{formatDistance(length(sub(route.destination.positionM, route.origin.positionM)))}</dd></div>
      <div><dt>Start measured</dt><dd>{ago(route.origin.observedAtTick, now)}</dd></div>
      <div><dt>End measured</dt><dd>{ago(route.destination.observedAtTick, now)}</dd></div>
      {route.note && <div><dt>Note</dt><dd>{route.note}</dd></div>}
    </dl>}
    {onWhole && <Button variant="secondary" onClick={onWhole}><span className="trail-swatch trail-swatch--plan" aria-hidden="true" />Show the whole route</Button>}
    </PanelSection>}
    {read && <RouteForm bodies={known.flatMap(({ body, name, object }) => object ? [{ id: body.id, name, frameId: body.observed!.frameId }] : [])}
      full={routes.length >= MAX_ROUTES} state={state} requests={requests} onSaved={onRoute} />}
  </>
}

function RouteForm({ bodies, full, state: { closed, phase, intent, answer, self }, requests, onSaved }: {
  bodies: readonly { readonly id: string; readonly name: string; readonly frameId: string }[]; full: boolean; state: PanelState; requests: ShipRequests; onSaved(id: string): void
}) {
  const [name, setName] = useState(''), [note, setNote] = useState(''), [from, setFrom] = useState(HERE), [to, setTo] = useState('')
  useEffect(() => {
    if (phase !== 'done' || intent?.kind !== 'record-route') return
    setName('')
    setNote('')
    const { id } = (answer?.route ?? {}) as { readonly id?: string }
    if (id) onSaved(id)
  }, [phase, intent])
  const target = bodies.find(({ id }) => id === to), revision = self?.scanner?.chart.routes
  const denial = !bodies.length ? 'The scanner has not measured any place yet.' : full ? `The chart holds ${MAX_ROUTES} routes, which is the limit.`
    : !target ? 'Choose where the route ends.' : from === to ? 'Choose two different places.' : revision === undefined ? cockpitText.chartStale : undefined
  return <PanelSection title="Save a route" icon={<FlightPlanIcon />}>
    <p className="online-cockpit__help">{cockpitText.route}</p>
    <Field label="From"><select value={from} onChange={event => setFrom(event.target.value)}><option value={HERE}>Your Scout</option>{bodies.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></Field>
    <Field label="To"><select value={to} onChange={event => setTo(event.target.value)}><option value="">Choose a place</option>{bodies.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></Field>
    <Field label="Name (optional)"><input value={name} maxLength={MAX_MARK_NAME} onChange={event => setName(typed(event.target.value))} /></Field>
    <Field label="Short note (optional)"><input value={note} maxLength={MAX_MARK_NOTE} onChange={event => setNote(typed(event.target.value))} /></Field>
    <Button unavailable={!!closed} disabledReason={denial} onClick={() => requests.send({ kind: 'record-route', name, note, frameId: target!.frameId,
      originId: from === HERE ? null : from, destinationId: to, routesRevision: revision! }, 'Route saved. Your Scout does not fly it.')}>Save route</Button>
  </PanelSection>
}
