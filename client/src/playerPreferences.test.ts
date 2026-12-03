import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_PLAYER_PREFERENCES, PLAYER_PREFERENCES_KEY, readPlayerPreferences, storePlayerPreferences } from './playerPreferences.ts'

test('player preferences round trip without reading or writing a journey save', () => {
  const values = new Map([['journey', 'committed world']])
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
  assert.deepEqual(readPlayerPreferences(storage), DEFAULT_PLAYER_PREFERENCES)
  const settings = { uiScale: 125, reducedMotion: true, flightPulse: false, showControlHints: false, showContextualGuidance: false } as const
  storePlayerPreferences(storage, settings)
  assert.deepEqual(readPlayerPreferences(storage), settings)
  values.delete('journey')
  assert.deepEqual(readPlayerPreferences(storage), settings)
  values.set(PLAYER_PREFERENCES_KEY, '{"uiScale":999,"reducedMotion":"true","flightPulse":0,"showControlHints":false}')
  assert.deepEqual(readPlayerPreferences(storage), { ...DEFAULT_PLAYER_PREFERENCES, showControlHints: false })
  values.set(PLAYER_PREFERENCES_KEY, '{')
  assert.deepEqual(readPlayerPreferences(storage), DEFAULT_PLAYER_PREFERENCES)
  const unavailable = { getItem() { throw Error('Unavailable') }, setItem() { throw Error('Unavailable') } }
  assert.deepEqual(readPlayerPreferences(unavailable), DEFAULT_PLAYER_PREFERENCES)
  assert.doesNotThrow(() => storePlayerPreferences(unavailable, settings))
})
