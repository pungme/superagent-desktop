import { expect, it } from 'vitest'
import { fromCutRun } from './queued-interrupt'

it('everything from the run the window cut is quiet, until the next run is up', () => {
  expect(fromCutRun(null, 'a')).toBe(false)
  expect(fromCutRun(null, null)).toBe(false)
  expect(fromCutRun('a', 'a')).toBe(true)
  expect(fromCutRun('a', null)).toBe(true)
  expect(fromCutRun('a', 'b')).toBe(false)
})
