import { describe, expect, it } from 'vitest'
import {
  HOLD_MS,
  barState,
  floatWanted,
  migrateDotSettings,
  panelBounds,
  pressKind
} from './dot-bar'

const none = { needsYou: false, listening: false, working: false, usingMac: false }

describe('barState', () => {
  it('has the four states, needs-you first', () => {
    expect(barState(none)).toBe('idle')
    expect(barState({ ...none, working: true })).toBe('working')
    expect(barState({ ...none, usingMac: true })).toBe('working')
    expect(barState({ ...none, working: true, listening: true })).toBe('listening')
    expect(barState({ needsYou: true, listening: true, working: true, usingMac: true })).toBe(
      'needs-you'
    )
  })
})

describe('pressKind', () => {
  it('is a click under the hold time and a hold from it', () => {
    expect(pressKind(HOLD_MS - 1)).toBe('click')
    expect(pressKind(HOLD_MS)).toBe('hold')
  })
})

describe('panelBounds', () => {
  const area = { x: 0, y: 25, width: 1440, height: 875 }
  it('sits under the icon, centred', () => {
    const b = panelBounds({ x: 900, y: 0, width: 24, height: 24 }, { width: 380, height: 560 }, area)
    expect(b).toEqual({ x: 722, y: 25, width: 380, height: 560 })
  })
  it('stays on screen at the right edge', () => {
    const b = panelBounds({ x: 1430, y: 0, width: 24, height: 24 }, { width: 380, height: 560 }, area)
    expect(b.x + b.width).toBeLessThanOrEqual(1440 - 8)
  })
})

describe('migrateDotSettings', () => {
  const store = (o: Record<string, string>) => (k: string) => o[k] ?? null
  it('keeps a floating Dot floating', () => {
    expect(migrateDotSettings(store({ 'dot.enabled': '1' }), false)).toEqual({
      'dot.menubarMigrated': '1',
      'dot.float': '1'
    })
  })
  it('gives Computer use only the Dot in the menu bar, not the corner', () => {
    expect(migrateDotSettings(store({}), true)).toEqual({
      'dot.menubarMigrated': '1',
      'dot.enabled': '1'
    })
  })
  it('changes nothing for someone with both off, and runs once', () => {
    expect(migrateDotSettings(store({}), false)).toEqual({ 'dot.menubarMigrated': '1' })
    expect(migrateDotSettings(store({ 'dot.menubarMigrated': '1', 'dot.enabled': '1' }), true)).toEqual({})
  })
  it('never turns the corner on for someone who chose otherwise', () => {
    expect(migrateDotSettings(store({ 'dot.enabled': '1', 'dot.float': '0' }), false)).not.toHaveProperty('dot.float')
  })
})

describe('floatWanted', () => {
  it('needs the Dot and the setting', () => {
    expect(floatWanted(true, '1')).toBe(true)
    expect(floatWanted(true, null)).toBe(false)
    expect(floatWanted(false, '1')).toBe(false)
  })
})
