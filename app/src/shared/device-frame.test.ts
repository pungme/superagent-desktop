import { describe, expect, it } from 'vitest'
import {
  cornersCss,
  deviceShape,
  hasTop,
  modelWords,
  outerSize,
  screenCut,
  screenRect,
  type DeviceShape
} from './device-frame'

const T = 'com.apple.CoreSimulator.SimDeviceType.'
const kind = (m: string, w = 0, h = 0): string => deviceShape(m, w, h).kind

describe('which device gets which frame', () => {
  it.each([
    ['iPhone-17', 'island', 62],
    ['iPhone-18-Pro-Max', 'island', 62],
    ['iPhone-Air', 'island', 62],
    ['iPhone-14-Pro', 'island', 55],
    ['iPhone-16', 'island', 55],
    ['iPhone-16e', 'notch', 47],
    ['iPhone-14-Plus', 'notch', 53],
    ['iPhone-12-mini', 'notch', 44],
    ['iPhone-11', 'notch', 41.5],
    ['iPhone-XR', 'notch', 41.5],
    ['iPhone-XS-Max', 'notch', 39],
    ['iPhone-SE-3rd-generation', 'home', 0],
    ['iPhone-SE', 'home', 0],
    ['iPhone-8-Plus', 'home', 0],
    ['iPod-touch--7th-generation-', 'home', 0],
    ['iPad-Pro-11-inch-M5-12GB', 'pad', 30],
    ['iPad-Pro-13-inch-M4-16GB', 'pad', 30],
    ['iPad-Pro--12-9-inch---6th-generation--16GB', 'pad', 18],
    ['iPad-mini-A20-Pro', 'pad', 47],
    ['iPad-A16', 'pad', 25],
    ['iPad-Air-11-inch-M4', 'pad', 18],
    ['iPad-9th-generation', 'home', 0],
    ['iPad-Pro--12-9-inch---2nd-generation-', 'home', 0],
    ['iPad-Air--3rd-generation-', 'home', 0]
  ])('%s: %s', (id, k, radius) => {
    const s = deviceShape(T + id, 0, 0)
    expect(s.kind).toBe(k)
    expect(s.corners[1]).toBe(radius)
  })

  it('goes by the name when that is all there is', () => {
    expect(kind('iPhone 17 Pro')).toBe('island')
    expect(kind('iPhone Xʀ')).toBe('notch')
    expect(kind('iPad Pro (11-inch) (4th generation) (16GB)')).toBe('pad')
    expect(modelWords('iPad Pro (12.9-inch)')).toBe('ipad pro 12 9 inch')
  })

  it('never dresses an unknown device as another', () => {
    for (const m of [
      'My test phone',
      'Apple-Watch-Ultra-4-49mm',
      'Apple-TV-4K-1080p',
      'iPhone 23',
      'iPad Next',
      ''
    ])
      expect(deviceShape(m, 1000, 2100)).toMatchObject({ kind: 'plain' })
    expect(deviceShape('Apple TV', 1920, 1080).corners).toEqual([0, 0, 0, 0])
    expect(deviceShape('iPhone 23', 1206, 2622).cut).toBeUndefined()
  })

  it('tells the folded iPhone Duo from the open one, at full size and as a thumbnail, both ways up', () => {
    const duo = T + 'iPhone-Duo'
    for (const [w, h] of [
      [1398, 2034],
      [466, 678],
      [200, 291],
      [200, 290],
      [200, 137],
      [200, 138]
    ])
      expect(kind(duo, w, h), `${w}x${h}`).toBe('duo-folded')
    for (const [w, h] of [
      [2007, 2853],
      [669, 951],
      [200, 284],
      [200, 285],
      [200, 140],
      [200, 141]
    ])
      expect(kind(duo, w, h), `${w}x${h}`).toBe('duo-open')
  })
})

