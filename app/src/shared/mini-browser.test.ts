import { describe, expect, it } from 'vitest'
import {
  BROWSING_IDLE_MS,
  peekClip,
  BROWSING_WORKING_MS,
  PEEK_ACTIVE_MS,
  PEEK_QUIET_MS,
  ACTIVE_WINDOW_MS,
  browseAction,
  browserLabel,
  browsingEndsIn,
  browsingTitle,
  chatOfPane,
  hostOf,
  isActingNow,
  isBrowsing,
  pageLine,
  peekDelay,
  readFolded,
  writeFolded
} from './mini-browser'

describe('mini browser rules', () => {
  it('reads the chat from a pane id, never a routine or a bare workspace', () => {
    expect(chatOfPane('ws1::chat9')).toBe('chat9')
    expect(chatOfPane('ws1::chat9::t2')).toBe('chat9')
    expect(chatOfPane('ws1')).toBeNull()
    expect(chatOfPane('ws1::routine')).toBeNull()
  })

  it('counts as browsing for a minute while the turn runs, a few seconds after it ends', () => {
    const at = 1_000_000
    expect(isBrowsing(undefined, at, true)).toBe(false)
    expect(isBrowsing(at, at + 30_000, true)).toBe(true)
    expect(isBrowsing(at, at + BROWSING_WORKING_MS, true)).toBe(false)
    expect(isBrowsing(at, at + 3_000, false)).toBe(true)
    expect(isBrowsing(at, at + BROWSING_IDLE_MS, false)).toBe(false)
    expect(browsingEndsIn(at, at + 1_000, false)).toBe(BROWSING_IDLE_MS - 1_000)
    expect(browsingEndsIn(at, at + 99_000, true)).toBe(0)
  })

  it('takes pictures only unfolded, in front and while browsing; faster while it acts', () => {
    const at = 5_000_000
    const base = { at, working: true, folded: false, windowShown: true }
    expect(peekDelay({ ...base, now: at + 1_000 })).toBe(PEEK_ACTIVE_MS)
    expect(peekDelay({ ...base, now: at + 20_000 })).toBe(PEEK_QUIET_MS)
    expect(peekDelay({ ...base, now: at + 1_000, folded: true })).toBeNull()
    expect(peekDelay({ ...base, now: at + 1_000, windowShown: false })).toBeNull()
    expect(peekDelay({ ...base, now: at + 120_000 })).toBeNull()
  })

  it('names the page plainly', () => {
    expect(hostOf('https://www.github.com/a/b')).toBe('github.com')
    expect(hostOf('http://localhost:5173/x')).toBe('localhost:5173')
    expect(hostOf('about:blank')).toBe('')
    expect(hostOf('not a url')).toBe('')
    expect(pageLine('  Pull   requests ', 'https://github.com')).toBe('Pull requests')
    expect(pageLine('', 'https://www.example.com/')).toBe('example.com')
    expect(pageLine('', 'about:blank')).toBe('New tab')
    expect(browserLabel(undefined)).toBe('Superagent browser')
    expect(browserLabel('brave')).toBe('your Brave')
    expect(browsingTitle('https://supabase.com/dashboard')).toBe('Browsing supabase.com')
    expect(browsingTitle(undefined, 'chrome')).toBe('Browsing in your Chrome')
  })

  it('remembers folding per agent', () => {
    expect(readFolded(null).size).toBe(0)
    expect(readFolded('{bad').size).toBe(0)
    const one = writeFolded(new Set(), 'a', true)
    expect([...readFolded(one)]).toEqual(['a'])
    const two = writeFolded(readFolded(one), 'b', true)
    expect([...readFolded(writeFolded(readFolded(two), 'a', false))]).toEqual(['b'])
  })
})

describe('the live browsing signal', () => {
  it('names the action from the latest browser tool call', () => {
    expect(browseAction('mcp__cove-browser__browser_click')).toBe('Clicking')
    expect(browseAction('mcp__cove-browser__browser_navigate')).toBe('Opening a page')
    expect(browseAction('mcp__cove-browser__browser_read_page')).toBe('Reading the page')
    expect(browseAction('mcp__cove-browser__browser_screenshot')).toBe('Taking a screenshot')
    expect(browseAction('browser_scroll')).toBe('Scrolling')
  })
  it('falls back to "Browsing" for other tools, unknown actions and none', () => {
    expect(browseAction('Bash')).toBe('Browsing')
    expect(browseAction('mcp__cove-browser__browser_frobnicate')).toBe('Browsing')
    expect(browseAction(undefined)).toBe('Browsing')
  })
  it('is live only while the turn runs and a call is recent, then goes quiet', () => {
    expect(isActingNow(1000, 1000 + 2000, true)).toBe(true)
    expect(isActingNow(1000, 1000 + ACTIVE_WINDOW_MS, true)).toBe(false)
    expect(isActingNow(1000, 1000 + 2000, false)).toBe(false)
    expect(isActingNow(undefined, 5000, true)).toBe(false)
  })
})

describe('peekClip (2026-12-11, the mini showed a zoomed-out page shrunk in a white frame)', () => {
  it('clips in the view’s points: CSS px times the page zoom', () => {
    // App Store Connect at 67 % in a 900-point pane on a 2x screen.
    const c = peekClip({ pageX: 0, pageY: 300, clientWidth: 1343, clientHeight: 1045, zoom: 0.67 }, 1800, 496)!
    expect(c.width).toBeCloseTo(900, 0)
    expect(c.height).toBeCloseTo(700, 0)
    expect(c.y).toBeCloseTo(201, 0)
    // The picture: 900 × scale × 2 = 496 device px.
    expect(c.width * c.scale * 2).toBeCloseTo(496, 0)
  })
  it('a zoomed-in page is not cut off', () => {
    const c = peekClip({ pageX: 0, pageY: 0, clientWidth: 600, clientHeight: 466, zoom: 1.5 }, 1800, 496)!
    expect(c.width).toBeCloseTo(900, 0)
  })
  it('no zoom, no device width: CSS px as before', () => {
    const c = peekClip({ pageX: 0, pageY: 0, clientWidth: 1440, clientHeight: 900 }, undefined, 480)!
    expect(c).toEqual({ x: 0, y: 0, width: 1440, height: 900, scale: 480 / 1440 })
  })
  it('nothing to take', () => {
    expect(peekClip(undefined, 100, 400)).toBeNull()
    expect(peekClip({ pageX: 0, pageY: 0, clientWidth: 0, clientHeight: 10 }, 0, 400)).toBeNull()
  })
})
