import assert from 'node:assert/strict'
import test from 'node:test'
import { lifetimeText } from './online/lifetime.ts'

test('a lifetime counts in ticks of the server, and never promises a moment while someone is near', () => {
  const text = (expiresAtTick: string | null, tick = 1000) => lifetimeText({ grade: 'rare', expiresAtTick }, tick).left
  assert.equal(text(String(1000 + 60 * 60 * 90)), '1 h 30 min left')
  assert.equal(text('1001'), '1 min left')
  assert.match(text('1000'), /Time is up. It disappears once nobody is within 100 m/)
  assert.equal(text(null), 'Never disappears by itself')
  assert.equal(lifetimeText({ grade: null, expiresAtTick: null }, 0).grade, 'No grade')
})
