import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { AmbientMusic, type MusicSample } from './audio/ambientMusic.ts'

const baseline: MusicSample = {
  tick: 0, audible: true, inside: false, travelling: false, knownDanger: false,
  selectedContact: null, inspectedLandmarks: [],
}

test('music observes only selected contacts or committed first inspections and spends most time silent', () => {
  const music = new AmbientMusic()
  const inspectedLandmarks = [{ landmarkId: 'west-boulder' }]
  assert.equal(music.update(baseline), undefined)
  assert.equal(music.update({ ...baseline, tick: 1, inspectedLandmarks: [{ landmarkId: null }] }), undefined)
  assert.equal(music.update({ ...baseline, tick: 2, inspectedLandmarks }), 'musicDiscovery')
  assert.equal(music.update({ ...baseline, tick: 841, inspectedLandmarks }), 'musicDiscovery')
  assert.equal(music.update({ ...baseline, tick: 842, inspectedLandmarks }), undefined)
  assert.equal(music.update({ ...baseline, tick: 3961, inspectedLandmarks, selectedContact: 'vesper' }), undefined)
  assert.equal(music.update({ ...baseline, tick: 3962, inspectedLandmarks, selectedContact: 'vesper' }), undefined)
  music.update({ ...baseline, tick: 3963, inspectedLandmarks })
  assert.equal(music.update({ ...baseline, tick: 3964, inspectedLandmarks, selectedContact: 'vesper' }), undefined)
  assert.equal(music.update({ ...baseline, tick: 3965, inspectedLandmarks, selectedContact: 'cinder' }), 'musicDiscovery')
})

test('initial, muted and paused knowledge edges do not play on unlock, resume or reload', () => {
  const saved = { ...baseline, selectedContact: 'known', inspectedLandmarks: [{ landmarkId: 'recorded' }] }
  const music = new AmbientMusic()
  assert.equal(music.update({ ...saved, audible: false }), undefined)
  assert.equal(music.update({ ...saved, tick: 1, selectedContact: 'muted', audible: false }), undefined)
  assert.equal(music.update({ ...saved, tick: 2, selectedContact: 'muted' }), undefined)
  assert.equal(music.update({ ...saved, tick: 3 }), undefined)
  assert.equal(music.update({ ...saved, tick: 4, travelling: true }), 'musicDiscovery')
  assert.equal(music.update({ ...saved, tick: 4, travelling: true, audible: false }), undefined)
  assert.equal(music.update({ ...saved, tick: 5, travelling: true }), undefined)
  assert.equal(music.update({ ...saved, tick: 0, travelling: true }), undefined)
  assert.equal(new AmbientMusic().update({ ...saved, tick: 9000, knownDanger: true }), undefined)
})

test('Scout music waits for dwell and known serious danger takes precedence over discoveries', () => {
  const inside = { ...baseline, inside: true }
  const music = new AmbientMusic()
  music.update(inside)
  assert.equal(music.update({ ...inside, tick: 1439 }), undefined)
  assert.equal(music.update({ ...inside, tick: 1440 }), 'musicRefuge')
  assert.equal(music.update({ ...inside, tick: 5400 }), 'musicRefuge')
  const danger = new AmbientMusic()
  danger.update(inside)
  assert.equal(danger.update({ ...inside, tick: 3, knownDanger: true, selectedContact: 'new' }), 'musicTension')
})
