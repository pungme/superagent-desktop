import { describe, expect, it } from 'vitest'
import { Virtualizer } from '@tanstack/react-virtual'
import { followRowResizes, movesWithRow } from './row-resize'

describe('movesWithRow', () => {
  it('a row measured before moves the view only when it is wholly above it', () => {
    expect(movesWithRow({ start: 0 }, 500, 500)).toBe(true)
    expect(movesWithRow({ start: 0 }, 500, 499)).toBe(false)
    expect(movesWithRow({ start: 600 }, 500, 500)).toBe(false)
  })

  it('a row measured for the first time moves it when it starts above', () => {
    expect(movesWithRow({ start: 450 }, undefined, 500)).toBe(true)
    expect(movesWithRow({ start: 500 }, undefined, 500)).toBe(false)
  })
})

describe('followRowResizes', () => {
  /** A view of 400 px at 5,000 px, scrolled there by going up. */
  const scrolledUp = (): { v: Virtualizer<Element, Element>; wrote: number[] } => {
    const wrote: number[] = []
    const v = new Virtualizer<Element, Element>({
      count: 100,
      getScrollElement: () => null,
      estimateSize: () => 100,
      initialOffset: 5000,
      scrollToFn: (offset, { adjustments }) => void wrote.push(offset + (adjustments ?? 0)),
      observeElementRect: () => undefined,
      observeElementOffset: () => undefined
    })
    v.getTotalSize()
    v.resizeItem(10, 600)
    v.getTotalSize()
    wrote.length = 0
    v.scrollDirection = 'backward'
    v.isScrolling = true
    return { v, wrote }
  }

  it('keeps the view in place when a row above changes height while scrolling up', () => {
    const { v, wrote } = scrolledUp()
    const at = v.scrollOffset ?? 5000
    followRowResizes(v)
    v.resizeItem(10, 128)
    expect(wrote).toEqual([at - 472])
    v.getTotalSize()
    v.resizeItem(10, 600)
    expect(wrote).toEqual([at - 472, at])
  })

  it('draws the list again before the paint when a row changes height in the view, once for all of them', async () => {
    const { v, wrote } = scrolledUp()
    let drawn = 0
    followRowResizes(v, () => void drawn++)
    const at = v.getVirtualItemForOffset(v.scrollOffset ?? 5000)!.index
    v.resizeItem(at + 1, 200)
    v.resizeItem(at + 2, 200)
    await Promise.resolve()
    expect(drawn).toBe(0) // measured for the first time: that is in React's own commit
    v.resizeItem(at + 1, 40)
    v.resizeItem(at + 2, 40)
    await Promise.resolve()
    expect(drawn).toBe(1)
    expect(wrote).toEqual([])
    v.resizeItem(99, 200)
    await Promise.resolve()
    v.resizeItem(99, 300)
    await Promise.resolve()
    expect(drawn).toBe(1) // the last row: nothing below it
  })

  it('the library alone does not: if this fails, it learned to and this file can go', () => {
    const { v, wrote } = scrolledUp()
    v.resizeItem(10, 128)
    expect(wrote).toEqual([])
  })
})
