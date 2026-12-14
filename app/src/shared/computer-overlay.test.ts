import { describe, expect, it } from 'vitest'
import {
  OVERLAY_MAX_MS,
  OVERLAY_MIN_MS,
  SPEED_FACTOR,
  cleanOverlayText,
  clampMs,
  overlayArgs,
  parseColor,
  parseSpeed,
  type OverlaySpec
} from './computer-overlay'

const spec = (o: Partial<OverlaySpec>): OverlaySpec => ({
  kind: 'circle',
  x: 10,
  y: 20,
  text: '',
  ms: 4000,
  color: 'blue',
  ...o
})

describe('computer overlay', () => {
  it('builds the helper arguments for each shape', () => {
    expect(overlayArgs(spec({ text: 'Click Save', w: 46 }))).toEqual([
      '--shape',
      'circle',
      '4000',
      '4f8cff',
      'Click Save',
      '10',
      '20',
      '46'
    ])
    expect(overlayArgs(spec({ kind: 'box', w: 100, h: 30, color: 'orange' }))).toEqual([
      '--shape',
      'box',
      '4000',
      'ff8a3d',
      '',
      '10',
      '20',
      '100',
      '30'
    ])
    expect(overlayArgs(spec({ kind: 'arrow', x2: 50, y2: 60 }))).toEqual([
      '--shape',
      'arrow',
      '4000',
      '4f8cff',
      '',
      '10',
      '20',
      '50',
      '60'
    ])
    expect(overlayArgs(spec({ kind: 'text', text: 'Saved' }))).toEqual([
      '--shape',
      'text',
      '4000',
      '4f8cff',
      'Saved',
      '10',
      '20'
    ])
  })
  it('says what is missing instead of drawing nothing', () => {
    expect(typeof overlayArgs(spec({ kind: 'box' }))).toBe('string')
    expect(typeof overlayArgs(spec({ kind: 'arrow' }))).toBe('string')
    expect(typeof overlayArgs(spec({ kind: 'text', text: '  ' }))).toBe('string')
  })
  it('keeps time, size and text in bounds', () => {
    expect(clampMs(1)).toBe(OVERLAY_MIN_MS)
    expect(clampMs(10 ** 9)).toBe(OVERLAY_MAX_MS)
    expect(clampMs(undefined)).toBe(4000)
    expect(overlayArgs(spec({ w: 99999 }))).toContain('400')
    expect(cleanOverlayText('a\nb‮c\u0000')).toBe('a b c')
    expect(cleanOverlayText('x'.repeat(500)).length).toBe(160)
  })
  it('reads the settings, and falls back to normal and blue', () => {
    expect(parseSpeed('slow')).toBe('slow')
    expect(parseSpeed('warp')).toBe('normal')
    expect(parseSpeed(null)).toBe('normal')
    expect(parseColor('pink')).toBe('pink')
    expect(parseColor('#fff')).toBe('blue')
    expect(SPEED_FACTOR.slow).toBeGreaterThan(SPEED_FACTOR.normal)
    expect(SPEED_FACTOR.fast).toBeLessThan(SPEED_FACTOR.normal)
  })
})
