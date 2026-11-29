import { describe, it, expect } from 'vitest'
import { FORCE_GAP_MS, mayForce } from './useProjectIcon'

describe('project icons are not read again on every agent turn', () => {
  it('a project is read again at most once per FORCE_GAP_MS, each project on its own', () => {
    expect(mayForce('w1|/p', 1000)).toBe(true)
    // fifteen agents finish turns in the next minutes: none of them goes to disk
    for (let t = 2000; t < 1000 + FORCE_GAP_MS; t += 7000) expect(mayForce('w1|/p', t)).toBe(false)
    expect(mayForce('w2|/q', 5000)).toBe(true)
    expect(mayForce('w1|/p', 1000 + FORCE_GAP_MS)).toBe(true)
  })
})
