import { describe, expect, it } from 'vitest'
import { sidebarVisible, toggleSidebarState, type SidebarState } from './sidebar-toggle'

const press = (s: SidebarState, folded: boolean): SidebarState => toggleSidebarState(s, folded)

describe('the sidebar key', () => {
  it('folds and shows a plain sidebar', () => {
    let s: SidebarState = { collapsed: false, peek: false }
    s = press(s, false)
    expect(sidebarVisible(s, false)).toBe(false)
    s = press(s, false)
    expect(sidebarVisible(s, false)).toBe(true)
  })

  it('shows on the FIRST press a sidebar the person hid, in a narrow Conductor', () => {
    const s = press({ collapsed: true, peek: false }, true)
    expect(sidebarVisible(s, true)).toBe(true)
  })

  it('every press changes what is on screen, in a narrow Conductor', () => {
    for (const start of [
      { collapsed: false, peek: false },
      { collapsed: false, peek: true },
      { collapsed: true, peek: false }
    ]) {
      const next = press(start, true)
      expect(sidebarVisible(next, true)).not.toBe(sidebarVisible(start, true))
    }
  })

  it('two presses in a narrow Conductor come back to where they began', () => {
    const start = { collapsed: false, peek: false }
    expect(sidebarVisible(press(press(start, true), true), true)).toBe(false)
  })

  it('a peek never survives into a plain window', () => {
    expect(press({ collapsed: false, peek: true }, false).peek).toBe(false)
  })
})
