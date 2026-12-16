import { describe, it, expect } from 'vitest'
import { projectsToKeep, HIDDEN_KEEP_MS } from './mount-keep'

const MIN = 60_000

describe('projectsToKeep', () => {
  const opened = ['a', 'b', 'c', 'd', 'e', 'f']
  const shownAt = { a: 0, b: 1 * MIN, c: 2 * MIN, d: 3 * MIN, e: 4 * MIN, f: 5 * MIN }

  it('keeps everything shown in the last few minutes', () => {
    expect(projectsToKeep(opened, { pinned: new Set(), shownAt, now: 6 * MIN })).toEqual(opened)
  })

  it('lets go of old hidden projects, keeping the three most recent', () => {
    const now = 5 * MIN + HIDDEN_KEEP_MS + 1
    expect(projectsToKeep(opened, { pinned: new Set(), shownAt, now })).toEqual(['d', 'e', 'f'])
  })

  it('never lets go of the project on screen or a pinned one (split, busy chat)', () => {
    const now = 60 * MIN
    expect(projectsToKeep(opened, { active: 'a', pinned: new Set(['b']), shownAt, now })).toEqual([
      'a',
      'b',
      'd',
      'e',
      'f'
    ])
  })

  it('a project never shown counts as oldest', () => {
    expect(
      projectsToKeep(['x', 'a', 'b', 'c'], {
        pinned: new Set(),
        shownAt: { a: 50 * MIN, b: 50 * MIN, c: 50 * MIN },
        now: 70 * MIN
      })
    ).toEqual(['a', 'b', 'c'])
  })

  it('keeps the order it was given', () => {
    expect(projectsToKeep(['f', 'a'], { pinned: new Set(), shownAt, now: 6 * MIN })).toEqual([
      'f',
      'a'
    ])
  })
})
