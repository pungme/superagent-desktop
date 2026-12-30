import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  boardViewOf,
  chatBasis,
  columnsRoom,
  DIVIDER_W,
  frontTab,
  othersOpen,
  paneBasis,
  settleTabs,
  shareAt,
  TAB_STRIP_W,
  type DeskTabsOpen
} from './desk-tabs'
import {
  CHAT_MIN,
  clampCompact,
  COMPACT_MAX,
  roomNeed,
  VIEW_MIN
} from '../../../shared/conductor-split'

const none: DeskTabsOpen = { files: false, board: false, term: false, browser: false }
const open = (...t: (keyof DeskTabsOpen)[]): DeskTabsOpen =>
  Object.fromEntries(
    Object.keys(none).map((k) => [k, t.includes(k as keyof DeskTabsOpen)])
  ) as DeskTabsOpen

describe('the view the board pane shows', () => {
  it('Builds stays until it is known that the project ships none; anything unknown is Todo', () => {
    expect(boardViewOf('contacts', false)).toBe('contacts')
    expect(boardViewOf('builds', true)).toBe('builds')
    expect(boardViewOf('builds', undefined)).toBe('builds')
    expect(boardViewOf('builds', false)).toBe('todo')
    expect(boardViewOf('sessions', true)).toBe('todo')
    expect(boardViewOf(null, undefined)).toBe('todo')
  })
})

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

describe('the strip takes its width from the pane, not from the chat', () => {
  /** A `calc(a% ± bpx)` or `a%` basis in a row `row` px wide. */
  const px = (basis: string, row: number): number => {
    const [, pct, , sign, add] = /([\d.]+)%( ([+-]) ([\d.]+)px)?/.exec(basis)!
    return (Number(pct) / 100) * row + (add ? Number(add) * (sign === '-' ? -1 : 1) : 0)
  }

  it('the chat is as wide as in the same window without a strip', () => {
    for (const full of [600, 924, 1236])
      for (const share of [0.2, 0.336, 0.55, 0.8]) {
        const row = full - TAB_STRIP_W
        const chat = px(chatBasis(share, TAB_STRIP_W), row)
        expect(chat).toBeCloseTo(px(chatBasis(share, 0), full))
        expect(chat + px(paneBasis(share, TAB_STRIP_W), row)).toBeCloseTo(row)
        // Dragging the divider to where it already is changes nothing.
        expect(shareAt(chat, row, TAB_STRIP_W)).toBeCloseTo(share)
      }
  })

  // 2026-12-28: a column dragged to 464px lay 47px over the chat in a 1440px window.
  it('an agents column dragged wide never lies over the chat', () => {
    for (const tree of [0, 220, 264])
      for (let row = tree + TAB_STRIP_W + roomNeed('compact', DIVIDER_W); row <= 2400; row += 7) {
        const column = clampCompact(COMPACT_MAX, columnsRoom(row, tree, TAB_STRIP_W))
        const rest = tree + TAB_STRIP_W + VIEW_MIN + DIVIDER_W + CHAT_MIN
        expect(rest + column).toBeLessThanOrEqual(row)
      }
  })

  it('the stylesheet draws the strip at that width', () => {
    const css = readFileSync(join(__dirname, '../assets/main.css'), 'utf8')
    expect(css).toMatch(new RegExp(`\\.split-divider \\{\\s*width: ${DIVIDER_W}px`))
    expect(css).toMatch(new RegExp(`\\.desk-tabs \\{[^}]*flex: 0 0 ${TAB_STRIP_W}px`))
  })
})
