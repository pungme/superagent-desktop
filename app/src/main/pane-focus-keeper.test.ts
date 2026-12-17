import { describe, expect, it, vi } from 'vitest'
import { createPaneFocusKeeper } from './pane-focus-keeper'

function setup(initial = true) {
  const s = { shell: initial }
  const giveBack = vi.fn(() => {
    s.shell = true
  })
  const k = createPaneFocusKeeper({ shellHasKeyboard: () => s.shell, giveBack })
  return { s, giveBack, k }
}

describe('pane focus keeper', () => {
  it('gives the keyboard back when a page load took it from the message box', () => {
    const { s, giveBack, k } = setup()
    k.begin()
    s.shell = false
    expect(k.settle()).toBe(true)
    expect(giveBack).toHaveBeenCalledTimes(1)
  })
  it('does nothing when the keyboard never moved', () => {
    const { giveBack, k } = setup()
    k.begin()
    expect(k.settle()).toBe(false)
    expect(giveBack).not.toHaveBeenCalled()
  })
  it('leaves the page alone when the person clicked or typed in it', () => {
    const { s, giveBack, k } = setup()
    k.begin()
    k.userTouchedPane()
    s.shell = false
    expect(k.settle()).toBe(false)
    expect(giveBack).not.toHaveBeenCalled()
  })
  it('does not take the keyboard when the app did not have it to begin with', () => {
    const { giveBack, k } = setup(false)
    k.begin()
    expect(k.settle()).toBe(false)
    expect(giveBack).not.toHaveBeenCalled()
  })
  it('hands back once per load, not on every later settle', () => {
    const { s, giveBack, k } = setup()
    k.begin()
    s.shell = false
    k.settle()
    s.shell = false
    expect(k.settle()).toBe(false)
    expect(giveBack).toHaveBeenCalledTimes(1)
  })
})
