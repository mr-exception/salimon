import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatDistance, formatSpeed } from '../metricFormat.ts'
import { normal, type Vec3 } from '../math.ts'
import { artworkText, cockpitText } from '../ui/interfaceText.ts'
import { Button, Dialog } from '../ui/primitives.tsx'
import { focusView, initialView, moveView, reconcileView, telemetry, visibleObject, visibleObjects, type VisibleWorld } from '../worldView/model.ts'
import type { SiteSelection, Trajectory } from '../worldView/navigation.ts'
import type { WorldViewport } from '../worldView/WorldViewport.tsx'
import { coastingPath, coasts, cockpitWorld, planetPath, PLANET_ID, SHIP_ID, siteMark } from './cockpitWorld.ts'
import type { PanelState } from './shipRequests.ts'
import { duration } from './time.ts'
import type { AboardScout } from './world.ts'
import './onlineCockpit.css'

type Viewport = typeof WorldViewport
let loading: Promise<Viewport> | undefined
/** The renderer is large, so it only comes with the cockpit. */
export function loadViewport() {
  loading ??= import('../worldView/WorldViewport.tsx').then(module => module.WorldViewport)
    .catch((error: unknown) => { loading = undefined; throw error })
  return loading
}

const cameraMoves = [
  ['Orbit left', 'orbit', -24, 0], ['Orbit right', 'orbit', 24, 0], ['Orbit up', 'orbit', 0, 24], ['Orbit down', 'orbit', 0, -24],
  ['Zoom in', 'zoom', -220, 0], ['Zoom out', 'zoom', 220, 0],
] as const

/** The first look is from beside the star, so that what it shows is lit. */
function sunnySide({ contacts }: VisibleWorld) {
  const star = contacts.find(({ kind }) => kind === 'star')
  if (!star) return {}
  const [x, y, z] = normal(star.positionM)
  return { yaw: Math.atan2(x, z) + .8, pitch: Math.max(.25, Math.min(.8, Math.asin(y))) }
}

