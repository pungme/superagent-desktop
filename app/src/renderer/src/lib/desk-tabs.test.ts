import { describe, expect, it } from 'vitest'
import { frontTab, othersOpen, settleTabs, type DeskTabsOpen } from './desk-tabs'

const none: DeskTabsOpen = { files: false, board: false, term: false, browser: false }
const open = (...t: (keyof DeskTabsOpen)[]): DeskTabsOpen =>
  Object.fromEntries(
    Object.keys(none).map((k) => [k, t.includes(k as keyof DeskTabsOpen)])
  ) as DeskTabsOpen

describe('desk tabs', () => {
  it('one or none open: nothing to close', () => {
    expect(settleTabs(none, [], false)).toEqual({ keep: null, close: [] })
    expect(settleTabs(open('term'), ['term'], false)).toEqual({ keep: 'term', close: [] })
  })

  it('the one just opened wins, whatever was in front', () => {
    expect(settleTabs(open('term', 'browser'), ['browser'], false)).toEqual({
      keep: 'browser',
      close: ['term']
    })
    expect(settleTabs(open('board', 'files'), ['files'], false).close).toEqual(['board'])
    expect(settleTabs(open('files', 'board', 'term', 'browser'), ['board'], false).close).toEqual([
      'files',
      'term',
      'browser'
    ])
  })

  it("an agent's browsing never takes the desk from the person's tab", () => {
    expect(settleTabs(open('term', 'browser'), ['browser'], true)).toEqual({
      keep: 'term',
      close: ['browser']
    })
    // With nothing else open it shows, as before.
    expect(settleTabs(open('browser'), ['browser'], true)).toEqual({ keep: 'browser', close: [] })
  })

  it('several saved open by an older build: the one the desk drew in front stays', () => {
    expect(frontTab(open('browser', 'board'))).toBe('board')
    expect(settleTabs(open('browser', 'board', 'files'), [], false)).toEqual({
      keep: 'board',
      close: ['files', 'browser']
    })
    expect(settleTabs(open('files', 'browser'), [], false).keep).toBe('files')
  })

  it('othersOpen lists only the open ones', () => {
    expect(othersOpen('term', open('term', 'browser'))).toEqual(['browser'])
    expect(othersOpen('files', none)).toEqual([])
  })
})
