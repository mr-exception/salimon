import assert from 'node:assert/strict'
import test from 'node:test'
import { lifetimeText } from './online/lifetime.ts'

test('a lifetime counts in ticks of the server, and never promises a moment while someone is near', () => {
  const of = (expiresAtTick: string | null) => lifetimeText({ grade: 'rare', expiresAtTick }, 1000), text = (expiresAtTick: string | null) => of(expiresAtTick).left
  assert.equal(text(String(1000 + 60 * 60 * 90)), '1 h 30 min left')
  assert.equal(text('1001'), '1 min left')
  assert.deepEqual(of('1000'), { grade: 'Rare', expired: true, left: 'Time is up', nearby: 'It disappears once nobody is within 100 m' })
  assert.equal(of('1001').nearby, 'It stays for as long as anyone is within 100 m')
  assert.deepEqual(of(null), { grade: 'Rare', expired: false, left: 'Never disappears by itself', nearby: undefined })
  assert.equal(lifetimeText({ grade: null, expiresAtTick: null }, 0).grade, 'No grade')
})
