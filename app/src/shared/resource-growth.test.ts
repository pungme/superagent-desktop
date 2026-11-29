import { describe, it, expect } from 'vitest'
import { resourceGrowth, type ResourceSample } from './resource-growth'

const s = (timers: number, watchers = 1, children = 0): ResourceSample => ({
  timers,
  watchers,
  children
})

describe('resourceGrowth', () => {
  it('quiet when counts hold steady or wobble', () => {
    expect(resourceGrowth([s(3), s(4), s(3), s(5), s(4), s(4)])).toBeNull()
  })
  it('warns when a count rises in every look for five minutes', () => {
    expect(resourceGrowth([s(3), s(5), s(8), s(12), s(20), s(31)])).toMatch(
      /timers keep growing: 3 → 5/
    )
  })
  it('warns past a limit', () => {
    expect(resourceGrowth([s(3, 25)])).toMatch(/25 live watchers/)
  })
})
