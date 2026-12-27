import { describe, expect, it } from 'vitest'
import { browsingHere, coverKind, type PaneCovers } from './pane-cover'

const none: PaneCovers = {
  overlay: false,
  away: false,
  occluded: false,
  snipping: false,
  menu: false
}

describe('coverKind', () => {
  it('leaves the live page up with nothing over it', () => {
    expect(coverKind(none)).toBe('none')
  })
  it("treats the pane's own menu as gentle: still first, then the view goes", () => {
    expect(coverKind({ ...none, menu: true })).toBe('gentle')
  })
  it('anything else over the page is hard, menu or not', () => {
    for (const k of ['overlay', 'away', 'occluded', 'snipping'] as const) {
      expect(coverKind({ ...none, [k]: true })).toBe('hard')
      expect(coverKind({ ...none, menu: true, [k]: true })).toBe('hard')
    }
  })
})

describe('browsingHere', () => {
  const pane = 'ws1::chatA'
  it('is this chat when the agent drives this pane or one of its tabs', () => {
    expect(browsingHere('ws1::chatA', pane)).toBe(true)
    expect(browsingHere('ws1::chatA::t2', pane)).toBe(true)
    expect(browsingHere('ws1::chatA', 'ws1::chatA::t2')).toBe(true)
  })
  it('is not another chat of the same project (the old project-wide match)', () => {
    expect(browsingHere('ws1::chatB', pane)).toBe(false)
    expect(browsingHere('ws1', pane)).toBe(false)
  })
  it('ignores nothing and routine runs', () => {
    expect(browsingHere(null, pane)).toBe(false)
    expect(browsingHere('ws1::routine', 'ws1::routine')).toBe(false)
  })
  it('matches a bare project pane', () => {
    expect(browsingHere('ws1', 'ws1')).toBe(true)
  })
})
