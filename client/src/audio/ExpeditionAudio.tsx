import { flightEvent, type FlightObservation } from '../flightFeedback.ts'
import { flightLoops } from './flightAudio.ts'
import { InterfaceAudio, type InterfaceCue, type WarningEvent } from './interfaceAudio.ts'
import { AmbientMusic, type MusicSample } from './ambientMusic.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioManager, DEFAULT_VOLUMES, readAudioPreferences, storeAudioPreferences, type AudioChannel, type LoopSources, type SoundPosition } from './audioManager.ts'
import { toolContact, type Footfall, type GatheringSound } from './fieldAudio.ts'
import { createWebAudio } from './webAudio.ts'

const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
}
const channelLabels: Record<AudioChannel, string> = {
  master: 'Master', music: 'Music', environment: 'Environment', machinery: 'Machinery',
  character: 'Character and tools', interface: 'Interface', warnings: 'Warnings',
}

/** What every world tells about itself: the committed clock and the latest object command. */
interface AudibleWorld {
  readonly tick: number
  readonly objectCommand?: { readonly status: string; readonly sequence: number }
}

export interface ExpeditionAudioState<World extends AudibleWorld> {
  enabled: boolean
  active: boolean
  view: 'world' | 'radar' | 'ended'
  warnings: readonly WarningEvent[]
  /** Finished jobs in the trays, or nothing while the player cannot see them. */
  completedJobs: readonly (number | undefined)[] | undefined
  door: 'open' | 'closed'
  doorPosition: SoundPosition | undefined
  /** Which door this is, where there are several. */
  doorId?: string
  inside: boolean
  loops: LoopSources
  world: World
  footfall(before: World, next: World, carriedMetres: number): Footfall
  gathering: GatheringSound | null
  flight: FlightObservation
  music: Omit<MusicSample, 'tick' | 'audible' | 'inside'>
}

export function useAudioPreferences() {
  const [preferences, setPreferences] = useState(() => readAudioPreferences(storage))
  return {
    preferences,
    change(next: typeof preferences) {
      setPreferences(next)
      storeAudioPreferences(storage, next)
    },
  }
}

