import { useState, useSyncExternalStore } from 'react'
import { useAudioPreferences } from '../../src/audio/ExpeditionAudio.tsx'
import { FeedbackScope } from '../../src/ui/Feedback.tsx'
import { cockpitDark, dangersOf } from '../../src/online/condition.ts'
import type { NavigationChart } from '../../src/online/chart.ts'
import type { Notebook } from '../../src/online/notebook.ts'
import { OnlineControls } from '../../src/online/OnlineControls.tsx'
import { LeaveDialog, OnlineSettingsDialog } from '../../src/online/OnlineOverlays.tsx'
import type { OnlineFrame, OnlineSession } from '../../src/online/session.ts'
import type { ShipRequests } from '../../src/online/shipRequests.ts'
import { GROUND, ground, type OnlineView } from '../../src/online/world.ts'
import { usePlayerPreferences } from '../../src/PlayerSettings.tsx'
import { useWorldGraphics } from '../../src/rendering/WorldGraphicsSettings.tsx'
import type { SampleServer } from './sampleServer.ts'
import '../../src/online/online.css'
import '../assets/fonts.css'

const chart = ground.chartAt([0, ground.radiusM, 0])

/** The HUD over the color of the bright ground or of dark space. The character stands between the outcrops that `server.outcrops` names. */
export function World({ server, requests, notebook, chart: navigation, scene, scale }: {
  server: SampleServer; requests: ShipRequests; notebook: Notebook; chart: NavigationChart; scene: string; scale: string
}) {
  const self = useSyncExternalStore(listener => server.subscribe(listener), () => server.self)
  const live = useSyncExternalStore(listener => server.subscribe(listener), () => server.live)
  const [window, setWindow] = useState<'settings' | 'leave'>()
  const audio = useAudioPreferences(), graphics = useWorldGraphics(), player = usePlayerPreferences()
  if (!self) return null
  const { scout } = server, place = { shipId: null, point: [0, 0] } as const
  const objects = new Map(server.outcrops.map((itemId, i) => [`outcrop-${i}`, { id: `outcrop-${i}`, place: { shipId: null, point: [.5 + i / 4, 0] }, deposit: { itemId, remaining: 5 } }]))
  const view = { tick: 1, epochS: 0, chart, self, scouts: new Map(), objects, contacts: [],
    characters: new Map([[self.characterId, { id: self.characterId, place, posture: scout.posture }]]) } as unknown as OnlineView
  const own = { id: self.characterId, own: true, posture: scout.posture, spot: { space: GROUND, point: place.point }, facing: 0, walking: false } as const
  const frame: OnlineFrame = { view, own, characters: [own] }
  return <div className="expedition-ui" data-ui-scale={scale}><FeedbackScope messages={dangersOf(self, cockpitDark(self, scout.posture))}>
    <main className="top-down-app" style={scene === 'space' ? { background: '#04070c' } : undefined}>
      <OnlineControls online={{ connection: server } as unknown as OnlineSession} requests={requests} notebook={notebook} chart={navigation} frame={frame} live={live}
        quiet={!!window} showTips={server.tips} showHints onCue={() => {}} onStop={() => {}} onSettings={() => setWindow('settings')} onLeave={() => setWindow('leave')} />
    </main>
    {window === 'settings' && <OnlineSettingsDialog audio={audio} graphics={graphics} player={player} onClose={() => setWindow(undefined)} />}
    <LeaveDialog open={window === 'leave'} cost="" refused={false} pending={false} onLeave={() => {}} onStay={() => setWindow(undefined)} />
  </FeedbackScope></div>
}
