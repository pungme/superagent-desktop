import { describe, expect, it } from 'vitest'
import {
  busyWords,
  clampPlace,
  coversComposer,
  DEFAULT_PLACE,
  defaultPanel,
  miniBox,
  PANEL_MIN_H,
  panelBox,
  readPanel,
  readPlace
} from './sim-float'

const WIN = { w: 1440, h: 900 }
const PHONE = { w: 402, h: 874 }
const IPAD = { w: 1032, h: 1376 }

describe('floating simulator geometry', () => {
  it('shapes the preview like the device, small', () => {
    const p = miniBox(PHONE)
    const i = miniBox(IPAD)
    expect(p.h).toBeGreaterThan(p.w)
    expect(p.h).toBeLessThan(330)
    expect(i.w).toBeGreaterThan(p.w)
  })
  it('opens the panel bigger than the preview, inside the window, and leaves most of it free', () => {
    const d = defaultPanel(WIN)
    const m = panelBox(PHONE, d.h, WIN)
    expect(m.h).toBeLessThanOrEqual(WIN.h)
    expect(m.h).toBeGreaterThan(miniBox(PHONE).h * 2)
    // A floating panel, not a page: the chat and the agents list keep most of the window.
    expect(m.w).toBeLessThan(WIN.w * 0.3)
    const small = panelBox(PHONE, d.h, { w: 800, h: 500 })
    expect(small.h).toBeLessThanOrEqual(500)
  })
  it('resizes by height, keeps the device shape, never below its minimum or past the window', () => {
    const a = panelBox(PHONE, 800, WIN)
    const b = panelBox(PHONE, 880, WIN)
    expect(b.h - a.h).toBe(80)
    expect(b.w).toBeGreaterThan(a.w)
    // Same screen proportions at both sizes (within a pixel of rounding).
    const ratio = (x: { w: number; h: number }): number => (x.w - 20) / (x.h - 28 - 34 - 40)
    expect(Math.abs(ratio(a) - ratio(b))).toBeLessThan(0.01)
    expect(panelBox(PHONE, 10, WIN).h).toBe(PANEL_MIN_H)
    expect(panelBox(PHONE, 5000, WIN).h).toBe(WIN.h - 8)
    // An iPad wider than a narrow window: the width decides.
    const wide = panelBox({ w: 1376, h: 1032 }, 880, { w: 700, h: 900 })
    expect(wide.w).toBeLessThanOrEqual(692)
    expect(wide.h).toBeLessThan(880)
  })
  it('reads a saved panel, or the default', () => {
    const saved = { right: 40, top: 90, h: 600 }
    expect(readPanel(JSON.stringify(saved), WIN)).toEqual(saved)
    expect(readPanel('{"right":1}', WIN)).toEqual(defaultPanel(WIN))
    expect(readPanel(null, WIN)).toEqual(defaultPanel(WIN))
  })
  it('does not cover the composer by default, and clamps a saved place after a resize', () => {
    expect(coversComposer(DEFAULT_PLACE, miniBox(PHONE), WIN)).toBe(false)
    const p = clampPlace({ right: 1400, top: 880 }, miniBox(PHONE), { w: 900, h: 600 })
    expect(p.right).toBeLessThan(900)
    expect(p.top + miniBox(PHONE).h).toBeLessThanOrEqual(600)
  })
  it('reads a saved place, or the default', () => {
    expect(readPlace(JSON.stringify({ right: 30, top: 70 }))).toEqual({ right: 30, top: 70 })
    expect(readPlace('nope')).toEqual(DEFAULT_PLACE)
    expect(readPlace(null)).toEqual(DEFAULT_PLACE)
  })
  it('says who holds the device and what it does', () => {
    const w = busyWords({ device: 'iPad Pro', holder: '#201 Wrapped build', kind: 'testing' })
    expect(w.title).toBe('iPad Pro is busy')
    expect(w.detail).toContain('#201 Wrapped build')
    expect(w.detail).toContain('running a test')
  })
})
