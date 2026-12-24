import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InterfaceAudio, type WarningEvent } from './audio/interfaceAudio.ts'

const advisory = { id: 'gear-assessment', level: 'advisory' } as const
const warning = { id: 'live-exposure', level: 'warning' } as const
const critical = { id: 'health', level: 'critical' } as const

const cue = (audio: InterfaceAudio, tick: number, events: readonly WarningEvent[], listening = true) =>
  audio.warning(tick, events, listening)?.cue

test('advisories play once, priority escalates and repeated warnings obey tick intervals even when identities churn', () => {
  const audio = new InterfaceAudio()
  assert.equal(cue(audio, 0, []), undefined)
  assert.equal(cue(audio, 1, [advisory]), 'uiAdvisory')
  assert.equal(cue(audio, 20, [{ ...advisory, id: 'different-body' }]), undefined)
  assert.equal(cue(audio, 250, [warning, advisory]), 'conditionWarning')
  assert.equal(cue(audio, 340, [warning, critical]), 'uiCritical')
  assert.equal(cue(audio, 341, [warning]), undefined)
  assert.equal(cue(audio, 342, [critical]), undefined)
  assert.equal(cue(audio, 819, [critical]), undefined)
  assert.equal(cue(audio, 820, [critical]), 'uiCritical')
})

test('an initial, paused or muted warning uses the next interval and makes no immediate stale sound', () => {
  const audio = new InterfaceAudio()
  assert.equal(cue(audio, 10, [critical], false), undefined)
  assert.equal(cue(audio, 40, [critical]), undefined)
  assert.equal(cue(audio, 519, [critical]), undefined)
  assert.equal(cue(audio, 520, [critical]), 'uiCritical')
  assert.equal(cue(audio, 520, [critical], false), undefined)
  assert.equal(cue(audio, 520, [critical]), undefined)
  assert.equal(cue(audio, 3, [critical]), undefined)
  assert.equal(cue(audio, 4, []), undefined)
})

test('completion requires a new committed tray identifier and consumes silent or pre-existing states', () => {
  const audio = new InterfaceAudio()
  assert.equal(audio.completed([1, undefined], false), false)
  assert.equal(audio.completed([1, undefined], true), false)
  assert.equal(audio.completed([undefined, undefined], true), false)
  assert.equal(audio.completed([undefined, 1], true), true)
  assert.equal(audio.completed([undefined, 1], true), false)
  assert.equal(audio.completed([2, 1], false), false)
  assert.equal(audio.completed([2, 1], true), false)
  // Whatever finished out of sight stays silent on return.
  assert.equal(audio.completed(undefined, true), false)
  assert.equal(audio.completed([3, 1], true), false)
  assert.equal(audio.completed([3, 4], true), true)
})
