import { describe, expect, it } from 'vitest'
import {
  MAX_RECTS,
  inRegions,
  normalChord,
  parseGuardReport,
  parseRects,
  personIsTyping,
  screenRegions,
  selfKeysRefusal,
  touchesRegions,
  type GuardReport
} from './self-guard'

const base: GuardReport = {
  regions: [{ x: 100, y: 200, w: 300, h: 50 }],
  pending: false,
  focusIn: false,
  editable: true,
  composer: false,
  typedAt: 0,
  zoom: 1
}
const ctx = (r: Partial<GuardReport> = {}, o: { own?: number; keys?: boolean } = {}) => ({
  report: { ...base, ...r },
  now: 1_000_000,
  lastOwnKeyAt: o.own ?? 0,
  appHasKeys: o.keys ?? true
})

describe('the report is trusted only when whole', () => {
  it('parses a good one and refuses anything malformed', () => {
    expect(parseGuardReport({ ...base })).toEqual(base)
    expect(parseGuardReport(null)).toBeNull()
    expect(parseGuardReport({ ...base, regions: 'x' })).toBeNull()
    expect(parseGuardReport({ ...base, regions: [{ x: 1, y: 2, w: NaN, h: 3 }] })).toBeNull()
    expect(parseGuardReport({ ...base, zoom: 0 })).toBeNull()
    expect(parseGuardReport({ ...base, pending: 'no' })).toBeNull()
    // Cut short it would lose the places noted last.
    const many = (n: number): unknown[] => Array.from({ length: n }, () => base.regions[0])
    expect(parseRects(many(MAX_RECTS))).toHaveLength(MAX_RECTS)
    expect(parseRects(many(MAX_RECTS + 1))).toBeNull()
  })
})

describe('regions', () => {
  it('are placed on the screen, scaled by the zoom and padded', () => {
    const r = screenRegions({ ...base, zoom: 2 }, { x: 10, y: 20 }, 0)
    expect(r).toEqual([{ x: 210, y: 420, w: 600, h: 100 }])
    expect(inRegions(r, 211, 421)).toBe(true)
    expect(inRegions(r, 209, 421)).toBe(false)
    expect(touchesRegions(r, { x: 800, y: 500, w: 50, h: 50 })).toBe(true)
    expect(touchesRegions(r, { x: 811, y: 521, w: 5, h: 5 })).toBe(false)
  })
})

describe('keys in Superagent', () => {
  it('go only to the main window', () => {
    expect(selfKeysRefusal({ type: 'type', text: 'hi' }, ctx({}, { keys: false }))).toMatch(/not in Superagent's main window/)
  })
  it('are refused while the focus is in a refused region', () => {
    expect(selfKeysRefusal({ type: 'key', keys: 'return' }, ctx({ focusIn: true }))).toMatch(/permission/)
    expect(selfKeysRefusal({ type: 'type', text: 'x' }, ctx({ focusIn: true, editable: false }))).toMatch(/permission/)
  })
  it('type only into a text field, and never a tab or control character (a Tab then Return would press a button)', () => {
    expect(selfKeysRefusal({ type: 'type', text: 'hello' }, ctx())).toBeNull()
    expect(selfKeysRefusal({ type: 'type', text: 'a\tb' }, ctx())).toMatch(/control characters/)
    expect(selfKeysRefusal({ type: 'type', text: 'a\u001bb' }, ctx())).toMatch(/control characters/)
    expect(selfKeysRefusal({ type: 'type', text: 'hello' }, ctx({ editable: false }))).toMatch(/not in a text field/)
  })
  it('press editing chords, and no other command chord (⌘Q quits, ⌘↩ allows, ⌘, opens settings)', () => {
    for (const k of ['cmd+a', 'command+c', 'cmd+v', 'cmd+shift+z', 'return', 'tab', 'shift+tab', 'down', 'backspace'])
      expect(selfKeysRefusal({ type: 'key', keys: k }, ctx()), k).toBeNull()
    for (const k of ['cmd+q', 'cmd+return', 'cmd+w', 'cmd+,', 'cmd+backspace', 'ctrl+tab', 'alt+return', 'cmd+i', 'cmd+shift+up', 'cmd+h'])
      expect(selfKeysRefusal({ type: 'key', keys: k }, ctx()), k).toMatch(/own shortcuts/)
  })
  it('do not press Esc or a digit while something waits on the person (they answer a question or deny a request)', () => {
    expect(selfKeysRefusal({ type: 'key', keys: 'escape' }, ctx({ pending: true }))).toMatch(/open/)
    expect(selfKeysRefusal({ type: 'key', keys: '1' }, ctx({ pending: true }))).toMatch(/open/)
    expect(selfKeysRefusal({ type: 'key', keys: 'escape' }, ctx({ pending: false }))).toBeNull()
  })
  it("do not go in while the person types, but the agent's own keys do not count as theirs", () => {
    const now = 1_000_000
    expect(selfKeysRefusal({ type: 'type', text: 'x' }, ctx({ typedAt: now - 2000 }))).toMatch(/typing/)
    expect(selfKeysRefusal({ type: 'type', text: 'x' }, ctx({ typedAt: now - 9000 }))).toBeNull()
    // The agent's last key action ended just after that key was seen.
    expect(selfKeysRefusal({ type: 'type', text: 'x' }, ctx({ typedAt: now - 2000 }, { own: now - 1500 }))).toBeNull()
    // The person typed well after the agent stopped.
    expect(personIsTyping({ ...base, typedAt: now - 1000 }, now, now - 6000)).toBe(true)
  })
  it('never send what is written in a message box: a draft only (Return, a newline, no Send)', () => {
    const box = { composer: true }
    expect(selfKeysRefusal({ type: 'type', text: 'a draft' }, ctx(box))).toBeNull()
    expect(selfKeysRefusal({ type: 'type', text: 'line one\nline two' }, ctx(box))).toMatch(/sent by the person/)
    for (const k of ['return', 'enter', 'cmd+return']) expect(selfKeysRefusal({ type: 'key', keys: k }, ctx(box)), k).not.toBeNull()
    expect(selfKeysRefusal({ type: 'key', keys: 'shift+return' }, ctx(box))).toBeNull()
    // A one-line field (search, rename) keeps its Return.
    expect(selfKeysRefusal({ type: 'key', keys: 'return' }, ctx())).toBeNull()
  })
  it('does not cut, nor open the palette', () => {
    for (const k of ['cmd+x', 'cmd+f']) expect(selfKeysRefusal({ type: 'key', keys: k }, ctx()), k).toMatch(/own shortcuts/)
  })
  it('reads chords the way the helper does', () => {
    expect(normalChord('Command+Shift+Z')).toBe('cmd+shift+z')
    expect(normalChord('opt+esc')).toBe('alt+esc')
  })
})
