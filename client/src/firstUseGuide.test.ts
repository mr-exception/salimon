import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_USE_KEY, nextGuideTopic, readGuideProgress, recordGuideProgress } from './firstUseGuide.ts'

test('first-use tips prioritize the active context and retain dismissals until actual completion', () => {
  const eligible = { hazards: true, movement: true, inventory: true }
  assert.equal(nextGuideTopic({}, eligible), 'hazards')
  const dismissed = recordGuideProgress({}, 'hazards', 'dismissed')
  assert.equal(nextGuideTopic(dismissed, eligible), 'inventory')
  assert.equal(nextGuideTopic(dismissed, { movement: true }), 'movement')
  const completed = recordGuideProgress(dismissed, 'hazards', 'complete')
  assert.equal(completed.hazards, 'complete')
  assert.equal(recordGuideProgress(completed, 'hazards', 'dismissed'), completed)
  assert.equal(nextGuideTopic(completed, { hazards: true }), undefined)
})

test('old, malformed and inaccessible guidance storage have safe defaults', () => {
  assert.deepEqual(readGuideProgress({ getItem: key => {
    assert.equal(key, FIRST_USE_KEY)
    return '{"movement":"complete","context":"dismissed","flight":true,"removed":"complete"}'
  } }), { movement: 'complete', context: 'dismissed' })
  for (const raw of [null, '[]', '0', 'false', '{']) {
    assert.equal(readGuideProgress({ getItem: () => raw }), null)
  }
  assert.equal(readGuideProgress({ getItem() { throw new Error('Unavailable') } }), null)
})