export function useExpeditionAudio<World extends AudibleWorld>(state: ExpeditionAudioState<World>) {
  const settings = useAudioPreferences()
  const { preferences } = settings
  const manager = useRef<AudioManager<AudioBuffer> | null>(null)
  const current = useRef(state)
  const previous = useRef(state)
  const pageHidden = useRef(false)
  const stride = useRef(0)
  const gatheringEpoch = useRef(0)
  const music = useRef<AmbientMusic | null>(null)
  const feedback = useRef<InterfaceAudio | null>(null)
  current.current = state

  const syncLoops = (audio: AudioManager<AudioBuffer>, next: ExpeditionAudioState<World>, crossedDoor: boolean) => {
    const track = music.current?.update({ ...next.music, tick: next.world.tick, inside: next.inside,
      audible: audio.audible('musicRefuge') })
    const machinery = flightLoops(next.flight, next.inside)
    const loops = machinery ? { ...next.loops, ...machinery } : next.loops
    audio.setLoops(track ? { ...loops, [track]: { distanceM: 0, rightM: 0 } } : loops, crossedDoor ? .45 : .12)
  }

  useEffect(() => {
    if (!state.enabled) return
    const audio = new AudioManager(createWebAudio(), readAudioPreferences(storage), () => performance.now())
    manager.current = audio
    music.current = new AmbientMusic()
    feedback.current = new InterfaceAudio()
    pageHidden.current = false
    const scope = () => {
      const next = current.current
      const hidden = document.hidden || pageHidden.current
      audio.setScope({ active: next.active, hidden, view: next.view })
      if (hidden) { stride.current = 0; gatheringEpoch.current++ }
      syncLoops(audio, next, false)
      feedback.current?.warning(next.world.tick, next.warnings, false)
      feedback.current?.completed(next.completedJobs, false)
    }
    const hidePage = () => { pageHidden.current = true; scope() }
    const showPage = () => { pageHidden.current = false; scope() }
    const unlock = (event: Event) => {
      if (event.isTrusted) void audio.unlock()
    }
    scope()
    window.addEventListener('pointerdown', unlock, true)
    window.addEventListener('keydown', unlock, true)
    document.addEventListener('visibilitychange', scope)
    window.addEventListener('pagehide', hidePage)
    window.addEventListener('pageshow', showPage)
    return () => {
      window.removeEventListener('pointerdown', unlock, true)
      window.removeEventListener('keydown', unlock, true)
      document.removeEventListener('visibilitychange', scope)
      window.removeEventListener('pagehide', hidePage)
      window.removeEventListener('pageshow', showPage)
      audio.dispose()
      manager.current = null
    }
  }, [state.enabled])

  useEffect(() => {
    manager.current?.setPreferences(preferences)
  }, [state.enabled, preferences])

  useEffect(() => {
    const before = previous.current
    const next = current.current
    previous.current = next
    const audio = manager.current
    if (!audio) return
    audio.setScope({ active: next.active, hidden: document.hidden || pageHidden.current, view: next.view })
    const crossedDoor = before.inside !== next.inside && next.door === 'open' && before.active && next.active
    syncLoops(audio, next, crossedDoor)
    if (before.gathering?.id !== next.gathering?.id) gatheringEpoch.current++
    const awake = before.active && next.active && !document.hidden && !pageHidden.current
    const continuous = awake && before.view === next.view
    const warning = feedback.current?.warning(next.world.tick, next.warnings, continuous && audio.audible('conditionWarning'))
    if (warning) void audio.play(warning.cue, undefined, () => current.current.warnings.some(event =>
      event.id === warning.event.id && event.level === warning.event.level))
    if (feedback.current?.completed(next.completedJobs, continuous && audio.audible('uiComplete'))) void audio.play('uiComplete')
    if (awake && next.inside) {
      const event = flightEvent(before.flight, next.flight)
      const inside = () => current.current.inside
      if (event === 'startup') void audio.play('flightStart', { rightM: 0, distanceM: 0, level: .62, cutoffHz: 420 }, inside)
      if (event === 'touchdown') void audio.play('flightTouchdown', { rightM: 0, distanceM: 0, level: .72, cutoffHz: 470 }, inside)
    }
    if (!continuous) {
      stride.current = 0
      return
    }
    if (next.view === 'world') {
      const receipt = next.world.objectCommand
      const lastReceipt = before.world.objectCommand
      if (receipt?.status === 'failed' && (lastReceipt?.status !== receipt.status || lastReceipt.sequence !== receipt.sequence)) {
        void audio.play('uiReject')
      }
      const step = next.footfall(before.world, next.world, stride.current)
      stride.current = step.remainder
      if (step.cue) void audio.play(step.cue.id, step.cue.position)
      const tool = toolContact(before.gathering, next.gathering, next.inside)
      if (tool) {
        const epoch = gatheringEpoch.current
        void audio.play(tool.id, tool.position, () => gatheringEpoch.current === epoch)
      }
    }
    if (next.view === 'world' && next.door !== before.door && next.doorId === before.doorId && next.doorPosition) {
      void audio.play(next.door === 'open' ? 'boardingDoor' : 'boardingLock', next.doorPosition)
    }
  })

  const playInterface = useCallback((cue: InterfaceCue) => { void manager.current?.play(cue) }, [])
  return {
    ...settings,
    playInterface,
    activeCueIds: () => manager.current?.activeCueIds() ?? [],
  }
}

export function ExpeditionAudioSettings({ audio }: { audio: ReturnType<typeof useAudioPreferences> }) {
  return <details>
    <summary>Audio settings</summary>
    <ExpeditionAudioFields audio={audio} />
  </details>
}

export function ExpeditionAudioFields({ audio }: { audio: ReturnType<typeof useAudioPreferences> }) {
  const { preferences, change } = audio
  return <>
    {(Object.keys(DEFAULT_VOLUMES) as AudioChannel[]).map(key =>
      <label key={key} className="audio-volume">
        <span>{channelLabels[key]} volume</span>
        <input type="range" min="0" max="100" value={preferences.volumes[key]}
          onChange={event => change({ ...preferences, volumes: { ...preferences.volumes, [key]: event.currentTarget.valueAsNumber } })} />
        <output>{preferences.volumes[key]}%</output>
      </label>)}
    <label><input type="checkbox" checked={preferences.mono}
      onChange={event => change({ ...preferences, mono: event.currentTarget.checked })} /> Mono positional audio</label>
  </>
}
