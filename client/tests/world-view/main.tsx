import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '../../src/ui/primitives.tsx'
import snapshots from 'virtual:visible-world'
import { focusView, initialView, moveView, reconcileView, telemetry, visibleObject, visibleObjects } from '../../src/worldView/model.ts'
import { readForecast, siteBody, type SiteSelection } from '../../src/worldView/navigation.ts'
import { WorldViewport, type Motion } from '../../src/worldView/WorldViewport.tsx'
import './view.css'

const readout = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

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
        <WorldViewport world={world} view={view} focus={focus} select={select} move={move} close={() => setOpen(false)}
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
