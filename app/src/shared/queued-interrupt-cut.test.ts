import { expect, it } from 'vitest'
import { fromCutRun, queueOnce } from './queued-interrupt'

it('everything from the run the window cut is quiet, until the next run is up', () => {
  expect(fromCutRun(null, 'a')).toBe(false)
  expect(fromCutRun(null, null)).toBe(false)
  expect(fromCutRun('a', 'a')).toBe(true)
  expect(fromCutRun('a', null)).toBe(true)
  expect(fromCutRun('a', 'b')).toBe(false)
})

it('two messages with the same words are two messages; the same one twice is one', () => {
  const list: { id?: string; text: string }[] = [{ text: 'yes' }]
  expect(queueOnce(list, { id: 'a', text: 'yes' })).toBe(true)
  expect(queueOnce(list, { id: 'b', text: 'yes' })).toBe(true)
  expect(queueOnce(list, { id: 'b', text: 'yes' })).toBe(false)
  expect(list).toHaveLength(3)
})
