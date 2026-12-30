import { useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { FeedbackScope } from '../../src/ui/Feedback.tsx'
import { cockpitDark, dangersOf } from '../../src/online/condition.ts'
import { OnlineBenchPanel } from '../../src/online/OnlineBenchPanel.tsx'
import { OnlineCockpitPanel } from '../../src/online/OnlineCockpitPanel.tsx'
import { OnlineCorePanel } from '../../src/online/OnlineCorePanel.tsx'
import { OnlineEquipmentPanel } from '../../src/online/OnlineEquipmentPanel.tsx'
import { OnlineFabricatorPanel } from '../../src/online/OnlineFabricatorPanel.tsx'
import { OnlineVitals } from '../../src/online/OnlineHud.tsx'
import { World } from './World.tsx'
import { OnlineLockerPanel } from '../../src/online/OnlineLockerPanel.tsx'
import { OnlineLootPanel } from '../../src/online/OnlineLootPanel.tsx'
import { NavigationChart } from '../../src/online/chart.ts'
import { Notebook } from '../../src/online/notebook.ts'
import { OnlineNotebookPanel } from '../../src/online/OnlineNotebookPanel.tsx'
import { OnlinePodPanel } from '../../src/online/OnlinePodPanel.tsx'
import { OnlineStoragePanel } from '../../src/online/OnlineStoragePanel.tsx'
import { OnlineTransferPanel } from '../../src/online/OnlineTransferPanel.tsx'
import { OnlineTradePanel } from '../../src/online/OnlineTradePanel.tsx'
import { playerStats } from '../../src/online/playerStats.ts'
import { ShipRequests } from '../../src/online/shipRequests.ts'
import { StatsSection } from '../../src/online/StatsSection.tsx'
import { sourceIcons, statIcons } from '../../src/ui/statIcons.tsx'
import { SampleServer } from './sampleServer.ts'
import { STAT_IDS, type StatEffect } from '../../../core/src/survival/player-stats.ts'
import '../../src/styles.css'
import '../../src/topDown.css'

const freshSuit = { id: 'gear:0:spare-suit', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'inventory' } } as const
const spare = [freshSuit, { id: 'gear:0:spare-module', definitionId: 'module:poison:t1', remaining: '1000/1', location: { kind: 'installed', suitId: freshSuit.id, slot: 0 } }] as const
const server = new SampleServer({ items: { mineral: 3, biomass: 2 }, stored: { mineral: 9, biomass: 4 }, equipment: { version: 1, generation: 0, instances: [...spare] } })
const requests = new ShipRequests(server), notebook = new Notebook(server), chart = new NavigationChart(server)
declare global { interface Window { server: SampleServer; cues: string[] } }
window.server = server
window.cues = []

const panels = { storage: OnlineStoragePanel, core: OnlineCorePanel, fabricator: OnlineFabricatorPanel, bench: OnlineBenchPanel, equipment: OnlineEquipmentPanel, loot: OnlineLootPanel, cockpit: OnlineCockpitPanel, pod: OnlinePodPanel, transfer: OnlineTransferPanel, trade: OnlineTradePanel, notebook: OnlineNotebookPanel, locker: OnlineLockerPanel } as const
type Name = keyof typeof panels

function Page() {
  const [open, setOpen] = useState<Name | null>(null)
  const self = useSyncExternalStore(listener => server.subscribe(listener), () => server.self)
  const Panel = open && panels[open]
  return <main className="expedition-ui"><FeedbackScope messages={self ? dangersOf(self, cockpitDark(self, server.scout?.posture)) : []}>
    {(Object.keys(panels) as Name[]).map(name => <button key={name} onClick={() => setOpen(name)}>Open {name}</button>)}
    {Panel && <Panel requests={requests} notebook={notebook} chart={chart} onClose={() => setOpen(null)} onCue={cue => window.cues.push(cue)} />}
    {self?.climate && <div className="top-down-hud"><OnlineVitals self={self} darkCockpit={false} /></div>}
  </FeedbackScope></main>
}

/** Effects that nothing in the game has yet. Only this page shows them. */
const madeUp = (tick: number): readonly StatEffect[] => [
  { id: 'gel', stat: 'hunger-drain', source: { category: 'food', name: 'Test gel' }, amount: -50, unit: '%', expiresAtTick: String(tick + 150 * 60) },
  { id: 'tonic', stat: 'movement-speed', source: { category: 'potion', name: 'Test tonic' }, amount: 10, unit: '%', expiresAtTick: String(tick + 5 * 60), stacks: 2 },
  { id: 'pill', stat: 'rest-rate', source: { category: 'medicine', name: 'Test pill' }, amount: -3, unit: 'points/h' }]
const later = madeUp(server.clock.tick)
function Effects() {
  const state = useSyncExternalStore(requests.subscribe, requests.state)
  return <main className="expedition-ui">{state.self && <StatsSection self={state.self} stats={playerStats(state, later)!} tick={state.clock?.tick ?? 0} />}
    <ul aria-label="Every sign">{[...STAT_IDS.map(id => [id, statIcons[id]] as const), ...Object.entries(sourceIcons)].map(([id, icon]) => <li key={id} style={{ display: 'inline-flex', gap: 8, padding: 8 }}>
      {[16, 24, 48].map(width => <span key={width} style={{ width }}>{icon}</span>)}{id}</li>)}</ul></main>
}

const query = new URLSearchParams(location.search), scene = query.get('scene')
createRoot(document.getElementById('root')!).render(scene === 'effects' ? <Effects /> : scene ? <World server={server} requests={requests} notebook={notebook} chart={chart} scene={scene} scale={query.get('scale') ?? '100'} /> : <Page />)
