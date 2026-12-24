import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { acceptsFlightShortcut, NavigationInput, panAxisForCode } from '../input.ts'
import { usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, Dialog } from '../ui/primitives.tsx'
import { onlineText } from '../ui/interfaceText.ts'
import { ConnectionLost, OnlineConnection, type OnlineStatus, type SessionState } from './connection.ts'
import { OnlineScene } from './OnlineScene.tsx'
import { OnlineSession, type OnlineFrame } from './session.ts'
import { atEdge, doorInReach } from './world.ts'
import '../topDown.css'
import './online.css'

interface WorldProps {
  /** Exact HTTPS origin of Core. */
  readonly origin: string
  readonly session: () => Promise<SessionState>
  readonly onAccount: () => void
}

interface Shown { readonly frame?: OnlineFrame; readonly nowMs: number }

function heading({ controls }: NavigationInput): Point2 {
  return [Number(controls.right) - Number(controls.left), Number(controls.down) - Number(controls.up)]
}

/** The shared world of one signed-in player. Nothing here can continue without Core. */
export function OnlineWorld({ origin, session, onAccount }: WorldProps) {
  const [online, setOnline] = useState<OnlineSession>()
  const input = useRef(new NavigationInput()).current
  const [shown, setShown] = useState<Shown>({ nowMs: 0 })
  const [status, setStatus] = useState<OnlineStatus>({ kind: 'connecting', returning: false })
  const [feedback, setFeedback] = useState('')
  const [leaving, setLeaving] = useState(false)
  const [pending, setPending] = useState(false)
  const graphics = useWorldGraphics()
  const player = usePlayerPreferences()

  useEffect(() => {
    const connection = new OnlineConnection({ origin, session })
    const next = new OnlineSession(connection, () => input.clear())
    connection.subscribe(() => {
      setStatus(connection.status)
      if (connection.live) return
      // Held keys must be pressed again after a break, so nobody walks off on return.
      input.clear()
      setFeedback('')
      setLeaving(false)
    })
    connection.connect()
    setOnline(next)
    return () => connection.close()
  }, [origin, session, input])

  useEffect(() => {
    if (!online) return
    let request = requestAnimationFrame(function draw(nowMs) {
      const frame = online.frame(nowMs, heading(input))
      // The last picture stays behind a notice. It never moves on without Core.
      if (frame) setShown({ frame, nowMs })
      request = requestAnimationFrame(draw)
    })
    return () => cancelAnimationFrame(request)
  }, [online, input])

  const live = status.kind === 'live'
  const { frame } = shown
  const door = live && frame?.own.posture === 'standing' ? doorInReach(frame.own.spot, frame.view.scouts) : undefined
  const useDoor = () => {
    if (!online || !door || pending) return
    setPending(true)
    setFeedback('')
    online.connection.request({ kind: 'interact', action: door.closed ? 'open' : 'close', targetId: door.id + ':entry' }, crypto.randomUUID())
      .then(({ status }) => { if (status !== 'accepted') setFeedback(onlineText.doorRefused) }, ignoreLoss)
      .finally(() => setPending(false))
  }
  const leave = () => {
    setPending(true)
    online?.connection.leave(crypto.randomUUID())
      .then(({ status }) => { if (status !== 'accepted') { setLeaving(false); setFeedback(onlineText.leaveRefused) } }, ignoreLoss)
      .finally(() => setPending(false))
  }

  const act = useRef({ useDoor, live })
  act.current = { useDoor, live }
  useEffect(() => {
    const drop = () => {
      if (heading(input).some(Boolean)) online?.halt()
      input.clear()
    }
    const down = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || !act.current.live || !acceptsFlightShortcut(event.target)) return
      const axis = panAxisForCode(event.code)
      if (axis) input.press(event.code, axis)
      else if (event.code === 'KeyE') act.current.useDoor()
      else if (event.code === 'Escape') { input.clear(); online?.halt() }
    }
    const up = (event: KeyboardEvent) => input.release(event.code)
    const hidden = () => { if (document.hidden) drop() }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', drop)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', drop)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [online, input])

  const hint = door && (door.closed ? onlineText.openDoor : onlineText.closeDoor)
  const situation = !live || !frame ? '' : frame.view.self?.route === 'failed' ? onlineText.routeFailed : atEdge(frame.own.spot) ? onlineText.edge : ''
  return <div className="expedition-ui" data-interface-motion={graphics.preferences.interfaceMotion} data-ui-scale={player.preferences.uiScale}>
    <main className="top-down-app" data-surface-bound={String(!frame || frame.own.spot.space === 'ground')} data-online-status={status.kind}>
      <h1 className="top-down-sr-only">Salimon online</h1>
      <section className="top-down-stage" inert={!live}>
        {frame && <OnlineScene frame={frame} nowMs={shown.nowMs} quality={graphics.quality} reducedMotion={player.reducedMotion}
          destination={online?.destination} onGround={spot => {
            if (!online || !live || !frame || frame.own.posture === 'seated') return
            input.clear()
            setFeedback('')
            online.walkTo(spot)
          }} />}
      </section>
      {live && <>
        <div className="online-menu"><Button variant="secondary" onClick={() => { input.clear(); online?.halt(); setLeaving(true) }}>{onlineText.leave}</Button></div>
        <div className="top-down-bottom">
          <aside className="top-down-interaction" aria-label="Nearby interaction">
            <div><p data-prompt="" hidden={!hint}>{hint && `Aft boarding door · ${hint} [E]`}</p>
              <StatusMessage>{feedback || situation}</StatusMessage></div>
            {hint && <button disabled={pending} onClick={event => { useDoor(); event.currentTarget.blur() }}>{hint}</button>}
          </aside>
          {player.preferences.showControlHints && <footer><p>Right-click ground to walk · <strong>W A S D</strong> Walk · <strong>E</strong> Use door · <strong>Esc</strong> Stop</p></footer>}
        </div>
      </>}
      {!live && online && <Notice status={status} connection={online.connection} onAccount={onAccount} />}
    </main>
    <Dialog open={leaving} title={onlineText.leaveTitle} initialFocus="heading" dismissLabel={onlineText.stay} onDismiss={() => setLeaving(false)}
      actions={<Button variant="danger" pending={pending} onClick={leave}>{onlineText.leave}</Button>}>
      <p>{onlineText.leaveWarning}</p>
    </Dialog>
  </div>
}

