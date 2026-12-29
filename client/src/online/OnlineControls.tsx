import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { GATHERING_TOOL_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { acceptsFlightShortcut } from '../input.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import { HelpIcon, LeaveIcon, MenuIcon, PodIcon, SettingsIcon } from '../ui/icons.tsx'
import { releaseClick } from '../ui/interaction.ts'
import { Button, KeyHint } from '../ui/primitives.tsx'
import { FirstUseTip } from '../FirstUseGuide.tsx'
import { itemName } from './cargo.ts'
import { cockpitDark } from './condition.ts'
import { ConnectionLost } from './connection.ts'
import { OnlineBenchPanel } from './OnlineBenchPanel.tsx'
import { OnlineCockpitPanel, OnlineFlightStatus } from './OnlineCockpitPanel.tsx'
import { OnlineCorePanel } from './OnlineCorePanel.tsx'
import { OnlineEquipmentPanel } from './OnlineEquipmentPanel.tsx'
import { OnlineFabricatorPanel } from './OnlineFabricatorPanel.tsx'
import { HudFold, HudIcon, OnlineGathering, OnlineInventory, OnlineVitals } from './OnlineHud.tsx'
import { OnlineHelp, useOnlineGuide } from './OnlineHelp.tsx'
import { OnlineLockerPanel } from './OnlineLockerPanel.tsx'
import { OnlineLootPanel } from './OnlineLootPanel.tsx'
import { OnlineGuidance, OnlineNotebookPanel } from './OnlineNotebookPanel.tsx'
import { OnlinePodPanel } from './OnlinePodPanel.tsx'
import { OnlineStoragePanel } from './OnlineStoragePanel.tsx'
import { OnlineTradePanel } from './OnlineTradePanel.tsx'
import { OnlineTransferPanel } from './OnlineTransferPanel.tsx'
import { Lifetime } from './Lifetime.tsx'
import { onlineGuide } from './guide.ts'
import type { NavigationChart } from './chart.ts'
import type { Notebook } from './notebook.ts'
import type { OnlineFrame, OnlineSession } from './session.ts'
import type { ShipRequests } from './shipRequests.ts'
import { RetryAction, useOutcomeCue, type OnlinePanelProps } from './usePanel.tsx'
import { usesInReach, type Use } from './uses.ts'
import { atEdge } from './world.ts'

// The world is drawn many times a second. An open panel only follows its own state.
const panels = {
  storage: memo(OnlineStoragePanel), core: memo(OnlineCorePanel), fabricator: memo(OnlineFabricatorPanel),
  cockpit: memo(OnlineCockpitPanel), bench: memo(OnlineBenchPanel), equipment: memo(OnlineEquipmentPanel), loot: memo(OnlineLootPanel), locker: memo(OnlineLockerPanel),
  pod: memo(OnlinePodPanel), notebook: memo(OnlineNotebookPanel), transfer: memo(OnlineTransferPanel), trade: memo(OnlineTradePanel),
} as const
const fixtureNames = { storage: 'Scout Storage', core: 'Energy Core', fabricator: 'Fabricator', bench: 'Gear Crafting Bench', cockpit: 'Scout cockpit', locker: 'Utility locker' } as const

const noTool = 'You carry no gathering tool. Take one from Scout Storage, or make one at the Fabricator from 1 Banded mineral.'

function describe(use: Use): readonly [name: string, action: string] {
  switch (use.kind) {
    case 'door': return use.across ? ['Door of the other Scout', use.closed ? onlineText.openOtherDoor : onlineText.closeOtherDoor] : ['Aft boarding door', use.closed ? onlineText.openDoor : onlineText.closeDoor]
    case 'fixture': return [fixtureNames[use.fixture], `Open ${fixtureNames[use.fixture]}`]
    case 'pod': return ['Stasis pod', 'Open Stasis pod']
    case 'trade': return ['Another traveler', 'Trade']
    case 'loot': return ['Dropped belongings', 'Search dropped belongings']
    case 'outcrop': return [itemName(use.itemId), `Gather ${itemName(use.itemId)}`]
  }
}

const hints = [['Right-click · W A S D', 'Walk'], ['E', 'Use'], ['I', 'Equipment'], ['M', 'Notebook'], ['F1', 'Help'], ['Esc', 'Stop']] as const

/** Everything that the player does besides walking. */
export function OnlineControls({ online, requests, notebook, chart, frame, live, quiet, showTips, showHints, onCue, onStop, onSettings, onLeave }: {
  online: OnlineSession; requests: ShipRequests; notebook: Notebook; chart: NavigationChart; frame: OnlineFrame; live: boolean; showHints: boolean
  /** Another dialog needs the player's attention. */
  quiet: boolean
  showTips: boolean
  onCue: NonNullable<OnlinePanelProps['onCue']>
  /** Stand still, so that a use is not walked away from. */
  onStop: () => void; onSettings: () => void; onLeave: () => void
}) {
  const state = useSyncExternalStore(requests.subscribe, requests.state)
  const [open, setOpen] = useState<keyof typeof panels>()
  // An open panel sounds its own outcomes.
  useOutcomeCue(state, open ? undefined : onCue)
  const close = useCallback(() => setOpen(undefined), [])
  const { self } = frame.view
  const [help, setHelp] = useState(false)
  // A lost connection has its own notice.
  useEffect(() => { if (!live) setHelp(false) }, [live])
  const working = self?.gathering?.targetId
  const uses = live && !open ? usesInReach(frame).filter(use => use.kind !== 'outcrop' || use.id !== working) : []

  const guide = useOnlineGuide({ frame, state, uses, open, help, enabled: showTips })
  const tip = live && !open && !help && !quiet ? guide.topic : undefined
  const askHelp = () => { onStop(); setHelp(true) }

  const show = (panel: keyof typeof panels) => {
    onStop()
    requests.clear()
    setOpen(panel)
  }
  const act = async (use: Use) => {
    if (use.kind === 'fixture') { show(use.fixture); return }
    if (use.kind === 'loot' || use.kind === 'pod' || use.kind === 'trade') { show(use.kind); return }
    if (use.kind === 'door') {
      requests.send({ kind: 'interact', action: use.closed ? 'open' : 'close', targetId: use.shipId + ':entry' }, '')
      return
    }
    onStop()
    const denial = self?.cargo?.items[GATHERING_TOOL_ID] ? undefined : noTool
    // The tool is taken in hand first. That can be repeated without effect.
    if (!denial && !self?.gathering) {
      try { await online.connection.request({ kind: 'interact', action: 'equip-tool', targetId: GATHERING_TOOL_ID }, online.connection.newOperationId()) }
      catch (error) { if (error instanceof ConnectionLost) return; throw error }
    }
    requests.send({ kind: 'interact', action: 'gather', targetId: use.id }, '', denial)
  }

  const keys = useRef<(code: string) => void>(() => {})
  keys.current = code => {
    if (!live || open || help || quiet) return
    if (code === 'KeyE' && uses[0]) void act(uses[0])
    else if (code === 'KeyI') show('equipment')
    else if (code === 'KeyM') show('notebook')
    else if (code === 'F1') askHelp()
  }
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || !acceptsFlightShortcut(event.target)) return
      if (event.code === 'F1') event.preventDefault()
      keys.current(event.code)
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [])

  const Panel = open && panels[open]
  const situation = self?.route === 'failed' ? onlineText.routeFailed : atEdge(frame.own.spot, frame.view.chart) ? onlineText.edge : ''
  // A quick answer needs no notice that it is awaited.
  const answer = open || state.phase === 'waiting' ? '' : state.message
  /** A choice in the menu. With the keyboard, the focus goes back to the menu button first, so that the window returns it there. */
  const choice = (close: () => void, action: () => void) => (event: MouseEvent<HTMLButtonElement>) => { releaseClick(event); close(); action() }
  return <>
    {live && <div className="online-hud">
      <OnlineVitals self={self} darkCockpit={cockpitDark(self, frame.own.posture)} />
      <div className="online-hud__side">
        <OnlineInventory state={state} requests={requests} onEquipment={() => show('equipment')}>
          <Button variant="secondary" aria-keyshortcuts="M" onClick={event => { releaseClick(event); show('notebook') }}>Notebook <KeyHint>M</KeyHint></Button>
          <HudFold label={onlineText.menu} title={onlineText.menu} icon={<MenuIcon />}>{close => <>
            <Button variant="secondary" aria-keyshortcuts="F1" onClick={choice(close, askHelp)}><HudIcon><HelpIcon /></HudIcon>{onlineText.help} <KeyHint>F1</KeyHint></Button>
            <Button variant="secondary" onClick={choice(close, () => show('transfer'))}><HudIcon><PodIcon /></HudIcon>Stasis transfer</Button>
            <Button variant="secondary" onClick={choice(close, onSettings)}><HudIcon><SettingsIcon /></HudIcon>{menuText.settings}</Button>
            <Button variant="danger" onClick={choice(close, onLeave)}><HudIcon><LeaveIcon /></HudIcon>{onlineText.leave}</Button>
          </>}</HudFold>
          {self?.trade && <Button onClick={event => { releaseClick(event); show('trade') }}>{self.trade.state === 'invited' ? 'Someone wants to trade' : 'Go on trading'}</Button>}
          {self?.transferRequest && <Button onClick={event => { releaseClick(event); show('transfer') }}>Someone offers you a pod</Button>}
        </OnlineInventory>
        <OnlineGuidance notebook={notebook} guidance={self?.guidance} />
      </div>
      {tip && <div className="ui-context online-hud__tip" data-long={onlineGuide.topics[tip].text.length > 600 || undefined}><FirstUseTip topic={onlineGuide.topics[tip]} onDismiss={() => guide.dismiss(tip)} /></div>}
      <div className="online-hud__actions">
        {state.scout?.flight && <OnlineFlightStatus scout={state.scout} flight={state.scout.flight} held={state.scout.owned && !!self?.ship?.autopilot?.held} />}
        <OnlineGathering gathering={self?.gathering} itemId={working && frame.view.objects.get(working)?.deposit?.itemId} onStop={targetId => requests.send({ kind: 'interact', action: 'stop-gathering', targetId }, '')} />
        <aside className="ui-context online-hud__nearby" aria-label="Nearby interaction">
          {self?.wreck && <Lifetime of={self.wreck} name="Wreck" state={state} />}
          <StatusMessage priority={state.phase === 'refused' || state.phase === 'unanswered' ? 'error' : 'status'}>{answer || situation}</StatusMessage>
          {/* The first one answers to E. */}
          {uses.length > 0 && <ul aria-label="In reach">{uses.map((use, i) => {
            const [name, action] = describe(use), key = use.kind === 'outcrop' ? use.id : name
            return <li key={key}><Button variant={i ? 'secondary' : 'primary'} aria-label={action} aria-keyshortcuts={i ? undefined : 'E'} title={name}
              onClick={event => { releaseClick(event); void act(use) }}>{!i && <KeyHint>E</KeyHint>} {action}{!action.includes(name) && <small>{name}</small>}</Button></li>
          })}</ul>}
          {!open && <RetryAction requests={requests} state={state} />}
        </aside>
        {showHints && <footer className="ui-context">{hints.map(([keys, action]) => <span key={action}><strong>{keys}</strong> {action}</span>)}</footer>}
      </div>
    </div>}
    {help && <OnlineHelp progress={guide.progress} onReset={guide.reset} onClose={() => setHelp(false)} />}
    {Panel && <Panel requests={requests} notebook={notebook} chart={chart} onClose={close} onCue={onCue} />}
  </>
}
