export const PLAYER_PREFERENCES_KEY = 'salimon:player-preferences:v1'
export const UI_SCALES = [100, 115, 125] as const

export interface PlayerPreferences {
  uiScale: typeof UI_SCALES[number]
  reducedMotion: boolean
  flightPulse: boolean
  showControlHints: boolean
  showContextualGuidance: boolean
}

export const DEFAULT_PLAYER_PREFERENCES: PlayerPreferences = {
  uiScale: 100,
  reducedMotion: false,
  flightPulse: true,
  showControlHints: true,
  showContextualGuidance: true,
}

type StorageAccess = Pick<Storage, 'getItem' | 'setItem'>

export function readPlayerPreferences(storage: StorageAccess): PlayerPreferences {
  try {
    const saved = JSON.parse(storage.getItem(PLAYER_PREFERENCES_KEY) ?? 'null')
    return {
      uiScale: UI_SCALES.find(scale => scale === saved?.uiScale) ?? DEFAULT_PLAYER_PREFERENCES.uiScale,
      reducedMotion: saved?.reducedMotion === true,
      flightPulse: saved?.flightPulse !== false,
      showControlHints: saved?.showControlHints !== false,
      showContextualGuidance: saved?.showContextualGuidance !== false,
    }
  } catch {
    return DEFAULT_PLAYER_PREFERENCES
  }
}

export function storePlayerPreferences(storage: StorageAccess, preferences: PlayerPreferences) {
  try {
    storage.setItem(PLAYER_PREFERENCES_KEY, JSON.stringify(preferences))
  } catch {
    // The active UI can still use the in-memory values.
  }
}
