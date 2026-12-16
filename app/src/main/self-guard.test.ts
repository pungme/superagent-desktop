import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

import { axSelfArgs, frameRefusal, pointRefusal, readScene, setSelfWindow, windowIdOf } from './self-guard'

function fakeWindow(report: unknown, opts: { zoom?: number; hang?: boolean } = {}) {
  return {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getMediaSourceId: () => 'window:4242:0',
    getContentBounds: () => ({ x: 100, y: 50, width: 1000, height: 700 }),
    getBounds: () => ({ x: 100, y: 22, width: 1000, height: 728 }),
    isFocused: () => true,
    webContents: {
      isFocused: () => true,
      getZoomFactor: () => opts.zoom ?? 1,
      executeJavaScript: () => (opts.hang ? new Promise(() => undefined) : Promise.resolve(report))
    }
  } as never
}
const good = {
  regions: [{ x: 10, y: 20, w: 100, h: 30 }],
  pending: false,
  focusIn: false,
  editable: false,
  composer: false,
  typedAt: 0,
  zoom: 1
}

describe('the window is asked, and a bad answer is a refusal', () => {
  it('reads the regions into screen points', async () => {
    setSelfWindow(() => fakeWindow(good))
    const s = await readScene()
    expect(s.windowId).toBe(4242)
    // The page's one region, and the traffic lights (the window's buttons are not the page).
    expect(s.regions).toHaveLength(2)
    // x 100 (content) + 10 css px, padded by 3.
    expect(s.regions[0]).toMatchObject({ x: 107, y: 67 })
    expect(s.regions[1]).toMatchObject({ x: 100, y: 50, w: 100, h: 44 })
  })
  it('fails closed on no window, no answer, a slow one or a malformed one', async () => {
    setSelfWindow(() => null)
    await expect(readScene()).rejects.toThrow(/not showing/)
    setSelfWindow(() => fakeWindow(null))
    await expect(readScene()).rejects.toThrow(/could not say/)
    setSelfWindow(() => fakeWindow({ nonsense: true }))
    await expect(readScene()).rejects.toThrow(/could not say/)
    vi.useFakeTimers()
    setSelfWindow(() => fakeWindow(good, { hang: true }))
    const p = readScene()
    const seen = expect(p).rejects.toThrow(/did not say/)
    await vi.advanceTimersByTimeAsync(2000)
    await seen
    vi.useRealTimers()
  })
  it('turns a bad media id into no window id (nothing then matches)', () => {
    expect(windowIdOf({ getMediaSourceId: () => 'screen:1:0' } as never)).toBeNull()
  })
})

describe('what a click may land on', () => {
  it('refuses a dialog, another window, a panel, the title bar and a refused region; allows the page', async () => {
    setSelfWindow(() => fakeWindow(good))
    const s = await readScene()
    const page = { win: 4242, layer: 0 }
    expect(pointRefusal(s, page, 600, 400)).toBeNull()
    expect(pointRefusal(s, { win: 4242, layer: 8 }, 600, 400)).toMatch(/dialog/)
    expect(pointRefusal(s, { win: 99, layer: 0 }, 600, 400)).toMatch(/dialog/)
    expect(pointRefusal(s, { win: null, layer: 0 }, 600, 400)).toMatch(/dialog/)
    expect(pointRefusal(s, page, 600, 30)).toMatch(/frame/)
    expect(pointRefusal(s, page, 150, 75)).toMatch(/never clicks/)
    expect(frameRefusal(s, { x: 140, y: 60, w: 10, h: 10 })).toMatch(/never clicks/)
    expect(frameRefusal(s, { x: 600, y: 400, w: 10, h: 10 })).toBeNull()
  })
})

describe('the helper is aimed at the one window', () => {
  it('carries its pid, frame and every refused region (one box round them when there are too many)', async () => {
    setSelfWindow(() => fakeWindow(good))
    const s = await readScene()
    const a = axSelfArgs(s)
    expect(a[5].split(';')).toHaveLength(2)
    expect(a.slice(0, 4)).toEqual(['--pid', String(process.pid), '--self', '100,22,1000,728'])
    expect(a[4]).toBe('--deny')
    const many = { ...s, regions: Array.from({ length: 70 }, (_, i) => ({ x: i, y: i, w: 5, h: 5 })) }
    const b = axSelfArgs(many)
    expect(b[5].split(';')).toHaveLength(1)
    expect(b[5]).toBe('0,0,74,74')
  })
})
