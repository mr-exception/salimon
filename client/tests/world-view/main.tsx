import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '../../src/ui/primitives.tsx'
import snapshots from 'virtual:visible-world'
import { createScene, type Marker } from './scene.ts'
import { focusView, initialView, moveView, reconcileView, telemetry, visibleObject, visibleObjects,
  type VisibleWorld, type ViewState } from './model.ts'
import { readForecast, siteBody, type SiteSelection, type Trajectory } from './navigation.ts'
import './view.css'

type Motion = Parameters<typeof moveView>[1]
type Point = { x: number; y: number }
const readout = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

function Viewport({ world, view, select, focus, move, close, site, onSite, siteMode, trails, facing }: {
  world: VisibleWorld; view: ViewState; select: (id: string) => void; focus: (id: string) => void
  move: (kind: Motion, x: number, y?: number) => void; close: () => void
  site?: SiteSelection; onSite: (site: SiteSelection) => void; siteMode: boolean
  trails: readonly Trajectory[]; facing: RefObject<((id: string) => SiteSelection | undefined) | null>
}) {
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<ReturnType<typeof createScene> | null>(null)
  const points = useRef(new Map<number, Point>())
  const dragged = useRef(false)
  const [projection, setProjection] = useState<{ markers: Marker[]; site?: { left: number; top: number }; physicalIds: string[] }>(
    { markers: [], physicalIds: [] })
  const [unavailable, setUnavailable] = useState(false)
  const draw = useRef(() => {})
  draw.current = () => {
    if (scene.current) setProjection(scene.current.draw(world, view, site, trails))
  }

  useLayoutEffect(() => {
    const box = frame.current!
    const drawingSurface = canvas.current!
    box.focus()
    try { scene.current = createScene(drawingSurface) } catch { setUnavailable(true) }
    facing.current = id => scene.current?.facingSite(id)
    const resize = new ResizeObserver(() => draw.current())
    resize.observe(box)
    return () => { resize.disconnect(); scene.current?.dispose(); scene.current = null; facing.current = null }
  }, [facing])
  useLayoutEffect(() => { draw.current() }, [world, view, site, trails])
  useEffect(() => {
    const surface = canvas.current!
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientHeight : 1
      move('zoom', event.deltaY * unit)
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => surface.removeEventListener('wheel', wheel)
  }, [move])

  const pointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 && event.button !== 1) return
    event.preventDefault()
    frame.current?.focus()
    if (points.current.size === 0) dragged.current = false
    points.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const pointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const previous = points.current.get(event.pointerId)
    if (!previous) return
    const next = { x: event.clientX, y: event.clientY }
    const dx = next.x - previous.x, dy = next.y - previous.y
    if (!dx && !dy) return
    dragged.current = true
    const other = [...points.current].find(([id]) => id !== event.pointerId)?.[1]
    if (other) {
      const oldGap = Math.hypot(previous.x - other.x, previous.y - other.y)
      const newGap = Math.hypot(next.x - other.x, next.y - other.y)
      if (oldGap > 0 && newGap > 0) move('zoom', Math.log(oldGap / newGap) / 0.002)
      move('pan', dx / 2, dy / 2)
    } else move(event.buttons === 4 ? 'pan' : 'orbit', dx, dy)
    points.current.set(event.pointerId, next)
  }
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const offsets: Record<string, readonly [number, number]> = {
      ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16],
    }
    const offset = offsets[event.key]
    if (offset) move(event.shiftKey ? 'pan' : 'orbit', ...offset)
    else if (event.key === '+' || event.key === '=') move('zoom', -110)
    else if (event.key === '-') move('zoom', 110)
    else if (event.key === 'Home') focus(world.ship.id)
    else if (event.key === 'Enter') focus(view.selectedId)
    else if (event.key.toLowerCase() === 's') {
      const point = facing.current?.(view.selectedId)
      if (point) onSite(point)
    }
    else if (event.key === 'Escape') close()
    else return
    event.preventDefault()
  }
  return <div className="world-frame" role="region" aria-label="World camera" aria-describedby="camera-input"
    data-world-focus={view.focusedId} data-view={JSON.stringify(view)}
    data-physical={projection.physicalIds.join(',')} data-trajectories={trails.map(trail => trail.id).join(',')}
    tabIndex={0} ref={frame} onKeyDown={keyDown}>
    <canvas ref={canvas} aria-label="Perspective celestial view"
      onPointerDown={pointerDown} onPointerMove={pointerMove}
      onPointerUp={event => {
        const wasTracking = points.current.delete(event.pointerId)
        if (!wasTracking || dragged.current || event.button !== 0) return
        if (siteMode) {
          const point = scene.current?.pickSite(event.clientX, event.clientY, view.selectedId)
          if (point) onSite(point)
        } else {
          const id = scene.current?.pick(event.clientX, event.clientY)
          if (id) select(id)
        }
      }}
      onPointerCancel={event => { points.current.delete(event.pointerId) }}
      onLostPointerCapture={event => { points.current.delete(event.pointerId) }}
      onDoubleClick={event => {
        if (dragged.current || siteMode) return
        const id = scene.current?.pick(event.clientX, event.clientY)
        if (id) focus(id)
      }} />
    {unavailable && <p className="world-fallback" role="status">3D rendering is unavailable. Contacts and telemetry remain accessible.</p>}
    {projection.markers.map(marker => <button key={marker.id} type="button"
      className="world-marker" style={{ left: marker.left + '%', top: marker.top + '%' }}
      aria-label={`Select ${marker.label} in view`} aria-pressed={view.selectedId === marker.id}
      onClick={() => select(marker.id)} onDoubleClick={() => focus(marker.id)}>
      <span aria-hidden="true" />{marker.label}
    </button>)}
    {projection.site && <span className="site-marker" role="img" aria-label="Selected site marker"
      style={{ left: projection.site.left + '%', top: projection.site.top + '%' }}>+</span>}
    <div className="world-readout">
      <span>Camera focus</span><strong>{visibleObject(world, view.focusedId)?.label}</strong>
      <span>View distance</span><output>{readout.format(Math.exp(view.logDistance) / 1000)} km</output>
    </div>
  </div>
}

