import { useEffect, useState } from 'react'
import { ExpeditionAudioFields, ExpeditionAudioSettings, type useAudioPreferences } from './audio/ExpeditionAudio.tsx'
import { MenuSections } from './menu/MenuSections.tsx'
import { WorldGraphicsFields, WorldGraphicsSettings, type useWorldGraphics } from './rendering/WorldGraphicsSettings.tsx'
import { readPlayerPreferences, storePlayerPreferences, UI_SCALES, type PlayerPreferences } from './playerPreferences.ts'
import { menuText, settingsText } from './ui/interfaceText.ts'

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

interface Settings {
  audio: ReturnType<typeof useAudioPreferences>
  graphics: ReturnType<typeof useWorldGraphics>
  player: ReturnType<typeof usePlayerPreferences>
}

/** The settings of the local game, one disclosure below the other. */
export function PlayerSettings({ audio, graphics, player }: Settings) {
  return <div className="player-settings">
    <WorldGraphicsSettings graphics={graphics} />
    <ExpeditionAudioSettings audio={audio} />
    <details>
      <summary>{settingsText.controls}</summary>
      <p>{settingsText.surfaceControls}</p><p>{settingsText.cockpitControls}</p>
    </details>
    <details>
      <summary>{settingsText.accessibility}</summary>
      <AccessibilityFields player={player} cockpit />
    </details>
    <details>
      <summary>{settingsText.general}</summary>
      <GeneralFields player={player} />
    </details>
  </div>
}

/** The settings of the online game in parts. It has no camera that moves by itself and no cockpit light pulses. */
export function OnlineSettings({ audio, graphics, player }: Settings) {
  return <MenuSections label={menuText.settings} sections={[
    { id: 'graphics', title: settingsText.graphics, content: <div className="player-settings"><WorldGraphicsFields graphics={graphics} camera={false} /></div> },
    { id: 'audio', title: settingsText.audio, content: <div className="player-settings"><ExpeditionAudioFields audio={audio} /></div> },
    { id: 'controls', title: settingsText.controls, content: <p>{settingsText.onlineControls}</p> },
    { id: 'accessibility', title: settingsText.accessibility, content: <div className="player-settings"><AccessibilityFields player={player} /></div> },
    { id: 'general', title: settingsText.general, content: <div className="player-settings"><GeneralFields player={player} /></div> },
  ]} />
}

function AccessibilityFields({ player: { preferences, change }, cockpit = false }: Pick<Settings, 'player'> & { cockpit?: boolean }) {
  return <>
    <label>{settingsText.interfaceScale} <select value={preferences.uiScale} onChange={event => {
      const scale = UI_SCALES.find(value => String(value) === event.currentTarget.value)
      if (scale) change({ uiScale: scale })
    }}>
      {UI_SCALES.map(scale => <option key={scale} value={scale}>{scale}%</option>)}
    </select></label>
    <label><input type="checkbox" checked={preferences.reducedMotion}
      onChange={event => change({ reducedMotion: event.currentTarget.checked })} /> {settingsText.reducedMotion}</label>
    {cockpit && <label><input type="checkbox" checked={preferences.flightPulse}
      onChange={event => change({ flightPulse: event.currentTarget.checked })} /> {settingsText.cockpitPulses}</label>}
  </>
}

function GeneralFields({ player: { preferences, change } }: Pick<Settings, 'player'>) {
  return <>
    <label><input type="checkbox" checked={preferences.showContextualGuidance}
      onChange={event => change({ showContextualGuidance: event.currentTarget.checked })} /> {settingsText.contextualGuidance}</label>
    <label><input type="checkbox" checked={preferences.showControlHints}
      onChange={event => change({ showControlHints: event.currentTarget.checked })} /> {settingsText.controlHints}</label>
  </>
}
