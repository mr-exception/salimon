import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { useExpeditionAudio } from '../audio/ExpeditionAudio.tsx'
import { acceptsFlightShortcut, NavigationInput, panAxisForCode } from '../input.ts'
import { usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { FeedbackScope, StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import { onlineText } from '../ui/interfaceText.ts'
import { cockpitDark, dangersOf } from './condition.ts'
import { ConnectionLost, NoStart, OnlineConnection, type OnlineStatus, type SessionState } from './connection.ts'
import { OnlineControls, type PickedObject } from './OnlineControls.tsx'
import { ObjectCommands } from './objectCommands.ts'
import { objectAt } from './objects.ts'
import { NavigationChart } from './chart.ts'
import { Notebook } from './notebook.ts'
import { LeaveDialog, OnlineSettingsDialog } from './OnlineOverlays.tsx'
import { OnlineScene } from './OnlineScene.tsx'
import { OnlineSession, type OnlineFrame } from './session.ts'
import { ShipRequests } from './shipRequests.ts'
import { OnlineSound, silence } from './sound.ts'
import { report } from '../clientLog.ts'
import '../topDown.css'
import './online.css'

interface WorldProps {
  /** Exact HTTPS origin of Core. */
  readonly origin: string
  readonly session: () => Promise<SessionState>
  readonly onMenu: () => void
}

interface Shown { readonly frame?: OnlineFrame; readonly sound?: ReturnType<OnlineSound['hear']>; readonly nowMs: number }

function heading({ controls }: NavigationInput): Point2 {
  return [Number(controls.right) - Number(controls.left), Number(controls.down) - Number(controls.up)]
}

/** The shared world of one signed-in player. Nothing here can continue without Core. */
export function OnlineWorld({ origin, session, onMenu }: WorldProps) {
  const [client, setClient] = useState<{ readonly online: OnlineSession; readonly commands: ObjectCommands; readonly requests: ShipRequests; readonly notebook: Notebook; readonly chart: NavigationChart }>()
  const online = client?.online
  const input = useRef(new NavigationInput()).current
  const [shown, setShown] = useState<Shown>({ nowMs: 0 })
  const [status, setStatus] = useState<OnlineStatus>({ kind: 'connecting', returning: false })
  const [picked, setPicked] = useState<PickedObject>()
  const [leaving, setLeaving] = useState(false)
  const [settings, setSettings] = useState(false)
  const [refused, setRefused] = useState(false)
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
      setLeaving(false)
      setSettings(false)
    })
    connection.connect()
    setClient({ online: next, commands: new ObjectCommands(next), requests: new ShipRequests(connection), notebook: new Notebook(connection), chart: new NavigationChart(connection) })
    return () => connection.close()
  }, [origin, session, input])

  useEffect(() => {
    if (!online) return
    const sound = new OnlineSound()
    let request = requestAnimationFrame(function draw(nowMs) {
      const frame = online.frame(nowMs, heading(input))
      // The last picture stays behind a notice. It never moves on without Core.
      if (frame) setShown({ frame, sound: sound.hear(frame, nowMs), nowMs })
      request = requestAnimationFrame(draw)
    })
    return () => cancelAnimationFrame(request)
  }, [online, input])

  // What was chosen on one planet means nothing on the next.
  const { world } = shown.frame?.view ?? {}
  useEffect(() => { setPicked(undefined); client?.commands.clear() }, [world, client])

  const live = status.kind === 'live'
  const binding = online?.connection.binding, own = client?.requests.state().self
  const { frame } = shown
  /** A lost connection only interrupts. The last character is gone once play has ended. */
  const playing = live || (status.kind === 'connecting' || status.kind === 'offline') && status.returning
  // Many frames show the same dangers, and an open window follows only their change.
  const dangers = playing ? dangersOf(own, cockpitDark(own, frame?.own.posture)) : [], said = dangers.map(({ text }) => text).join()
  const warnings = useMemo(() => dangers, [said])
  const audio = useExpeditionAudio({ ...(shown.sound ?? silence), enabled: true, active: live && !!frame, view: playing ? 'world' : 'ended' })
  const stop = () => { input.clear(); client?.commands.clear(); online?.halt() }
  const leave = () => {
    setPending(true)
    setRefused(false)
    online?.connection.leave()
      // The answer can come after a break, which closed the dialog.
      .then(({ status }) => { if (status !== 'accepted') { setRefused(true); setLeaving(true) } }, ignoreLoss)
      .finally(() => setPending(false))
  }

  const act = useRef({ live, walk: () => {} })
  act.current = { live, walk: () => { client?.requests.clear(); client?.commands.clear() } }
  useEffect(() => {
    const drop = () => {
      if (heading(input).some(Boolean)) online?.halt()
      input.clear()
      client?.commands.stop()
    }
    const down = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || !act.current.live || !acceptsFlightShortcut(event.target)) return
      const axis = panAxisForCode(event.code)
      if (axis) { act.current.walk(); input.press(event.code, axis) }
      else if (event.code === 'Escape') { input.clear(); client?.commands.clear(); online?.halt() }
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
  }, [online, client, input])

  return <div className="expedition-ui" data-interface-motion={graphics.preferences.interfaceMotion} data-ui-scale={player.preferences.uiScale}><FeedbackScope messages={warnings}>
    <main className="top-down-app" data-surface-bound={String(!frame || frame.own.spot.space === 'ground')} data-online-status={status.kind}>
      <h1 className="top-down-sr-only">Salimon online</h1>
      <section className="top-down-stage" inert={!live}>
        {client && frame && <OnlineScene frame={frame} notebook={client.notebook} nowMs={shown.nowMs} quality={graphics.quality} reducedMotion={player.reducedMotion}
          walk={online?.walk} onPoint={(spot, screen) => {
            if (!online || !live || !frame) return
            // An object only opens its menu. Everything else is a place to walk to.
            const object = objectAt(frame.view, spot)
            if (object) { setPicked({ object, ...screen }); return }
            if (frame.own.posture === 'seated') return
            input.clear()
            client?.requests.clear()
            client?.commands.clear()
            online.walkTo(spot)
          }} />}
      </section>
      {client && frame && playing && <OnlineControls online={client.online} commands={client.commands} picked={picked} onPicked={setPicked} requests={client.requests} notebook={client.notebook} chart={client.chart} frame={frame} live={live} onCue={audio.playInterface}
        quiet={settings || leaving} showTips={player.preferences.showContextualGuidance} showHints={player.preferences.showControlHints} onStop={stop} onSettings={() => { stop(); setSettings(true) }} onLeave={() => { stop(); setRefused(false); setLeaving(true) }} />}
      {!live && online && <Notice status={status} connection={online.connection} onMenu={onMenu} />}
    </main>
    {settings && <OnlineSettingsDialog audio={audio} graphics={graphics} player={player} onClose={() => setSettings(false)} />}
    <LeaveDialog open={leaving} refused={refused} pending={pending} onLeave={leave} onStay={() => setLeaving(false)}
      cost={binding?.podId === null ? onlineText.leaveWithoutPod : own?.podOffer && own.podOffer.podId === own.podId ? onlineText.leaveAfterOffer : ''} />
  </FeedbackScope></div>
}

