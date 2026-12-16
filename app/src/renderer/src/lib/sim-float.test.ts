import { describe, expect, it } from 'vitest'
import { busyWords, clampPlace, coversComposer, DEFAULT_PLACE, miniBox, modalBox, readPlace } from './sim-float'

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
  it('fits the modal inside the window, bigger than the preview', () => {
    const m = modalBox(PHONE, WIN)
    expect(m.h).toBeLessThanOrEqual(WIN.h)
    expect(m.w).toBeLessThanOrEqual(WIN.w)
    expect(m.h).toBeGreaterThan(miniBox(PHONE).h * 2)
    const small = modalBox(PHONE, { w: 800, h: 500 })
    expect(small.h).toBeLessThanOrEqual(500)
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
