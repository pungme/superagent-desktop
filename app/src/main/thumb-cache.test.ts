import { describe, it, expect } from 'vitest'
import { ThumbCache } from './thumb-cache'

const t = (n: number): { mediaType: string; data: string } => ({
  mediaType: 'image/jpeg',
  data: 'x'.repeat(n)
})

describe('pictures made for the window, kept in memory', () => {
  it('gives back the same picture for the same file and width', () => {
    const c = new ThumbCache()
    const k = ThumbCache.key('/tmp/a.png', 1000, 50, 900)
    expect(c.get(k)).toBeUndefined()
    c.set(k, t(10))
    expect(c.get(k)?.data).toHaveLength(10)
    expect(c.hits).toBe(1)
    expect(c.misses).toBe(1)
  })

  it('a changed file or another width is another picture', () => {
    const a = ThumbCache.key('/tmp/a.png', 1000, 50, 900)
    expect(ThumbCache.key('/tmp/a.png', 2000, 50, 900)).not.toBe(a)
    expect(ThumbCache.key('/tmp/a.png', 1000, 51, 900)).not.toBe(a)
    expect(ThumbCache.key('/tmp/a.png', 1000, 50, 240)).not.toBe(a)
  })

  it('drops the least recently used first when over its budget', () => {
    const c = new ThumbCache(30, 30)
    c.set('a', t(10))
    c.set('b', t(10))
    c.set('c', t(10))
    expect(c.get('a')).toBeDefined() // a is now the newest
    c.set('d', t(10))
    expect(c.get('b')).toBeUndefined()
    expect(c.get('a')).toBeDefined()
    expect(c.get('c')).toBeDefined()
    expect(c.get('d')).toBeDefined()
    expect(c.usedBytes).toBe(30)
  })

  it('does not keep one picture bigger than the per-picture limit', () => {
    const c = new ThumbCache(100, 20)
    c.set('big', t(21))
    expect(c.get('big')).toBeUndefined()
    expect(c.usedBytes).toBe(0)
  })

  it('replacing a key does not count its bytes twice', () => {
    const c = new ThumbCache(100, 100)
    c.set('a', t(10))
    c.set('a', t(20))
    expect(c.usedBytes).toBe(20)
    expect(c.size).toBe(1)
  })
})
