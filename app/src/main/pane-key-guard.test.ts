import { describe, expect, it } from 'vitest'
import { STOLEN_MS, TYPING_MS, createPaneKeyGuard, replayKey } from './pane-key-guard'

function clock() {
  const c = { t: 1000 }
  return { c, g: createPaneKeyGuard(() => c.t) }
}

describe('pane key guard', () => {
  it('hands the keyboard back when a page takes it mid-typing', () => {
    const { c, g } = clock()
    g.shellKey()
    c.t += 50
    expect(g.paneFocused()).toBe(true)
  })
  it('passes on every key that reached the page after the steal, none dropped', () => {
    const { c, g } = clock()
    g.shellKey()
    c.t += 10
    g.paneFocused()
    // A burst of keys landing in the page before focus is back: each one is for the app.
    for (let i = 0; i < 20; i++) {
      c.t += 30
      expect(g.paneKey()).toBe(true)
    }
  })
  it('keys typed before any steal stay with the page', () => {
    const { g } = clock()
    g.shellKey()
    expect(g.paneKey()).toBe(false)
  })
  it('leaves the page alone once the person clicked in it', () => {
    const { c, g } = clock()
    g.shellKey()
    c.t += 10
    g.paneMouseDown()
    expect(g.paneFocused()).toBe(false)
    expect(g.paneKey()).toBe(false)
  })
  it('a click after a steal makes the page theirs again', () => {
    const { c, g } = clock()
    g.shellKey()
    g.paneFocused()
    c.t += 5
    g.paneMouseDown()
    expect(g.paneKey()).toBe(false)
  })
  it('does not take the keyboard from a page when nobody was typing in the app', () => {
    const { c, g } = clock()
    expect(g.paneFocused()).toBe(false)
    g.shellKey()
    c.t += TYPING_MS + 1
    expect(g.paneFocused()).toBe(false)
  })
  it('stops passing keys on after a pause in the typing', () => {
    const { c, g } = clock()
    g.shellKey()
    g.paneFocused()
    c.t += STOLEN_MS + 1
    expect(g.paneKey()).toBe(false)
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
