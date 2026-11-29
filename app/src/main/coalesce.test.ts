import { describe, it, expect } from 'vitest'
import { coalesce } from './coalesce'

describe('one run per key, shared by those who ask meanwhile', () => {
  it('a burst of asks costs two runs, and each answer is from a run that began after the ask', async () => {
    let runs = 0
    let state = 'a'
    const release: (() => void)[] = []
    const get = coalesce(async () => {
      runs++
      const seen = state
      await new Promise<void>((r) => release.push(r))
      return seen
    })
    const first = get('p')
    await Promise.resolve()
    state = 'b' // changed after the first run began
    const burst = [get('p'), get('p'), get('p')]
    await Promise.resolve()
    expect(runs).toBe(1)
    release.shift()!()
    expect(await first).toBe('a')
    await new Promise((r) => setTimeout(r, 0))
    expect(runs).toBe(2)
    release.shift()!()
    expect(await Promise.all(burst)).toEqual(['b', 'b', 'b'])
    // Quiet again: the next ask runs afresh.
    const later = get('p')
    await new Promise((r) => setTimeout(r, 0))
    expect(runs).toBe(3)
    release.shift()!()
    expect(await later).toBe('b')
  })

  it('keys are separate, and a failed run fails only its own callers', async () => {
    let n = 0
    const get = coalesce(async (k: string) => {
      n++
      if (k === 'bad') throw new Error('no')
      return k
    })
    await expect(get('bad')).rejects.toThrow('no')
    expect(await Promise.all([get('x'), get('y')])).toEqual(['x', 'y'])
    expect(n).toBe(3)
  })
})