/** A receipt that never came says nothing. The next snapshot shows what happened. */
function ignoreLoss(error: unknown) { if (!(error instanceof ConnectionLost)) throw error }

function Notice({ status, connection, onAccount }: { status: OnlineStatus; connection: OnlineConnection; onAccount: () => void }) {
  const [refused, setRefused] = useState(false)
  const [creating, setCreating] = useState(false)
  const show = (title: string, message: string, actions?: ReactNode) =>
    <section className="ui-panel online-notice" aria-labelledby="online-notice">
      <h2 id="online-notice">{title}</h2>
      <StatusMessage>{message}</StatusMessage>
      {actions && <div className="online-notice__actions">{actions}</div>}
    </section>
  const account = <Button variant="secondary" onClick={onAccount}>{onlineText.account}</Button>
  const again = (label: string) => <Button onClick={() => connection.connect()}>{label}</Button>

  switch (status.kind) {
    case 'live': return null
    case 'connecting': return show(status.returning ? onlineText.returning : onlineText.connecting, onlineText.connectingDetail, account)
    case 'offline': return show(status.returning ? onlineText.lost : onlineText.unavailable, status.returning ? onlineText.grace : onlineText.retrying,
      <>{again(onlineText.retry)}{account}</>)
    case 'no-character': return show(status.cause ? onlineText.died : onlineText.newCharacter, refused ? onlineText.createRefused : onlineText.newCharacterDetail, <>
      <Button pending={creating} onClick={() => {
        setCreating(true)
        setRefused(false)
        connection.begin().catch((error: unknown) => { if (!(error instanceof ConnectionLost)) setRefused(true) }).finally(() => setCreating(false))
      }}>{onlineText.create}</Button>{account}</>)
    case 'ended': {
      const [title, message] = onlineText.ended[status.reason]
      const actions = {
        anonymous: account, ineligible: account, replaced: <>{again(onlineText.playHere)}{account}</>,
        incompatible: <Button onClick={() => location.reload()}>{onlineText.reload}</Button>, left: <>{again(onlineText.enterAgain)}{account}</>,
      }
      return show(title, message, actions[status.reason])
    }
  }
}
