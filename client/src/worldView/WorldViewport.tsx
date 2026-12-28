import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { formatDistance } from '../metricFormat.ts'
import { createScene, type Marker } from './scene.ts'
import { moveView, visibleObject, type VisibleWorld, type ViewState } from './model.ts'
import type { SiteSelection, Trajectory } from './navigation.ts'
import { report } from '../clientLog.ts'
import './viewport.css'

export type Motion = Parameters<typeof moveView>[1]
type Point = { x: number; y: number }

/** The camera, its input and the labels of everything in view. It never commands the ship. */
export function WorldViewport({ world, view, select, focus, move, close, site, onSite, siteMode = false, trails, facing }: {
  world: VisibleWorld; view: ViewState; select: (id: string) => void; focus: (id: string) => void
  move: (kind: Motion, x: number, y?: number) => void; close: () => void
  trails: readonly Trajectory[]
  /** Only where a site can be chosen. */
  site?: SiteSelection; onSite?: (site: SiteSelection) => void; siteMode?: boolean
  facing?: RefObject<((id: string) => SiteSelection | undefined) | null>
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
    try { scene.current = createScene(drawingSurface) } catch (error) { report('error', '3D view unavailable', {}, error); setUnavailable(true) }
    if (facing) facing.current = id => scene.current?.facingSite(id)
    const resize = new ResizeObserver(() => draw.current())
    resize.observe(box)
    return () => { resize.disconnect(); scene.current?.dispose(); scene.current = null; if (facing) facing.current = null }
  }, [facing])
  // Reports can arrive faster than a slow device draws. One picture per frame, of the latest state, keeps the page responsive.
  const requested = useRef(0)
  useEffect(() => {
    requested.current ||= requestAnimationFrame(() => { requested.current = 0; draw.current() })
  }, [world, view, site, trails])
  useEffect(() => () => { cancelAnimationFrame(requested.current); requested.current = 0 }, [])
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
    else if (onSite && event.key.toLowerCase() === 's') {
      const point = facing?.current?.(view.selectedId)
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
        if (siteMode && onSite) {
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
      <span>View distance</span><output>{formatDistance(Math.exp(view.logDistance))}</output>
    </div>
  </div>
}
