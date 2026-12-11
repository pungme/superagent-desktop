import { describe, expect, it } from 'vitest'
import { keyLabel, modDown } from './platform'

describe('keyLabel', () => {
  it('leaves a Mac label alone', () => {
    expect(keyLabel('⌘⇧B', true)).toBe('⌘⇧B')
  })
  it('spells chords out on Windows', () => {
    expect(keyLabel('⌘⇧B', false)).toBe('Ctrl+Shift+B')
    expect(keyLabel('⌘.|Esc', false)).toBe('Ctrl+.|Esc')
    expect(keyLabel('⌥Space', false)).toBe('Alt+Space')
    expect(keyLabel('Open (⌘K)', false)).toBe('Open (Ctrl+K)')
    expect(keyLabel('⌃⌘S', false)).toBe('Ctrl+S')
    expect(keyLabel('Send ↩', false)).toBe('Send ↩')
  })
})

describe('modDown', () => {
  it('is ⌘ on a Mac and Ctrl elsewhere', () => {
    expect(modDown({ metaKey: true, ctrlKey: false }, true)).toBe(true)
    expect(modDown({ metaKey: true, ctrlKey: false }, false)).toBe(false)
    expect(modDown({ metaKey: false, ctrlKey: true }, false)).toBe(true)
  })
})
