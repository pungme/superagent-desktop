import { describe, expect, it } from 'vitest'
import { PictureCache, pictureKey } from './picture-cache'

describe('PictureCache', () => {
  it('gives back what it was given, and the newer picture of the same path', () => {
    const c = new PictureCache(100)
    c.set('a', 'one')
    c.set('a', 'two')
    expect(c.get('a')).toBe('two')
    c.delete('a')
    expect(c.get('a')).toBeUndefined()
  })

  it('lets go of the picture not seen for longest once it is full', () => {
    const c = new PictureCache(10)
    c.set('a', 'aaaa')
    c.set('b', 'bbbb')
    c.get('a')
    c.set('c', 'cccc')
    expect(c.get('b')).toBeUndefined()
    expect(c.get('a')).toBe('aaaa')
    expect(c.get('c')).toBe('cccc')
  })

  it('counts a replaced picture once', () => {
    const c = new PictureCache(10)
    for (let i = 0; i < 20; i++) c.set('a', 'aaaa')
    c.set('b', 'bbbb')
    expect(c.get('a')).toBe('aaaa')
  })

  it('does not empty itself for one picture over the limit', () => {
    const c = new PictureCache(10)
    c.set('a', 'aaaa')
    c.set('big', 'x'.repeat(11))
    expect(c.get('a')).toBe('aaaa')
    expect(c.get('big')).toBeUndefined()
  })

  it('keeps the same name in two folders apart', () => {
    expect(pictureKey('shot.png', '/a')).not.toBe(pictureKey('shot.png', '/b'))
  })
})
