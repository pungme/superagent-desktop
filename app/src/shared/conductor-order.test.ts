import { describe, expect, it } from 'vitest'
import {
  applyOrder,
  dropSlot,
  moveBy,
  moveTo,
  numberedTargets,
  parseOrder
} from './conductor-order'

const id = (x: { id: string }): string => x.id
const rows = (...ids: string[]): { id: string }[] => ids.map((i) => ({ id: i }))

describe('conductor order', () => {
  it('reads a saved order defensively', () => {
    expect(parseOrder(null)).toEqual([])
    expect(parseOrder('not json')).toEqual([])
    expect(parseOrder('{"a":1}')).toEqual([])
    expect(parseOrder('["a", 3, "b", "a", ""]')).toEqual(['a', 'b'])
  })

  it('sorts by the saved order, new projects last in their own order', () => {
    expect(applyOrder(rows('a', 'b', 'c', 'd'), ['c', 'a'], id).map(id)).toEqual([
      'c',
      'a',
      'b',
      'd'
    ])
    expect(applyOrder(rows('a', 'b'), [], id).map(id)).toEqual(['a', 'b'])
    // A project that lost its Conductor is simply absent.
    expect(applyOrder(rows('b'), ['gone', 'b'], id).map(id)).toEqual(['b'])
  })

  it('moves to a place and by one, clamped, never wrapping', () => {
    expect(moveTo(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a'])
    expect(moveTo(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
    expect(moveTo(['a', 'b', 'c'], 'b', 99)).toEqual(['a', 'c', 'b'])
    expect(moveTo(['a', 'b'], 'x', 0)).toEqual(['a', 'b'])
    expect(moveBy(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveBy(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveBy(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c'])
  })

  it('finds the slot from the other cards’ middles', () => {
    const mids = [40, 126, 212] // three 80px cards 6px apart
    expect(dropSlot(mids, 10)).toBe(0)
    expect(dropSlot(mids, 41)).toBe(1)
    expect(dropSlot(mids, 200)).toBe(2)
    expect(dropSlot(mids, 500)).toBe(3)
  })

  it('numbers the Conductors first, then the other projects', () => {
    expect(numberedTargets(['c', 'a'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'a', 'b', 'd'])
    expect(numberedTargets([], ['a', 'b'])).toEqual(['a', 'b'])
  })
})