describe('the frame hugs the screen', () => {
  const cases: [string, number, number][] = [
    ['iPhone 17', 1206, 2622],
    ['iPhone SE (3rd generation)', 750, 1334],
    ['iPad Pro 11-inch (M5)', 1668, 2420],
    ['iPhone Duo', 1398, 2034],
    ['iPhone Duo', 2007, 2853],
    ['who knows', 1000, 1700]
  ]
  it.each(cases)(
    '%s %s×%s: the opening has the picture’s own shape, whichever way it is held',
    (m, w, h) => {
      const up = deviceShape(m, w, h)
      const side = deviceShape(m, h, w)
      expect(screenRect(up, 'portrait').w / screenRect(up, 'portrait').h).toBeCloseTo(w / h, 6)
      for (const turn of ['left', 'right'] as const)
        expect(screenRect(side, turn).w / screenRect(side, turn).h).toBeCloseTo(h / w, 6)
      for (const turn of ['portrait', 'left', 'right'] as const) {
        const o = outerSize(up, turn)
        const r = screenRect(up, turn)
        expect(r.x).toBeGreaterThan(0)
        expect(r.y).toBeGreaterThan(0)
        expect(r.x + r.w).toBeLessThan(o.w)
        expect(r.y + r.h).toBeLessThan(o.h)
      }
    }
  )

  /** Where a point of the upright device goes when it is turned. */
  const turnPoint = (
    s: DeviceShape,
    t: 'left' | 'right',
    x: number,
    y: number
  ): [number, number] => {
    const up = outerSize(s, 'portrait')
    return t === 'left' ? [up.h - y, x] : [y, up.w - x]
  }
  it('turns the opening with the body, on a device with a different body on each side', () => {
    const s = deviceShape('iPhone Duo', 1398, 2034)
    const r = screenRect(s, 'portrait')
    for (const t of ['left', 'right'] as const) {
      const a = turnPoint(s, t, r.x, r.y)
      const b = turnPoint(s, t, r.x + r.w, r.y + r.h)
      const got = screenRect(s, t)
      expect([got.x, got.y]).toEqual([Math.min(a[0], b[0]), Math.min(a[1], b[1])])
      expect([got.w, got.h]).toEqual([Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])])
    }
  })

  it('keeps the folded Duo’s square side on the hinge as it turns', () => {
    const s = deviceShape('iPhone Duo', 1398, 2034)
    const rounded = (t: 'portrait' | 'left' | 'right'): boolean[] =>
      cornersCss(s, t)
        .split(' / ')[0]
        .split(' ')
        .map((p) => parseFloat(p) > 3)
    expect(rounded('portrait')).toEqual([false, true, true, false])
    // Clockwise, the hinge (left) goes to the top; anticlockwise, to the bottom.
    expect(rounded('left')).toEqual([false, false, true, true])
    expect(rounded('right')).toEqual([true, true, false, false])
  })

  it('the live screen is cut to the same shape', () => {
    const s = deviceShape('iPhone 17', 402, 874)
    expect(screenCut(s)).toEqual([62 / 402, 0, 138.5 / 402, 14 / 402, 125 / 402, 37 / 402])
    expect(screenCut(deviceShape('iPhone Duo', 466, 678)).slice(1)).toEqual([1, 0, 0, 0, 0])
    expect(screenCut(deviceShape('iPad Pro 11-inch (M5)', 834, 1210))[4]).toBe(0)
  })
  it('a TV is wide without being turned', () => {
    const s = deviceShape('Apple TV', 1920, 1080, true)
    expect(outerSize(s, 'portrait').w).toBeGreaterThan(outerSize(s, 'portrait').h)
    expect(s.w / s.h).toBeCloseTo(16 / 9, 6)
  })
  it('asks which way up only where it shows', () => {
    expect(hasTop(deviceShape('iPhone 17', 0, 0))).toBe(true)
    expect(hasTop(deviceShape('iPad Pro 11-inch (M5)', 0, 0))).toBe(false)
    expect(hasTop(deviceShape('iPhone Duo', 2853, 2007))).toBe(false)
  })
})
