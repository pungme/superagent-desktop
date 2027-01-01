import { expect, it } from 'vitest'
import { isMonth, likelyMonth, monthAfter, monthWords } from './months'

it('months, over the turn of the year', () => {
  expect(monthAfter('2026-12', 1)).toBe('2027-01')
  expect(monthAfter('2027-01', -1)).toBe('2026-12')
  expect(likelyMonth(new Date(2027, 0, 3))).toBe('2026-12')
  expect(likelyMonth(new Date(2027, 0, 25))).toBe('2027-01')
  expect(monthWords('2026-12')).toBe('December 2026')
  for (const bad of ['2026-13', '2026-1', '', null, '2026-12-01']) expect(isMonth(bad)).toBe(false)
})
