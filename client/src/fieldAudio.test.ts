import assert from 'node:assert/strict'
import test from 'node:test'
import { footfall, toolContact } from './audio/fieldAudio.ts'
import { createTopDownState, stepTopDown } from './topDownRuntime.ts'

test('footfalls follow actual movement and ignore duplicate frames and teleports', () => {
  let before = createTopDownState('exterior', true)
  let distance = 0
  let cue
  for (let tick = 0; tick < 30; tick++) {
    const next = stepTopDown(before, [0, 1])
    const event = footfall(before, next, distance)
    distance = event.remainder
    cue ??= event.cue
    before = next
  }
  assert.equal(cue?.id, 'stepRegolith')
  assert.equal(cue?.position.cutoffHz, 1050)
  assert.deepEqual(footfall(before, before, distance), { remainder: distance })
  assert.deepEqual(footfall(before, { ...createTopDownState('interior', true), tick: before.tick + 1,
    player: { ...before.player } }, distance), { remainder: 0 })
})

test('tool sounds follow work milestones and current source custody', () => {
  const source = { id: 'source:landing:mineral:01', kind: 'mineral', work: 0 } as const
  assert.equal(toolContact(null, source, false), undefined)
  const first = { ...source, work: 1 }
  assert.equal(toolContact(source, first, false)?.id, 'mineMineral')
  assert.equal(toolContact(first, { ...source, work: 11 }, false), undefined)
  assert.equal(toolContact(first, { ...source, work: 12 }, false)?.position.cutoffHz, 1050)
  assert.equal(toolContact({ ...source, work: 59 }, first, false)?.id, 'mineMineral')
  assert.equal(toolContact(first, null, false), undefined)
  assert.equal(toolContact(null, { ...source, work: 1, kind: 'biological' }, false)?.id, 'mineBiomass')
})
