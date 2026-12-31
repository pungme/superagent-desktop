import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * What the person visited or kept (the history and bookmarks panel, the new tab's list, the address bar's
 * suggestions) is in none of an agent's pictures of the screen. The real functions on a made-up white screen,
 * one point to a pixel; the window says where its lists are.
 */
const W = 400
const H = 300
type Img = { px: Uint8Array; w: number; h: number }
const image = ({ px, w, h }: Img): unknown => ({
  isEmpty: () => false,
  getSize: () => ({ width: w, height: h }),
  toBitmap: () => new Uint8Array(px),
  resize: () => image({ px, w, h }),
  crop: (r: { x: number; y: number; width: number; height: number }) => {
    const out = new Uint8Array(r.width * r.height * 4)
    for (let y = 0; y < r.height; y++) out.set(px.subarray(((y + r.y) * w + r.x) * 4, ((y + r.y) * w + r.x + r.width) * 4), y * r.width * 4)
    return image({ px: out, w: r.width, h: r.height })
  },
  toJPEG: () => Buffer.from(px)
})
const white = (w: number, h: number): unknown => image({ px: new Uint8Array(w * h * 4).fill(255), w, h })

const OURS = { x: 100, y: 50, width: 200, height: 200 }
let onShot = (): void => {}
const display = { id: 1, bounds: { x: 0, y: 0, width: W, height: H }, scaleFactor: 1 }
vi.mock('electron', () => ({
  app: { isPackaged: false, on: vi.fn(), getVersion: () => '2.1.38-beta.1', getName: () => 'Superagent' },
  clipboard: {},
  desktopCapturer: {
    getSources: async ({ types }: { types: string[] }) => {
      const pic = types[0] === 'window' ? white(OURS.width, OURS.height) : white(W, H)
      onShot()
      return [{ id: 'window:7:0', display_id: '1', thumbnail: pic }]
    }
  },
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeImage: { createFromBitmap: (px: Uint8Array, s: { width: number; height: number }) => image({ px, w: s.width, h: s.height }) },
  powerMonitor: { on: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => display, getAllDisplays: () => [display] },
  shell: {},
  systemPreferences: { getMediaAccessStatus: () => 'granted' }
}))
type Win = { name: string; bundle: string; layer: number; x: number; y: number; w: number; h: number }
const ours: Win = { name: 'Superagent', bundle: 'dev.superagent.app', layer: 0, x: 100, y: 50, w: 200, h: 200 }
let windows: Win[] | null = [ours]
vi.mock('node:child_process', () => ({
  execFile: (_c: string, args: string[], _o: unknown, done: (e: Error | null, out: string) => void) =>
    done(
      null,
      args[0] === 'front'
        ? 'ASN:0x0-0x1001:'
        : args[0] === 'info'
          ? '"Notes" ASN:0x0-0x1001: \n    bundleID="com.apple.Notes"'
          : args[0] === 'layout'
            ? JSON.stringify(windows ? { windows } : {})
            : args[0] === 'winof'
              ? JSON.stringify({ windows: [{ id: 7, title: 'Superagent', onscreen: true, x: 100, y: 50, w: 200, h: 200 }] })
              : '{"ok":true}'
    )
}))
const kv = new Map([['computer.enabled', '1']])
vi.mock('./store', () => ({ getChat: () => undefined, kvGet: (k: string) => kv.get(k), kvSet: vi.fn() }))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))

const { glanceForDot, grantConsent, takeScreenshot, takeZoom, windowPicture } = await import('./computer-use')
const { setSelfWindow } = await import('./self-guard')

const calm = { regions: [], pending: false, focusIn: false, editable: false, composer: false, typedAt: 0, zoom: 1 }
// 20,30 in the window's page: 120,80 on the screen (and 3 points round it).
const LIST = [{ x: 20, y: 30, w: 60, h: 40 }]
let report: unknown
const setWindow = (showing = true): void =>
  setSelfWindow(
    () =>
      ({
        isDestroyed: () => false,
        isVisible: () => showing,
        isMinimized: () => false,
        getMediaSourceId: () => 'window:7:0',
        getContentBounds: () => OURS,
        getBounds: () => OURS,
        webContents: { getZoomFactor: () => 1, executeJavaScript: async () => report }
      }) as never
  )
const at = (px: Uint8Array, x: number, y: number, w = W): number => px[(y * w + x) * 4]
const GREY = 0x2b
const greys = (px: Uint8Array): number => px.filter((v, i) => i % 4 === 0 && v === GREY).length

beforeEach(() => {
  windows = [ours]
  onShot = () => {}
  report = { ...calm, unseen: LIST }
  setWindow()
  grantConsent('a')
})

describe('what the person visited is not in an agent’s picture', () => {
  it('the screen: the list is grey, the page beside it stays', async () => {
    const { jpeg } = await takeScreenshot('a')
    expect(at(jpeg, 150, 100)).toBe(GREY)
    expect(at(jpeg, 119, 79)).toBe(GREY)
    expect(at(jpeg, 210, 100)).toBe(255)
    expect(greys(jpeg)).toBe(66 * 46)
  })
  it('a closer look, the picture beside a question at the dot, and our window alone', async () => {
    await takeScreenshot('a')
    const z = await takeZoom('a', { x: 130, y: 90, width: 100, height: 60 })
    expect(at(z.jpeg, 10, 10, 100)).toBe(GREY)
    expect(at(z.jpeg, 80, 10, 100)).toBe(255)
    const dot = Buffer.from((await glanceForDot('a'))!.data, 'base64')
    expect(at(dot, 150, 100)).toBe(GREY)
    const w = await windowPicture('a', { pid: process.pid, app: { id: 'dev.superagent.app', name: 'Superagent' } } as never)
    expect(at(w.jpeg, 50, 50, 200)).toBe(GREY)
    expect(at(w.jpeg, 110, 50, 200)).toBe(255)
  })
  it('one closed or opened while the picture was taken is left out too', async () => {
    onShot = () => (report = calm)
    expect(at((await takeScreenshot('a')).jpeg, 150, 100)).toBe(GREY)
    report = calm
    onShot = () => (report = { ...calm, unseen: LIST })
    expect(at((await takeScreenshot('a')).jpeg, 150, 100)).toBe(GREY)
  })
  it('another app’s window over it is shown; ours not on the screen covers nothing', async () => {
    windows = [{ name: 'Notes', bundle: 'com.apple.Notes', layer: 0, x: 0, y: 0, w: 150, h: 300 }, ours]
    const { jpeg } = await takeScreenshot('a')
    expect(at(jpeg, 140, 100)).toBe(255)
    expect(at(jpeg, 160, 100)).toBe(GREY)
    windows = [windows[0]]
    expect(greys((await takeScreenshot('a')).jpeg)).toBe(0)
  })
  it('a window that cannot say is covered whole, one that is being moved as if nothing were in front', async () => {
    report = null
    expect(greys((await takeScreenshot('a')).jpeg)).toBe(200 * 200)
    report = { ...calm, unseen: LIST }
    windows = [{ name: 'Notes', bundle: 'com.apple.Notes', layer: 0, x: 0, y: 0, w: 400, h: 300 }, { ...ours, x: 140 }]
    expect(at((await takeScreenshot('a')).jpeg, 150, 100)).toBe(GREY)
  })
  it('nothing open, or our window hidden: the picture is as it was', async () => {
    report = calm
    expect(greys((await takeScreenshot('a')).jpeg)).toBe(0)
    report = null
    setWindow(false)
    expect(greys((await takeScreenshot('a')).jpeg)).toBe(0)
  })
})
