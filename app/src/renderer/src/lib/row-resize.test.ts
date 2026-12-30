import { describe, expect, it } from 'vitest'
import { Virtualizer } from '@tanstack/react-virtual'
import { followRowResizes, movesWithRow } from './row-resize'

describe('movesWithRow', () => {
  it('a row measured before moves the view only when it is wholly above it', () => {
    expect(movesWithRow({ start: 0, size: 500 }, 500, 500)).toBe(true)
    expect(movesWithRow({ start: 0, size: 500 }, 500, 499)).toBe(false)
    expect(movesWithRow({ start: 600, size: 500 }, 500, 500)).toBe(false)
  })

  it('a row measured for the first time moves it when it starts above', () => {
    expect(movesWithRow({ start: 450, size: 88 }, undefined, 500)).toBe(true)
    expect(movesWithRow({ start: 500, size: 88 }, undefined, 500)).toBe(false)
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

  it('the library alone does not: if this fails, it learned to and this file can go', () => {
    const { v, wrote } = scrolledUp()
    v.resizeItem(10, 128)
    expect(wrote).toEqual([])
  })
})
