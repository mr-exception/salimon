import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_USE_KEY, localGuide, type GuideTopic, nextGuideTopic, readGuideProgress, recordGuideProgress } from './firstUseGuide.ts'

test('first-use tips prioritize the active context and retain dismissals until actual completion', () => {
  const eligible = { hazards: true, movement: true, inventory: true }
  assert.equal(nextGuideTopic(localGuide, {}, eligible), 'hazards')
  const dismissed = recordGuideProgress<GuideTopic>({}, 'hazards', 'dismissed')
  assert.equal(nextGuideTopic(localGuide, dismissed, eligible), 'inventory')
  assert.equal(nextGuideTopic(localGuide, dismissed, { movement: true }), 'movement')
  const completed = recordGuideProgress(dismissed, 'hazards', 'complete')
  assert.equal(completed.hazards, 'complete')
  assert.equal(recordGuideProgress(completed, 'hazards', 'dismissed'), completed)
  assert.equal(nextGuideTopic(localGuide, completed, { hazards: true }), undefined)
})

test('old, malformed and inaccessible guidance storage have safe defaults', () => {
  assert.deepEqual(readGuideProgress(localGuide, { getItem: key => {
    assert.equal(key, FIRST_USE_KEY)
    return '{"movement":"complete","context":"dismissed","flight":true,"removed":"complete"}'
  } }), { movement: 'complete', context: 'dismissed' })
  for (const raw of [null, '[]', '0', 'false', '{']) {
    assert.equal(readGuideProgress(localGuide, { getItem: () => raw }), null)
  }
  assert.equal(readGuideProgress(localGuide, { getItem() { throw new Error('Unavailable') } }), null)
})