/** The world around the Scout, seen from its pilot chair. The camera never moves the Scout. */
export function OnlineCockpitView({ title, eyebrow, scout, clock, status, programs, picking, planned, feedback, actions, onExit }: {
  title: string; eyebrow: string; scout: AboardScout; clock: NonNullable<PanelState['clock']>
  /** The way that Core foresees for the program that is being planned, while that is up to date. */
  planned: readonly Trajectory[] | undefined
  /** Present while the pilot chooses a place on the planet. */
  picking: { readonly direction: Vec3 | undefined; choose(direction: Vec3): void } | undefined
  status: ReactNode; programs: ReactNode; feedback: ReactNode; actions: ReactNode
  onExit: () => void
}) {
  const [{ Viewport, failed }, setPart] = useState<{ Viewport?: Viewport; failed?: boolean }>({})
  const [attempt, setAttempt] = useState(0)
  // The sky moves on with every report about the Scout, by Core's clock.
  const world = useMemo(() => cockpitWorld(scout, clock.epochS), [scout, clock])
  const [camera, setCamera] = useState(() => ({ ...initialView(world), ...sunnySide(world) }))
  const [paths, setPaths] = useState({ ship: true, planet: false, plan: true })
  const [entered, setEntered] = useState(false)
  useLayoutEffect(() => setEntered(true), [])
  useEffect(() => {
    let current = true
    loadViewport().then(Viewport => { if (current) setPart({ Viewport }) }, () => { if (current) setPart({ failed: true }) })
    return () => { current = false }
  }, [attempt])

  const view = reconcileView(world, camera), selected = visibleObject(world, view.selectedId)!
  const facing = useRef<((id: string) => SiteSelection | undefined) | null>(null)
  const choosing = !!picking, onPlanet = choosing && selected.id === PLANET_ID
  const site = useMemo(() => picking?.direction && siteMark(world, picking.direction), [world, picking?.direction?.join()])
  // Choosing starts with a look at the whole planet.
  useEffect(() => { if (choosing) setCamera(current => focusView(world, reconcileView(world, current), PLANET_ID)) }, [choosing])
  const { flight, scanner } = scout, contact = scanner?.contacts.find(({ id }) => id === selected.id), mapped = !!visibleObject(world, PLANET_ID)
  const coasting = coasts(flight)
  const trails = useMemo(() => [...paths.ship && coasts(flight) ? [coastingPath(flight)] : [], ...paths.planet && mapped ? [planetPath(world)] : [], ...paths.plan && planned ? planned : []], [paths, flight, world, mapped, planned])
  const { distanceKm, relativeSpeedMps } = telemetry(world, selected)
  const select = (id: string) => setCamera(current => ({ ...reconcileView(world, current), selectedId: id }))
  const focus = (id: string) => setCamera(current => focusView(world, reconcileView(world, current), id))
  const move = (kind: Parameters<typeof moveView>[1], x: number, y?: number) => setCamera(current => {
    const next = reconcileView(world, current), { radiusM } = visibleObject(world, next.focusedId)!
    // The hull is longer than its label is wide, so the camera keeps some room.
    return moveView(next, kind, x, y, next.focusedId === SHIP_ID ? radiusM * 2.5 : radiusM)
  })
  const picture = Viewport
    ? <Viewport world={world} view={view} select={select} focus={focus} move={move} close={onExit} trails={trails}
        facing={facing} siteMode={onPlanet} {...(site && { site })} {...(onPlanet && { onSite: ({ radialM }: SiteSelection) => picking.choose(radialM) })} />
    : <div className="world-frame online-cockpit__waiting"><p role={failed ? 'alert' : 'status'}>{failed ? artworkText.navigationUnavailable : artworkText.navigationLoading}</p>
        {failed && <Button onClick={() => { setPart({}); setAttempt(count => count + 1) }}>{artworkText.navigationRetry}</Button>}</div>

  return <Dialog open title={title} eyebrow={eyebrow} className="online-cockpit" onDismiss={onExit} dismissLabel={cockpitText.leave} feedback={feedback} actions={actions}
    renderLayout={({ identity, warnings, body, footer }) => <>
      <div className="online-cockpit__picture">{picture}
        <div className="online-cockpit__camera" role="group" aria-label="Camera">
          {cameraMoves.map(([label, kind, x, y]) => <Button key={label} variant="secondary" onClick={() => move(kind, x, y)}>{label}</Button>)}
        </div>
      </div>
      <div className="online-cockpit__side">{identity}{warnings}{body}{footer}</div>
      {entered && <div aria-hidden="true" className="scout-sensor-transition online-cockpit__entry" />}
    </>}>
    <section aria-label="Flight">{status}{programs}</section>
    <section aria-label="In view">
      <h3>{cockpitText.inView}</h3>
      {scanner && !scanner.powered && <p>{cockpitText.noPulse}</p>}
      <div className="online-cockpit__contacts">{visibleObjects(world).map(({ id, label }) =>
        <Button key={id} variant="secondary" active={selected.id === id} onClick={() => select(id)} onDoubleClick={() => focus(id)}>{label}</Button>)}</div>
      {selected.id !== SHIP_ID && <dl className="flight-plan">
        <div><dt>{contact ? 'Distance' : 'Distance to its surface'}</dt><dd>{formatDistance(Math.max(0, distanceKm * 1000 - (contact ? 0 : selected.radiusM)))}</dd></div>
        {contact?.as !== 'unknown' && <div><dt>Relative speed</dt><dd>{formatSpeed(relativeSpeedMps)}</dd></div>}
        {contact && <div><dt>Last found</dt><dd>{contact.ageS < 60 ? 'less than a minute ago' : duration(contact.ageS) + ' ago'}</dd></div>}
      </dl>}
      <div className="online-cockpit__tools">
        <Button variant="secondary" onClick={() => focus(selected.id)}>Focus selection</Button>
        <Button variant="secondary" active={paths.ship && coasting} disabledReason={coasting ? undefined : cockpitText.noShipPath}
          onClick={() => setPaths(paths => ({ ...paths, ship: !paths.ship }))}><span className="trail-swatch" aria-hidden="true" />Coasting path</Button>
        <Button variant="secondary" active={paths.planet && mapped} disabledReason={mapped ? undefined : cockpitText.noPlanet} onClick={() => setPaths(paths => ({ ...paths, planet: !paths.planet }))}>
          <span className="trail-swatch trail-swatch--body" aria-hidden="true" />Planet's orbit</Button>
        <Button variant="secondary" active={paths.plan && !!planned} disabledReason={planned ? undefined : cockpitText.noPlannedPath} onClick={() => setPaths(paths => ({ ...paths, plan: !paths.plan }))}>
          <span className="trail-swatch trail-swatch--plan" aria-hidden="true" />Planned path</Button>
      </div>
      <p className="online-cockpit__help" id="camera-input">{choosing && cockpitText.pick + ' '}{cockpitText.camera}</p>
    </section>
  </Dialog>
}
