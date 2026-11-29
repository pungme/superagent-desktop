import { describe, expect, it } from 'vitest'
import {
  ALT_SIDEBAR_KEY,
  APP_SHORTCUTS,
  DEFAULT_SIDEBAR_KEY,
  acceleratorFromEvent,
  acceleratorLabel,
  cleanAccelerator,
  clashOf,
  comboOf,
  sidebarKeyFrom
} from './shortcuts'

type Mods = Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>>
const ev = (code: string, mods: Mods): Parameters<typeof acceleratorFromEvent>[0] => ({
  key: '',
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods
})

describe('the sidebar shortcut', () => {
  it('defaults to ⌃⌘S, the macOS sidebar chord, which no 1Password hotkey takes', () => {
    expect(DEFAULT_SIDEBAR_KEY).toBe('Control+Command+S')
    expect(sidebarKeyFrom(undefined)).toBe(DEFAULT_SIDEBAR_KEY)
    expect(sidebarKeyFrom('')).toBe(DEFAULT_SIDEBAR_KEY)
    expect(sidebarKeyFrom('S')).toBe(DEFAULT_SIDEBAR_KEY)
    expect(clashOf(DEFAULT_SIDEBAR_KEY)).toBeNull()
  })
  it('is not any other shortcut of the app, and ⌘\\ stays as the second key', () => {
    const own = APP_SHORTCUTS.filter((s) => s.id !== 'sidebar').map((s) => comboOf(s.accelerator))
    expect(own).not.toContain(comboOf(DEFAULT_SIDEBAR_KEY))
    expect(comboOf(ALT_SIDEBAR_KEY)).toBe('cmd+\\')
  })
  it('keeps a usable saved choice and rewrites it the way Electron spells it', () => {
    expect(sidebarKeyFrom('cmd+alt+b')).toBe('Command+Alt+B')
    expect(sidebarKeyFrom('CmdOrCtrl+Shift+L')).toBe('Command+Shift+L')
    expect(cleanAccelerator('Alt+S')).toBeNull() // needs ⌘ or ⌃
    expect(cleanAccelerator('Command+Shift')).toBeNull() // no key
    expect(cleanAccelerator('Command+A+B')).toBeNull() // two keys
  })
})

describe('recording a chord', () => {
  it('reads the physical key, so ⌥ does not turn S into ß', () => {
    expect(acceleratorFromEvent(ev('KeyS', { metaKey: true, altKey: true }))).toBe('Command+Alt+S')
    expect(acceleratorFromEvent(ev('Backslash', { metaKey: true }))).toBe('Command+\\')
    expect(acceleratorFromEvent(ev('Digit4', { metaKey: true, shiftKey: true }))).toBe(
      'Command+Shift+4'
    )
  })
  it('refuses a chord with no ⌘ or ⌃, and a lone modifier', () => {
    expect(acceleratorFromEvent(ev('KeyS', {}))).toBeNull()
    expect(acceleratorFromEvent(ev('KeyS', { altKey: true, shiftKey: true }))).toBeNull()
    expect(acceleratorFromEvent(ev('MetaLeft', { metaKey: true }))).toBeNull()
  })
})

describe('labels and conflicts', () => {
  it('writes chords in macOS order', () => {
    expect(acceleratorLabel('Control+Command+S')).toBe('⌃⌘S')
    expect(acceleratorLabel('Command+Alt+Shift+B')).toBe('⌥⇧⌘B')
    expect(acceleratorLabel('CmdOrCtrl+\\')).toBe('⌘\\')
    expect(acceleratorLabel('Command+Space')).toBe('⌘ Space')
    expect(acceleratorLabel('CmdOrCtrl+Plus')).toBe('⌘+')
  })
  it("warns when another of the app's shortcuts has it", () => {
    expect(clashOf('Command+B')).toEqual({ kind: 'app', who: 'Toggle preview' })
    expect(clashOf('CmdOrCtrl+Shift+S')?.kind).toBe('app')
    expect(clashOf('Command+K')?.who).toBe('Command palette')
  })
  it('refuses what macOS owns and flags the 1Password and launcher hotkeys it cannot see', () => {
    expect(clashOf('Command+Space')?.kind).toBe('system')
    expect(clashOf('Command+Shift+4')?.kind).toBe('system')
    expect(clashOf('Command+\\')).toEqual({ kind: 'global', who: '1Password (autofill)' })
    expect(clashOf('Command+Shift+\\')?.kind).toBe('global')
    expect(clashOf('Command+Alt+\\')?.kind).toBe('global')
  })
})
