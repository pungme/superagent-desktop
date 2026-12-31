import { afterEach, describe, expect, it, vi } from 'vitest'
import { approvalKeyAction, fieldSaysStop, hintOf, tipOf } from './approval-keys'

type Mods = Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>>
const k = (
  key: string,
  mods: Mods = {}
): Record<string, unknown> & {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
} => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods
})
const idle = { typing: false, onStrip: false, several: false }

describe('approval strip keys', () => {
  afterEach(() => void vi.unstubAllGlobals())
  it('⌘↩ approves, ⌘⌫ denies, ⌘I inspects', () => {
    expect(approvalKeyAction(k('Enter', { metaKey: true }), idle)).toBe('approve')
    expect(approvalKeyAction(k('Backspace', { metaKey: true }), idle)).toBe('deny')
    expect(approvalKeyAction(k('i', { metaKey: true }), idle)).toBe('inspect')
    expect(approvalKeyAction(k('I', { metaKey: true }), idle)).toBe('inspect')
  })

  it('⌘↩ approves even with text typed (2026-12-15: it sent the text instead)', () => {
    const typing = { ...idle, typing: true }
    expect(approvalKeyAction(k('Enter', { metaKey: true }), typing)).toBe('approve')
    // A plain Enter or ⇧Enter in the box is still the box's own.
    expect(approvalKeyAction(k('Enter'), typing)).toBeNull()
    expect(approvalKeyAction(k('Enter', { shiftKey: true }), typing)).toBeNull()
    expect(approvalKeyAction(k('Enter', { metaKey: true, shiftKey: true }), typing)).toBeNull()
  })

  it('⌘↩ over a field that only says stop allows nothing, whatever card is open', () => {
    class Area { constructor(readonly value: string) {} }
    vi.stubGlobal('HTMLTextAreaElement', Area)
    vi.stubGlobal('HTMLInputElement', class {})
    const field = (value: string): Element => new Area(value) as unknown as Element
    for (const text of ['stop', 'STOP!!', 'i sad stop', 'หยุด', ' stop \n']) {
      expect(fieldSaysStop(field(text))).toBe(true)
      for (const several of [false, true]) for (const onStrip of [false, true])
        expect(approvalKeyAction(k('Enter', { metaKey: true }), { typing: true, onStrip, several, saysStop: true })).toBeNull()
    }
    // Every other text: as before.
    for (const text of ['', 'yes', 'stop #720', "don't stop", 'stop the deploy', 'looks good']) expect(fieldSaysStop(field(text))).toBe(false)
    expect(fieldSaysStop(null)).toBe(false)
    expect(approvalKeyAction(k('Enter', { metaKey: true }), { ...idle, typing: true, saysStop: false })).toBe('approve')
  })
  it('a field that says stop makes no other key do more', () => {
    for (const key of ['Enter', 'Backspace', 'i', 'Escape', 'ArrowUp', 'ArrowDown'])
      for (const mods of [{}, { metaKey: true }, { metaKey: true, shiftKey: true }, { shiftKey: true }, { altKey: true, metaKey: true }]) {
        const o = { typing: true, onStrip: false, several: true }
        const was = approvalKeyAction(k(key, mods), o)
        const is = approvalKeyAction(k(key, mods), { ...o, saysStop: true })
        expect(is === was || is === null).toBe(true)
      }
  })

  it('a field with text keeps its other keys: ⌘⌫ deletes, ⌘I is the field\'s', () => {
    const typing = { ...idle, typing: true }
    expect(approvalKeyAction(k('Backspace', { metaKey: true }), typing)).toBeNull()
    expect(approvalKeyAction(k('i', { metaKey: true }), typing)).toBeNull()
  })

  it('never a bare key; Esc only on the strip', () => {
    expect(approvalKeyAction(k('Enter'), idle)).toBeNull()
    expect(approvalKeyAction(k('Backspace'), idle)).toBeNull()
    expect(approvalKeyAction(k('Escape'), idle)).toBeNull()
    expect(approvalKeyAction(k('Escape'), { ...idle, onStrip: true })).toBe('deny')
    expect(
      approvalKeyAction(k('Escape', { shiftKey: true }), { ...idle, onStrip: true })
    ).toBeNull()
  })

  it('does not take chords #216 uses', () => {
    // ⌥↑/↓ move through the agents, ⌥⌘↑/↓ switch projects, ⌘⇧I goes to the newest question.
    const several = { ...idle, several: true }
    expect(approvalKeyAction(k('ArrowUp', { altKey: true }), several)).toBeNull()
    expect(approvalKeyAction(k('ArrowDown', { altKey: true, metaKey: true }), several)).toBeNull()
    expect(approvalKeyAction(k('I', { metaKey: true, shiftKey: true }), several)).toBeNull()
    expect(approvalKeyAction(k('Enter', { metaKey: true, shiftKey: true }), several)).toBeNull()
  })

  it('⌘⇧↑/↓ page only when several wait', () => {
    expect(approvalKeyAction(k('ArrowDown', { metaKey: true, shiftKey: true }), idle)).toBeNull()
    const several = { ...idle, several: true }
    expect(approvalKeyAction(k('ArrowDown', { metaKey: true, shiftKey: true }), several)).toBe(
      'next'
    )
    expect(approvalKeyAction(k('ArrowUp', { metaKey: true, shiftKey: true }), several)).toBe('prev')
  })

  it('hints and tooltips name the keys', () => {
    expect(hintOf('approve')).toBe('⌘↩')
    expect(hintOf('deny')).toBe('⌘⌫')
    expect(hintOf('inspect')).toBe('⌘I')
    expect(tipOf('Deny', 'deny')).toContain('Esc')
  })
})
