import { expect, test } from 'vitest'
import { ago, quantity, utc } from './format'

test('times are in UTC and numbers have a unit', () => {
  expect(utc('2026-12-30T09:52:32.120Z')).toBe('2026-12-30 09:52:32 UTC')
  const now = Date.parse('2026-12-30T10:00:00Z')
  expect(ago('2026-12-30T09:59:40Z', now)).toBe('20 seconds ago')
  expect(ago('2026-12-28T09:00:00Z', now)).toBe('2 days ago')
  expect(ago('2027-01-01T11:00:00Z', now)).toBe('in 2 days')
  expect(quantity(12500, 'g')).toBe('12,500 g')
})
