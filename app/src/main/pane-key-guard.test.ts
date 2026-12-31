import { describe, expect, it } from 'vitest'
import {
  ACTED_MS,
  APP_PLACE,
  TAB_MS,
  TYPING_MS,
  createKeyboardOwner,
  replayKey
} from './pane-key-guard'

const PAGE = 'ws::chat'
const OTHER = 'ws::chat::t1'

function clock() {
  const c = { t: 1000 }
  return { c, g: createKeyboardOwner(() => c.t) }
}

describe('who the keyboard belongs to', () => {
  it('a page that takes it mid-typing hands it back, and every key it got is passed on', () => {
    const { c, g } = clock()
    g.key(APP_PLACE, 'a')
    expect(g.paneFocused(PAGE)).toBe(APP_PLACE)
    for (let i = 0; i < 20; i++) {
      c.t += 300
      expect(g.key(PAGE, 'b')).toBe(APP_PLACE)
    }
  })
  it('a pause, however long, does not give it to the page', () => {
    const { c, g } = clock()
    g.key(APP_PLACE, 'a')
    c.t += 10 * 60_000
    expect(g.paneFocused(PAGE)).toBe(APP_PLACE)
    expect(g.key(PAGE, 'b')).toBe(APP_PLACE)
  })
  it('clicking into the message box is enough, before any key', () => {
    const { g } = clock()
    g.mouseDown(PAGE)
    g.mouseDown(APP_PLACE)
    expect(g.paneFocused(PAGE)).toBe(APP_PLACE)
  })
  it('a click in the page makes it theirs at once, however fresh the last key in the app', () => {
    const { g } = clock()
    g.key(APP_PLACE, 'a')
    g.mouseDown(PAGE)
    expect(g.paneFocused(PAGE)).toBeNull()
    expect(g.key(PAGE, 'b')).toBeNull()
    expect(g.owner()).toBe(PAGE)
  })
  it('another tab loading does not take it from the page they type in', () => {
    const { g } = clock()
    g.mouseDown(PAGE)
    g.key(PAGE, 'a')
    expect(g.paneFocused(OTHER)).toBe(PAGE)
    expect(g.key(OTHER, 'b')).toBe(PAGE)
  })
  it('Tab out of the app into the page is the person moving', () => {
    const { c, g } = clock()
    g.key(APP_PLACE, 'Tab')
    c.t += TAB_MS
    expect(g.paneFocused(PAGE)).toBeNull()
    expect(g.owner()).toBe(PAGE)
  })
  it('knows when they are typing in a page, and what they just touched', () => {
    const { c, g } = clock()
    g.mouseDown(PAGE)
    const inPage = (p: string): boolean => p === PAGE
    expect(g.typingIn(inPage)).toBe(false)
    expect(g.actedIn(PAGE)).toBe(true)
    g.key(PAGE, 'a')
    expect(g.typingIn(inPage)).toBe(true)
    c.t += TYPING_MS + 1
    expect(g.typingIn(inPage)).toBe(false)
    c.t += ACTED_MS
    expect(g.actedIn(PAGE)).toBe(false)
    g.key(APP_PLACE, 'a')
    expect(g.typingIn(inPage)).toBe(false)
  })
})

describe('replayKey', () => {
  it('a letter is a key down plus the character', () => {
    expect(replayKey({ type: 'keyDown', key: 'h' })).toEqual([
      { type: 'keyDown', keyCode: 'h', modifiers: [] },
      { type: 'char', keyCode: 'h', modifiers: [] }
    ])
  })
  it('keeps shift and types the shifted character', () => {
    expect(replayKey({ type: 'keyDown', key: 'H', shift: true })[1]).toEqual({
      type: 'char',
      keyCode: 'H',
      modifiers: ['shift']
    })
  })
  it('space, Enter and Backspace by their names; Enter types nothing extra', () => {
    expect(replayKey({ type: 'keyDown', key: ' ' }).map((e) => e.keyCode)).toEqual(['Space', ' '])
    expect(replayKey({ type: 'keyDown', key: 'Enter' })).toEqual([
      { type: 'keyDown', keyCode: 'Enter', modifiers: [] }
    ])
    expect(replayKey({ type: 'keyDown', key: 'Backspace' })[0].keyCode).toBe('Backspace')
  })
  it('a ⌘ shortcut is a key down only, no typed character', () => {
    expect(replayKey({ type: 'keyDown', key: 'a', meta: true })).toEqual([
      { type: 'keyDown', keyCode: 'a', modifiers: ['meta'] }
    ])
  })
  it('key up replays as key up; a lone modifier replays as nothing', () => {
    expect(replayKey({ type: 'keyUp', key: 'h' })).toEqual([
      { type: 'keyUp', keyCode: 'h', modifiers: [] }
    ])
    expect(replayKey({ type: 'keyDown', key: 'Shift', shift: true })).toEqual([])
  })
})

it('one click or key is one gesture; a key held down does not make more', () => {
  const { c, g } = clock()
  expect(g.gesture(PAGE)).toBeNull()
  g.mouseDown(PAGE)
  const first = g.gesture(PAGE)
  c.t += 100
  expect(g.gesture(PAGE)).toBe(first)
  for (let i = 0; i < 5; i++) {
    c.t += 30
    g.key(PAGE, 'a', true)
  }
  expect(g.gesture(PAGE)).toBe(first)
  g.key(PAGE, 'b')
  expect(g.gesture(PAGE)).not.toBe(first)
  expect(g.gesture(OTHER)).toBeNull()
  c.t += ACTED_MS + 1
  expect(g.gesture(PAGE)).toBeNull()
})
