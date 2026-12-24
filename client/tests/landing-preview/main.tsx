import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '../../src/ui/primitives.tsx'
import { createScene } from '../../src/worldView/scene.ts'
import { focusView, initialView } from '../../src/worldView/model.ts'
import { globe, pad, spinRadPerS } from './publication.ts'
import type { Forecast, LandingAuthority } from './authority.ts'
import '../../src/worldView/viewport.css'
import '../world-view/view.css'
import './surface.css'

type State = ReturnType<LandingAuthority['snapshot']>
type Handoff = NonNullable<State['handoff']>
const fixed = (value: number, digits = 2) => value.toFixed(digits)

async function request<T>(operation: string, session?: string, data?: object): Promise<T> {
  const query = session ? '?fixture=' + encodeURIComponent(session) : ''
  const res = await fetch('/__landing/' + operation + query, data ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  } : undefined)
  if (!res.ok) throw new Error('Fixture authority unavailable')
  return res.json()
}

function GlobeView({ state, forecast, select, selected }: {
  state: State; forecast?: Extract<Forecast, { kind: 'ready' }>; select: () => void; selected: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<ReturnType<typeof createScene> | null>(null)
  const [marker, setMarker] = useState<{ left: number; top: number }>()
  const draw = useRef(() => {})
  draw.current = () => {
    if (!scene.current) return
    const world = { ...globe, epochS: state.flight.epochS,
      ship: { ...globe.ship, positionM: state.flight.positionM, velocityMps: state.flight.velocityMps },
      contacts: globe.contacts.map(body => ({ ...body, surface: { ...body.surface!, spinRad: state.flight.epochS * spinRadPerS } })),
    }
    const view = { ...focusView(world, initialView(world), pad.reference.bodyId), yaw: 1.45, pitch: .28 }
    const data = scene.current.draw(world, view, pad, forecast ? [
      { id: 'landing-track', kind: 'ship', positionsM: forecast.trace },
    ] : [])
    setMarker(data.site)
  }
  useLayoutEffect(() => {
    scene.current = createScene(canvas.current!)
    const observer = new ResizeObserver(() => draw.current())
    observer.observe(canvas.current!)
    return () => { observer.disconnect(); scene.current?.dispose(); scene.current = null }
  }, [])
  useLayoutEffect(() => { draw.current() }, [state, forecast])
  return <div className="world-frame landing-globe" role="region" aria-label="Globe site selection">
    <canvas ref={canvas} aria-label="Survey Globe in perspective" />
    {marker && <button className="landing-site-pin" type="button" aria-pressed={selected}
      style={{ left: marker.left + '%', top: marker.top + '%' }} onClick={select}>Survey Basin pad</button>}
  </div>
}

function Surface({ handoff }: { handoff: Handoff }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [x, z] = handoff.approach.localM
  const px = 470 + x * 35, py = 252 - z * 35
  const [pilotEast, pilotNorth] = handoff.spawn.localM
  const pilotX = 470 + pilotEast * 35, pilotY = 252 - pilotNorth * 35
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!
    const dust = ctx.createLinearGradient(0, 0, 960, 500)
    dust.addColorStop(0, '#403e33'); dust.addColorStop(.62, '#6b5940'); dust.addColorStop(1, '#352e26')
    ctx.fillStyle = dust
    ctx.fillRect(0, 0, 960, 500)
    let seed = 1089
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
    for (let i = 0; i < 2800; i++) {
      ctx.fillStyle = i % 2 ? '#342b2370' : '#bba17d38'
      const sx = next() * 960, sy = next() * 500
      const size = 1 + next() * 3
      ctx.fillRect(sx, sy, size * 2, size)
    }
    ctx.lineWidth = 34
    ctx.strokeStyle = '#19272b55'
    ctx.strokeRect(260, 77, 420, 350)
    ctx.fillStyle = '#243337'
    ctx.fillRect(260, 77, 420, 350)
    ctx.setLineDash([13, 8])
    ctx.lineWidth = 2
    ctx.strokeStyle = '#ae9a66'
    ctx.strokeRect(279, 96, 382, 312)
    ctx.setLineDash([])
    ctx.fillStyle = '#747e70'
    ctx.fillRect(450, 132, 40, 9)
    ctx.fillRect(450, 363, 40, 9)
    ctx.fillStyle = '#183342'
    ctx.beginPath(); ctx.ellipse(px + 13, py + 18, 75, 48, -.2, 0, Math.PI * 2); ctx.fill()
    ctx.save()
    ctx.translate(px, py)
    ctx.fillStyle = '#899390'
    ctx.strokeStyle = '#101d25'
    ctx.lineWidth = 4
    ctx.beginPath()
    for (const [vx, vy] of [[-70, -19], [-34, -28], [8, -37], [58, -25], [71, 0], [58, 25], [8, 37], [-34, 28], [-70, 19]]) {
      ctx.lineTo(vx, vy)
    }
    ctx.closePath(); ctx.fill(); ctx.stroke()
    ctx.fillStyle = '#3d5f64'
    ctx.beginPath(); ctx.ellipse(40, 0, 19, 15, 0, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = '#283a3c'
    ctx.fillRect(-72, -22, 18, 15); ctx.fillRect(-72, 7, 18, 15)
    ctx.fillStyle = '#b79a68'
    ctx.fillRect(-20, -24, 5, 48)
    ctx.restore()
  }, [px, py])
  return <section className="surface-frame" aria-label="Overhead 2D site" data-handoff={handoff.id} data-landing-frame={handoff.approach.frameId}>
    <canvas width={960} height={500} ref={canvas} aria-label="Survey Basin landing pad and Scout" />
    <span className="surface-pilot" role="img" aria-label="Scout pilot" data-spawn={handoff.spawn.id} data-spawn-point={JSON.stringify(handoff.spawn.localM)}
      style={{ left: pilotX / 9.6 + '%', top: pilotY / 5 + '%' }}>●</span>
    <span className="surface-label" style={{ left: px / 9.6 + '%', top: (py - 59) / 5 + '%' }}>Scout</span>
    <span className="surface-site-label">SURVEY BASIN · PAD 01</span>
  </section>
}

