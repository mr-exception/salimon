import { settingsText } from './ui/interfaceText.ts'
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

/** `online` leaves out what only the local game has: a moving camera, cockpit steering and guided tips. */
export function PlayerSettings({ audio, graphics, player, online = false }: {
  online?: boolean
  audio: ReturnType<typeof useAudioPreferences>
  graphics: ReturnType<typeof useWorldGraphics>
  player: ReturnType<typeof usePlayerPreferences>
}) {
  const { preferences, change } = player
  return <div className="player-settings">
    <WorldGraphicsSettings graphics={graphics} camera={!online} />
    <ExpeditionAudioSettings audio={audio} />
    <details>
      <summary>{settingsText.controls}</summary>
      {online ? <p>{settingsText.onlineControls}</p> : <><p>{settingsText.surfaceControls}</p><p>{settingsText.cockpitControls}</p></>}
    </details>
    <details>
      <summary>{settingsText.accessibility}</summary>
      <label>{settingsText.interfaceScale} <select value={preferences.uiScale} onChange={event => {
        const scale = UI_SCALES.find(value => String(value) === event.currentTarget.value)
        if (scale) change({ uiScale: scale })
      }}>
        {UI_SCALES.map(scale => <option key={scale} value={scale}>{scale}%</option>)}
      </select></label>
      <label><input type="checkbox" checked={preferences.reducedMotion}
        onChange={event => change({ reducedMotion: event.currentTarget.checked })} /> {settingsText.reducedMotion}</label>
      {!online && <label><input type="checkbox" checked={preferences.flightPulse}
        onChange={event => change({ flightPulse: event.currentTarget.checked })} /> {settingsText.cockpitPulses}</label>}
    </details>
    <details>
      <summary>{settingsText.general}</summary>
      {!online && <label><input type="checkbox" checked={preferences.showContextualGuidance}
        onChange={event => change({ showContextualGuidance: event.currentTarget.checked })} /> {settingsText.contextualGuidance}</label>}
      <label><input type="checkbox" checked={preferences.showControlHints}
        onChange={event => change({ showControlHints: event.currentTarget.checked })} /> {settingsText.controlHints}</label>
    </details>
  </div>
}