function Preview() {
  const [index, setIndex] = useState(0)
  const world = snapshots[index]
  const [camera, setCamera] = useState(() => initialView(world))
  const [open, setOpen] = useState(true)
  const launcher = useRef<HTMLButtonElement>(null)
  const facing = useRef<((id: string) => SiteSelection | undefined) | null>(null)
  const [site, setSite] = useState<SiteSelection>()
  const [siteMode, setSiteMode] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [shipTrail, setShipTrail] = useState(false)
  const [bodyTrails, setBodyTrails] = useState(false)
  const forecast = useMemo(() => shipTrail || bodyTrails ? readForecast(world) : undefined, [world, shipTrail, bodyTrails])
  const trails = useMemo(() => (forecast ?? []).filter(item => item.kind === 'ship' ? shipTrail : bodyTrails),
    [forecast, shipTrail, bodyTrails])
  const visibleSite = siteBody(world, site) ? site : undefined
  const onSite = (point: SiteSelection) => { setSite(point); setFeedback('') }
  const view = reconcileView(world, camera)
  const selected = visibleObject(world, view.selectedId) ?? world.ship
  const { distanceKm, relativeSpeedMps } = telemetry(world, selected)
  const focus = (id: string) => {
    setSiteMode(false)
    setFeedback('')
    setCamera(current => focusView(world, reconcileView(world, current), id))
  }
  const select = (id: string) => {
    if (!visibleObject(world, id)) return
    setSiteMode(false)
    setFeedback('')
    setCamera(current => ({ ...reconcileView(world, current), selectedId: id }))
  }
  const move = (kind: Motion, x: number, y?: number) => {
    setCamera(current => {
      const next = reconcileView(world, current)
      return moveView(next, kind, x, y, visibleObject(world, next.focusedId)?.radiusM)
    })
  }
  useLayoutEffect(() => { if (!open) launcher.current?.focus() }, [open])
  const motionControls = [
    ['Orbit left', 'orbit', -24, 0], ['Orbit right', 'orbit', 24, 0],
    ['Pan left', 'pan', -32, 0], ['Pan right', 'pan', 32, 0],
    ['Zoom in', 'zoom', -110, 0], ['Zoom out', 'zoom', 110, 0],
  ] as const
  return <main className="expedition-ui world-shell" onKeyDown={event => {
    if (open && event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setOpen(false) }
  }}>
    <header className="world-header">
      <div><p>SCOUT COCKPIT</p><h1>World view</h1></div>
      <span className="world-mode">Read-only preview</span>
    </header>
    {open ? <>
      <div className="world-layout">
        <Viewport world={world} view={view} focus={focus} select={select} move={move} close={() => setOpen(false)}
          site={visibleSite} onSite={onSite} siteMode={siteMode} trails={trails} facing={facing} />
        <section className="world-panel" aria-labelledby="contacts-title">
          <h2 id="contacts-title">Contacts</h2>
          <div className="world-contacts">{visibleObjects(world).map(object =>
            <Button key={object.id} variant="secondary" active={selected.id === object.id}
              onClick={() => select(object.id)} onDoubleClick={() => focus(object.id)}>
              <span>{object.label}</span>{' '}<small>{object.kind}</small>
            </Button>)}</div>
          <dl className="world-telemetry" aria-label="Ship-relative telemetry">
            <div><dt>Range from Scout</dt><dd>{readout.format(distanceKm)} km</dd></div>
            <div><dt>Relative speed</dt><dd>{readout.format(relativeSpeedMps)} m/s</dd></div>
            <div><dt>Observation epoch</dt><dd>{readout.format(world.epochS)} s</dd></div>
          </dl>
          <div className="world-primary">
            <Button onClick={() => focus(selected.id)}>Focus selection</Button>
            <Button variant="secondary" onClick={() => focus(world.ship.id)}>Focus Scout</Button>
          </div>
        </section>
      </div>
      <div className="world-overlays">
        <section className="world-panel site-panel" aria-label="Planet-fixed site">
          <h2>Planet-fixed site</h2>
          {visibleSite && <output aria-label="Selected site" data-site-id={visibleSite.siteId}
            data-site-point={JSON.stringify(visibleSite.radialM)}>
            <strong>{siteBody(world, visibleSite)?.label}</strong> · {readout.format(Math.asin(visibleSite.radialM[1] /
              Math.hypot(...visibleSite.radialM)) * 180 / Math.PI)}° latitude · {readout.format(Math.atan2(
              visibleSite.radialM[2], visibleSite.radialM[0]) * 180 / Math.PI)}° longitude
          </output>}
          {selected.surface ? <div className="world-tool-buttons">
            <Button variant="secondary" active={siteMode} onClick={() => { setSiteMode(!siteMode); setFeedback('') }}>Globe pick</Button>
            <Button variant="secondary" onClick={() => {
              const point = facing.current?.(selected.id)
              if (point) onSite(point)
              else setFeedback('Focus the visible globe to select a point.')
            }}>Select facing site</Button>
          </div> : !visibleSite && <p>Select a planet or moon to choose a site.</p>}
          {feedback && <p role="status">{feedback}</p>}
        </section>
        <section className="world-panel trajectory-panel" aria-label="Trajectory overlays">
          <h2>Trajectory overlays</h2>
          <div className="world-tool-buttons">
            <Button variant="secondary" active={shipTrail} onClick={() => setShipTrail(!shipTrail)}><span className="trail-swatch" aria-hidden="true" />Ship forecast</Button>
            <Button variant="secondary" active={bodyTrails} onClick={() => setBodyTrails(!bodyTrails)}><span className="trail-swatch trail-swatch--body" aria-hidden="true" />Body paths</Button>
          </div>
          {(shipTrail || bodyTrails) && <p role="status">{forecast
            ? 'Read-only forecast · up to ' + world.forecast?.horizonS + ' s' : 'Forecast unavailable'}</p>}
        </section>
      </div>
      <div className="world-controls" aria-label="Camera controls">
        {motionControls.map(([label, kind, x, y]) =>
          <Button key={label} variant="secondary" onClick={() => move(kind, x, y)}>{label}</Button>)}
      </div>
      <p className="world-help" id="camera-input">Drag or use arrow keys to orbit. Middle drag or Shift + arrows pans.
        Wheel, pinch or + / − zooms. Double-click or Enter focuses a contact; S selects the facing site.</p>
      <footer className="world-footer">
        <Button variant="secondary" onClick={() => {
          const nextIndex = (index + 1) % snapshots.length
          setCamera(current => reconcileView(snapshots[nextIndex], current))
          setSite(current => siteBody(snapshots[nextIndex], current) ? current : undefined)
          setFeedback('')
          setIndex(nextIndex)
        }}>Next fixture snapshot</Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>Close camera</Button>
      </footer>
    </> : <Button ref={launcher} onClick={() => setOpen(true)}>Open camera</Button>}
  </main>
}

createRoot(document.getElementById('root')!).render(<Preview />)
