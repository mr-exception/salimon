import assert from 'node:assert/strict'
import test from 'node:test'
import { AUDIO_PREFERENCES_KEY, AudioManager, DEFAULT_VOLUMES, readAudioPreferences, spatialMix, storeAudioPreferences, type AudioBackend } from './audio/audioManager.ts'

function harness() {
  let now = 0
  const events: unknown[] = []
  const variants: number[] = []
  const pending: ((sample: string) => void)[] = []
  const endings: (() => void)[] = []
  const backend: AudioBackend<string> = {
    async unlock() { events.push('unlock') },
    setHidden(hidden) { events.push({ hidden }) },
    setPreferences(preferences) { events.push(preferences) },
    load(id, variant) { events.push(id); variants.push(variant); return new Promise(resolve => pending.push(resolve)) },
    start(buffer, channel, mix, loop, end) {
      events.push({ buffer, channel, mix, loop })
      endings.push(end)
      return { stop: seconds => events.push({ stop: seconds }), update: mix => events.push({ update: mix }) }
    },
    dispose() { events.push('disposal') },
  }
  const normal = { volumes: DEFAULT_VOLUMES, mono: false }
  const audio = new AudioManager(backend, normal, () => now)
  const world = { active: true, hidden: false, view: 'world' }
  audio.setScope(world)
  return { audio, events, variants, pending, endings, world, normal, advance: (ms: number) => { now += ms } }
}

test('preferences validate on load and use a key independent of gameplay saves', () => {
  const items = new Map([['salimon:expedition:v1', 'game'], [AUDIO_PREFERENCES_KEY, '{bad json']])
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value) }
  assert.deepEqual(readAudioPreferences(storage), { volumes: DEFAULT_VOLUMES, mono: false })
  items.set(AUDIO_PREFERENCES_KEY, JSON.stringify({ volumes: { master: 150, warnings: -1, music: '40' }, mono: true }))
  const value = readAudioPreferences(storage)
  assert.deepEqual(value, { volumes: { ...DEFAULT_VOLUMES, warnings: 0 }, mono: true })
  storeAudioPreferences(storage, value)
  assert.deepEqual(readAudioPreferences(storage), value)
  assert.equal(items.get('salimon:expedition:v1'), 'game')
})

test('requires unlock, limits pending and playing instances, and deduplicates warning cadence', async () => {
  const { audio, events, pending, endings, advance, normal } = harness()
  assert.equal(await audio.play('conditionWarning'), false)
  await Promise.all([audio.unlock(), audio.unlock()])
  assert.equal(events.filter(event => event === 'unlock').length, 1)
  const one = audio.play('conditionWarning')
  assert.equal(await audio.play('conditionWarning'), false)
  pending.shift()!('warning')
  assert.equal(await one, true)
  assert.equal(await audio.play('conditionWarning'), false)
  endings.shift()!()
  advance(1499)
  assert.equal(await audio.play('conditionWarning'), false)
  advance(1)
  const allowed = audio.play('conditionWarning')
  pending.shift()!('warning')
  assert.equal(await allowed, true)
  audio.setPreferences({ ...normal, volumes: { ...DEFAULT_VOLUMES, warnings: 0 } })
  assert.equal(await audio.play('conditionWarning'), false)
})

test('pause, visibility, cockpit, death and unmount discard stale work and reset cleanly', async () => {
  const { audio, events, pending, world } = harness()
  await audio.unlock()
  for (const scope of [{ ...world, active: false }, { ...world, hidden: true },
    { ...world, view: 'radar' }, { ...world, view: 'ended', active: false }]) {
    const stale = audio.play('boardingDoor')
    audio.setScope(scope)
    pending.shift()!('door')
    assert.equal(await stale, false)
    audio.setScope(world)
  }
  assert.ok(events.some(event => typeof event === 'object' && event !== null && 'hidden' in event && event.hidden))
  const playing = audio.play('boardingDoor', { distanceM: 4, rightM: 2, obstruction: .5 })
  pending.shift()!('door')
  assert.equal(await playing, true)
  assert.deepEqual(events.at(-1), { buffer: 'door', channel: 'machinery', mix: spatialMix({ distanceM: 4, rightM: 2, obstruction: .5 }), loop: false })
  assert.deepEqual(spatialMix({ distanceM: 0, rightM: -3 }), { gain: 1, pan: -1, lowpassHz: 20000 })
  audio.setScope({ ...world, active: false })
  assert.deepEqual(events.at(-1), { stop: .12 })
  audio.setScope(world)
  const duringUnmount = audio.play('boardingDoor')
  audio.dispose()
  audio.dispose()
  pending.shift()!('door')
  assert.equal(await duringUnmount, false)
  assert.equal(events.filter(event => event === 'disposal').length, 1)
  assert.equal(await harness().audio.play('boardingDoor'), false)
})

test('loop voices update position, survive a view change and stop when muted or removed', async () => {
  const { audio, events, pending, world, normal } = harness()
  const near = { distanceM: 1, rightM: 1 }
  audio.setLoops({ scoutCore: near })
  assert.equal(pending.length, 0)
  await audio.unlock()
  pending.shift()!('core')
  await Promise.resolve()
  assert.deepEqual(audio.activeCueIds(), ['scoutCore'])
  audio.setScope({ ...world, view: 'radar' })
  assert.deepEqual(audio.activeCueIds(), ['scoutCore'])
  const far = { distanceM: 4, rightM: -2, obstruction: .92 }
  audio.setLoops({ scoutCore: far })
  assert.deepEqual(events.at(-1), { update: spatialMix(far) })
  audio.setPreferences({ ...normal, volumes: { ...DEFAULT_VOLUMES, machinery: 0 } })
  assert.deepEqual(events.at(-1), { stop: .12 })
  assert.deepEqual(audio.activeCueIds(), [])
  audio.setPreferences(normal)
  const late = pending.shift()!
  audio.setLoops({})
  late('stale core')
  await Promise.resolve()
  assert.deepEqual(audio.activeCueIds(), [])
  audio.setLoops({ scoutCore: near }, .45)
  pending.shift()!('core')
  await Promise.resolve()
  audio.setLoops({}, .45)
  assert.deepEqual(events.at(-1), { stop: .45 })
})

test('tool clips rotate through their bank and a cancelled decode stays silent', async () => {
  const { audio, variants, pending, endings, advance } = harness()
  await audio.unlock()
  let gathering = true
  const current = () => gathering
  const cancelled = audio.play('mineMineral', undefined, current)
  gathering = false
  pending.shift()!('cancelled')
  assert.equal(await cancelled, false)
  assert.deepEqual(audio.activeCueIds(), [])
  for (let strike = 0; strike < 5; strike++) {
    const next = audio.play('mineMineral')
    pending.shift()!('strike')
    assert.equal(await next, true)
    endings.shift()!()
    advance(120)
  }
  assert.deepEqual(variants, [0, 1, 2, 3, 0, 1])
})