function App() {
  const [session, setSession] = useState<string>()
  const [state, setState] = useState<State>()
  const [selected, setSelected] = useState(false)
  const [forecast, setForecast] = useState<Forecast>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const selectedSite = () => { setSelected(true); setForecast(undefined) }
  const failed = () => setError('Fixture authority unavailable')
  useEffect(() => {
    const id = new URL(location.href).searchParams.get('fixture')
    if (id) {
      setSession(id)
      void request<State>('state', id).then(setState, failed)
    } else {
      void request<{ id: string; state: State }>('session', undefined, {}).then(result => {
        const url = new URL(location.href)
        url.searchParams.set('fixture', result.id)
        history.replaceState(null, '', url)
        setSession(result.id)
        setState(result.state)
      }, failed)
    }
  }, [])

  const live = state?.phase === 'approach' || state?.phase === 'cancelled' || state?.phase === 'blackout'
  useEffect(() => {
    if (!session || !live) return
    let disposed = false
    let timer: number
    const poll = async () => {
      try {
        const current = await request<State>('state', session)
        if (disposed) return
        setState(current)
        if (current.phase !== 'landed' && current.phase !== 'failed') timer = window.setTimeout(poll, 125)
      } catch { if (!disposed) failed() }
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer) }
  }, [session, live])

  const handoff = state?.handoff
  const site = handoff?.site ?? state?.selectedSite ?? (selected ? pad : undefined)
  const ready = forecast?.kind === 'ready' ? forecast : undefined
  const pending = async (action: () => Promise<void>) => {
    setBusy(true)
    try { await action() } catch { failed() } finally { setBusy(false) }
  }
  return <main className="expedition-ui world-shell landing-shell">
    <header className="world-header">
      <div><p>{handoff ? 'SURFACE EXPEDITION' : 'SCOUT COCKPIT'}</p><h1>{handoff ? 'Survey Basin' : 'Orbital landing'}</h1></div>
      <span className="world-mode">Isolated fixture</span>
    </header>
    {error && <p role="alert">{error}</p>}
    {state && <div className="world-layout landing-layout">
      {handoff ? <Surface handoff={handoff} /> :
        <GlobeView selected={Boolean(site)} select={selectedSite} forecast={ready} state={state} />}
      <section className="world-panel landing-panel" aria-labelledby="landing-title">
        <h2 id="landing-title">{handoff ? 'Touchdown verified' : 'Landing plan'}</h2>
        {!site && <p>Select the survey pad on the globe.</p>}
        {site && <div className="landing-identity" data-site-id={site.siteId} data-site-point={JSON.stringify(site.radialM)}>
          Survey Basin pad <small>Published site v{site.reference.version}</small>
        </div>}
        <dl className="world-telemetry">
          <div><dt>Flight phase</dt><dd>{state.phase}</dd></div>
          <div><dt>Mission elapsed</dt><dd>{fixed(state.flight.epochS)} s</dd></div>
          <div><dt>Energy spent</dt><dd>{fixed(state.spentQ / 60)} J</dd></div>
          {handoff ? <>
            <div><dt>Surface-relative speed</dt><dd>{fixed(handoff.approach.relativeMps, 3)} m/s</dd></div>
            <div><dt>Vertical speed</dt><dd>{fixed(handoff.approach.verticalMps, 3)} m/s</dd></div>
          </> : ready && <>
            <div><dt>Forecast duration</dt><dd>{fixed(ready.durationS)} s</dd></div>
            <div><dt>Reserved energy</dt><dd>{fixed(ready.reserveQ / 60)} J</dd></div>
          </>}
        </dl>
        {forecast?.kind === 'refused' && <p role="status">Approach unavailable · {forecast.reason}</p>}
        {state.failure && <p role="status">{state.failure === 'unsafe-contact' ? 'Unsafe contact' : 'Approach suspended'}</p>}
        {handoff ? <p className="landing-status" role="status">2D surface access enabled</p> :
          <div className="world-primary">
            {state.phase === 'orbit' && <>
              {!selected && <Button variant="secondary" onClick={selectedSite}>Select survey site</Button>}
              {selected && <Button pending={busy} onClick={() => void pending(async () => {
                setForecast(await request<Forecast>('forecast', session, { site: pad }))
              })}>Review approach</Button>}
              {ready && <Button pending={busy} onClick={() => void pending(async () => {
                const result = await request<{ forecast: Forecast; state: State }>('approve', session, { site: pad, approved: true })
                setForecast(result.forecast); setState(result.state)
              })}>Approve landing</Button>}
            </>}
            {state.phase === 'approach' && <Button variant="secondary" pending={busy} onClick={() => void pending(async () => {
              setState(await request<State>('cancel', session, {}))
            })}>Cancel approach</Button>}
          </div>}
      </section>
    </div>}
  </main>
}
createRoot(document.getElementById('root')!).render(<App />)
