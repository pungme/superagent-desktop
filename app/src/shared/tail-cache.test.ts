import { describe, expect, it } from 'vitest'
import { TailCache } from './tail-cache'

describe('TailCache', () => {
  it('reads once until the chat gets a new event, its project is cleared, or a minute passes', () => {
    let t = 0
    let reads = 0
    const c = new TailCache<number>(60_000, 2000, () => t)
    const read = (): number[] => [++reads]
    expect(c.get('a|10', 'a', read)).toEqual([1])
    expect(c.get('a|10', 'a', read)).toEqual([1])
    c.touch('b') // another chat's event changes nothing for a
    expect(c.get('a|10', 'a', read)).toEqual([1])
    c.touch('a')
    expect(c.get('a|10', 'a', read)).toEqual([2])
    c.touchAll()
    expect(c.get('a|10', 'a', read)).toEqual([3])
    t = 60_000
    expect(c.get('a|10', 'a', read)).toEqual([4])
  })
  it('hands out a copy, so a caller reversing it cannot change the next answer', () => {
    const c = new TailCache<number>()
    c.get('k', 'a', () => [1, 2, 3]).reverse()
    expect(c.get('k', 'a', () => [9])).toEqual([1, 2, 3])
  })
})
