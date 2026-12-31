import { describe, expect, it } from 'vitest'
import { askWasGone, noteAskGone } from './ask-images'
import { MAX_BYTES, keepPicture, keptPicture, keptSize } from './picture-memory'

describe('what the window remembers of pictures', () => {
  it('lets the oldest go when it is full, and keeps their sizes', () => {
    const third = 'x'.repeat(MAX_BYTES / 3)
    for (const k of ['a', 'b', 'c', 'd']) keepPicture(k, third, { w: 4, h: 3 })
    expect(['a', 'b', 'c', 'd'].map((k) => !!keptPicture(k))).toEqual([false, true, true, true])
    expect(keptSize('a')).toEqual({ w: 4, h: 3 })
  })

  it('does not keep one larger than all of it, nor lose the others for it', () => {
    keepPicture('small', 'y', { w: 1, h: 1 })
    keepPicture('huge', 'x'.repeat(MAX_BYTES + 1), { w: 9, h: 9 })
    expect(keptPicture('huge')).toBeUndefined()
    expect(keptSize('huge')).toEqual({ w: 9, h: 9 })
    expect(keptPicture('small')).toBe('y')
  })

  it('remembers the last thousand missing ones', () => {
    for (let i = 0; i < 1001; i++) noteAskGone(`/gone/${i}.png`, '/p', true)
    expect(askWasGone('/gone/0.png', '/p')).toBe(false)
    expect(askWasGone('/gone/1.png', '/p')).toBe(true)
    noteAskGone('/gone/1.png', '/p', false)
    expect(askWasGone('/gone/1.png', '/p')).toBe(false)
  })
})
