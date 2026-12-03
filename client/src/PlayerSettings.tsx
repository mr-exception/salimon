import { useEffect, useState } from 'react'
import { ExpeditionAudioSettings, type useAudioPreferences } from './audio/ExpeditionAudio.tsx'
import { WorldGraphicsSettings, type useWorldGraphics } from './rendering/WorldGraphicsSettings.tsx'
import { readPlayerPreferences, storePlayerPreferences, UI_SCALES, type PlayerPreferences } from './playerPreferences.ts'

const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
}

export function usePlayerPreferences() {
  const [preferences, setPreferences] = useState(() => readPlayerPreferences(storage))
  const query = '(prefers-reduced-motion: reduce)'
  const [systemReducedMotion, setSystemReducedMotion] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const update = () => setSystemReducedMotion(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return {
    preferences,
    reducedMotion: preferences.reducedMotion || systemReducedMotion,
    change(next: Partial<PlayerPreferences>) {
      const updated = { ...preferences, ...next }
      setPreferences(updated)
      storePlayerPreferences(storage, updated)
    },
  }
}

export function PlayerSettings({ audio, graphics, player }: {
  audio: ReturnType<typeof useAudioPreferences>
  graphics: ReturnType<typeof useWorldGraphics>
  player: ReturnType<typeof usePlayerPreferences>
}) {
  const { preferences, change } = player
  return <div className="player-settings">
    <WorldGraphicsSettings graphics={graphics} />
    <ExpeditionAudioSettings audio={audio} />
    <details>
      <summary>Controls</summary>
      <p>W A S D to move, E to interact, I for inventory and P to pause. Right-click ground to move or an object to open its actions.</p>
      <p>In the cockpit, drag or use W A S D to look. Arrow keys steer the ship during flight. Space zeros the throttle.</p>
    </details>
    <details>
      <summary>Accessibility</summary>
      <label>Interface scale <select value={preferences.uiScale} onChange={event => {
        const scale = UI_SCALES.find(value => String(value) === event.currentTarget.value)
        if (scale) change({ uiScale: scale })
      }}>
        {UI_SCALES.map(scale => <option key={scale} value={scale}>{scale}%</option>)}
      </select></label>
      <label><input type="checkbox" checked={preferences.reducedMotion}
        onChange={event => change({ reducedMotion: event.currentTarget.checked })} /> Reduce motion</label>
      <label><input type="checkbox" checked={preferences.flightPulse}
        onChange={event => change({ flightPulse: event.currentTarget.checked })} /> Show cockpit light pulses</label>
    </details>
    <details>
      <summary>General</summary>
      <label><input type="checkbox" checked={preferences.showContextualGuidance}
        onChange={event => change({ showContextualGuidance: event.currentTarget.checked })} /> Show first-use guidance</label>
      <label><input type="checkbox" checked={preferences.showControlHints}
        onChange={event => change({ showControlHints: event.currentTarget.checked })} /> Show surface shortcut hints</label>
    </details>
  </div>
}
