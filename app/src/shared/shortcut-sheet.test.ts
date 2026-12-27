import { describe, expect, it } from 'vitest'
import { digitOf, SHORTCUT_SHEET, stepClamped, stepIn } from './shortcut-sheet'
import { APP_SHORTCUTS, acceleratorOf, clashOf, comboOf } from './shortcuts'

describe('the shortcut set', () => {
  it('gives every app shortcut its own chord', () => {
    const combos = APP_SHORTCUTS.map((s) => comboOf(s.accelerator))
    const dupes = combos.filter((c, i) => combos.indexOf(c) !== i)
    expect(dupes).toEqual([])
  })
  it('takes nothing macOS owns', () => {
    for (const s of APP_SHORTCUTS) {
      const c = clashOf(s.accelerator, s.id)
      expect(c?.kind === 'system' ? `${s.id}: ${c.who}` : null).toBeNull()
    }
  })
  it('keeps the new keys off the ones people already had', () => {
    const of = (id: string): string | null =>
      comboOf(APP_SHORTCUTS.find((s) => s.id === id)!.accelerator)
    expect(of('new-project')).toBe('cmd+n') // unchanged
    expect(of('new-chat-here')).toBe('cmd+t')
    expect(of('conductor')).toBe('cmd+shift+c')
    expect(of('agents-column')).toBe('cmd+ctrl+a')
    expect(of('shortcuts')).toBe('cmd+/')
    // ⌘? is macOS's Help search: the sheet is on ⌘/, not ⌘⇧/.
    expect(APP_SHORTCUTS.some((s) => comboOf(s.accelerator) === 'cmd+shift+/')).toBe(false)
  })
  it('has the prompt library on Ctrl+Shift+P where Ctrl+P is "earlier message"', () => {
    expect(comboOf(acceleratorOf('prompts', true))).toBe('cmd+p')
    expect(comboOf(acceleratorOf('prompts', false))).toBe('ctrl+shift+p')
    // Choosing another key says so, on each system for its own chord.
    expect(clashOf('Command+P')?.who).toBe('Prompt library')
    expect(clashOf('Control+Shift+P', 'sidebar', false)?.who).toBe('Prompt library')
    expect(clashOf('Control+P', 'sidebar', false)).toBeNull()
    expect(clashOf('Control+K', 'sidebar', false)?.who).toBe('Command palette')
    const row = SHORTCUT_SHEET.flatMap((s) => s.items).find((i) => /^Prompt library/.test(i.label))
    expect(row?.other).toEqual([['Ctrl', 'Shift', 'P']])
  })
  it('lists every section with keys and words', () => {
    expect(SHORTCUT_SHEET.map((s) => s.title)).toContain('Conductor')
    for (const sec of SHORTCUT_SHEET)
      for (const it of sec.items) {
        expect(it.label.length).toBeGreaterThan(3)
        expect(it.keys.length).toBeGreaterThan(0)
        for (const k of it.keys) expect(k.length).toBeGreaterThan(0)
      }
  })
})

describe('stepping', () => {
  it('wraps round for the projects', () => {
    expect(stepIn(['a', 'b', 'c'], 'c', 1)).toBe('a')
    expect(stepIn(['a', 'b', 'c'], 'a', -1)).toBe('c')
    expect(stepIn(['a', 'b'], 'x', 1)).toBe('a')
    expect(stepIn(['a', 'b'], null, -1)).toBe('b')
    expect(stepIn([], 'a', 1)).toBeNull()
  })
  it('stops at the ends of the agents list', () => {
    expect(stepClamped(['a', 'b', 'c'], 'c', 1)).toBe('c')
    expect(stepClamped(['a', 'b', 'c'], 'a', -1)).toBe('a')
    expect(stepClamped(['a', 'b', 'c'], null, 1)).toBe('a')
    expect(stepClamped(['a', 'b', 'c'], null, -1)).toBe('c')
    expect(stepClamped(['a', 'b', 'c'], 'gone', 1)).toBe('a')
  })
  it('reads the number keys by their place, so ⇧ or a layout does not change them', () => {
    expect(digitOf('Digit1')).toBe(1)
    expect(digitOf('Numpad9')).toBe(9)
    expect(digitOf('Digit0')).toBe(0)
    expect(digitOf('KeyA')).toBe(0)
  })
})
