import { describe, it, expect } from 'vitest'
import { holdPaletteFocus, CLAIM_AT_MS, type PaletteFocusEnv } from './palette-focus'

/** A tiny page: one active element, the palette's own elements, and a manual clock. */
function page() {
  const field = { name: 'field', focus: () => void (s.active = field) } as unknown as HTMLElement
  const row = { name: 'row' } as unknown as Element
  const behind = { name: 'composer' } as unknown as Element
  const s = {
    active: null as Element | null,
    shellFocused: 0,
    timers: [] as { ms: number; fn: () => void; dead: boolean }[]
  }
  const env: PaletteFocusEnv = {
    field: () => field,
    active: () => s.active,
    inside: (el) => el === field || el === row,
    focusShell: () => void s.shellFocused++,
    later: (fn, ms) => {
      const t = { ms, fn, dead: false }
      s.timers.push(t)
      return () => void (t.dead = true)
    }
  }
  const tick = (ms: number): void =>
    s.timers.filter((t) => t.ms === ms && !t.dead).forEach((t) => t.fn())
  return { s, env, field, row, behind, tick }
}

describe('holdPaletteFocus', () => {
  it('asks the shell for the OS keyboard focus (a native view may hold it) and focuses the field', () => {
    const p = page()
    holdPaletteFocus(p.env)
    expect(p.s.shellFocused).toBe(1)
    expect(p.s.active).toBe(p.field)
  })

  it('takes the field back when something steals focus after the first try', () => {
    const p = page()
    holdPaletteFocus(p.env)
    p.s.active = p.behind // the chat composer refocuses itself a beat after the switch
    p.tick(CLAIM_AT_MS[2])
    expect(p.s.active).toBe(p.field)
    p.s.active = null // body
    p.tick(CLAIM_AT_MS[4])
    expect(p.s.active).toBe(p.field)
  })

  it('leaves focus alone once it is on something inside the palette', () => {
    const p = page()
    holdPaletteFocus(p.env)
    p.s.active = p.row
    p.tick(CLAIM_AT_MS[3])
    expect(p.s.active).toBe(p.row)
  })

  it('stops claiming after cancel', () => {
    const p = page()
    const stop = holdPaletteFocus(p.env)
    stop()
    p.s.active = p.behind
    CLAIM_AT_MS.forEach(p.tick)
    expect(p.s.active).toBe(p.behind)
  })
})