/** A receipt that never came says nothing. The next snapshot shows what happened. */
function ignoreLoss(error: unknown) { if (!(error instanceof ConnectionLost)) throw error }

function Notice({ status, connection, onMenu }: { status: OnlineStatus; connection: OnlineConnection; onMenu: () => void }) {
  const [refused, setRefused] = useState<string>()
  const [creating, setCreating] = useState(false)
  const show = (title: string, message: string, actions?: ReactNode) =>
    <section className="ui-panel ui-panel--equipment online-notice" aria-labelledby="online-notice">
      <h2 id="online-notice">{title}</h2>
      <StatusMessage>{message}</StatusMessage>
      {actions && <div className="online-notice__actions">{actions}</div>}
    </section>
  const account = <Button variant="secondary" onClick={onMenu}>{onlineText.mainMenu}</Button>
  const again = (label: string) => <Button onClick={() => connection.connect()}>{label}</Button>

  switch (status.kind) {
    case 'live': return null
    case 'connecting': return show(status.returning ? onlineText.returning : onlineText.connecting, onlineText.connectingDetail, account)
    case 'offline': return show(status.returning ? onlineText.lost : onlineText.unavailable, status.returning ? onlineText.grace : onlineText.retrying,
      <>{again(onlineText.retry)}{account}</>)
    case 'no-character': return show(status.cause ? onlineText.died : onlineText.newCharacter, refused ?? (status.cause === 'hazard' ? onlineText.diedOutside : status.cause === 'reassigned' ? onlineText.diedInPod : status.cause === 'unassigned' ? onlineText.diedUnassigned : onlineText.newCharacterDetail), <>
      <Button pending={creating} onClick={() => {
        setCreating(true)
        setRefused(undefined)
        connection.begin().catch((error: unknown) => { if (!(error instanceof ConnectionLost)) {
          report('warn', 'character not created', {}, error)
          setRefused(error instanceof NoStart ? onlineText.noStart(error.retryAfterS) : onlineText.createRefused)
        } }).finally(() => setCreating(false))
      }}>{onlineText.create}</Button>{account}</>)
    case 'ended': {
      const [title, message] = onlineText.ended[status.reason]
      const actions = {
        anonymous: account, ineligible: account, replaced: <>{again(onlineText.playHere)}{account}</>,
        incompatible: <Button onClick={() => location.reload()}>{onlineText.reload}</Button>, left: <>{again(onlineText.enterAgain)}{account}</>, asleep: <>{again(onlineText.enterAgain)}{account}</>,
      }
      return show(title, message, actions[status.reason])
    }
  }
}
