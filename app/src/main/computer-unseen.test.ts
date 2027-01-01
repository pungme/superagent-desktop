import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

type Handler = (e: unknown, ...a: unknown[]) => unknown
const handlers = vi.hoisted(() => new Map<string, Handler>())
vi.mock('./pane-caller', async (real) => ({ ...(await real<object>()), speaksFor: () => true }))
const OURS = { x: 100, y: 50, width: 200, height: 200 }
let onShot = (): void => {}
const display = { id: 1, bounds: { x: 0, y: 0, width: W, height: H }, scaleFactor: 1 }
// The helper it calls is built, not in git: a fresh copy has none.
vi.mock('fs', async (real) => ({ ...(await real<typeof import('fs')>()), existsSync: () => true }))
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
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (name: string, fn: Handler) => void handlers.set(name, fn), on: vi.fn() },
  nativeImage: { createFromBitmap: (px: Uint8Array, s: { width: number; height: number }) => image({ px, w: s.width, h: s.height }) },
  powerMonitor: { on: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => display, getAllDisplays: () => [display] },
  shell: {},
  systemPreferences: { getMediaAccessStatus: () => 'granted' }
}))
type Win = { name: string; bundle: string; layer: number; x: number; y: number; w: number; h: number }
const ours: Win = { name: 'Superagent', bundle: 'dev.superagent.app', layer: 0, x: 100, y: 50, w: 200, h: 200 }
let windows: Win[] | null = [ours]
let onHelper = (_args: string[]): void => {}
let front = 'com.apple.Notes'
vi.mock('node:child_process', () => ({
  execFile: (_c: string, args: string[], _o: unknown, done: (e: Error | null, out: string) => void) => {
    onHelper(args)
    done(
      null,
      args[0] === 'front'
        ? 'ASN:0x0-0x1001:'
        : args[0] === 'info'
          ? `"Front" ASN:0x0-0x1001: \n    bundleID="${front}"`
          : args[0] === 'layout'
            ? JSON.stringify(windows ? { windows } : {})
            : args[0] === 'winof'
              ? JSON.stringify({ windows: [{ id: 7, title: 'Superagent', onscreen: true, x: 100, y: 50, w: 200, h: 200 }] })
              : args[0] === '--pid'
                ? JSON.stringify({ ok: true, app: 'Superagent', elements: [], texts: [args[args.indexOf('--deny') + 1]] })
                : '{"ok":true}'
    )
  }
}))
const kv = new Map([['computer.enabled', '1']])
vi.mock('./store', () => ({ getChat: () => undefined, kvGet: (k: string) => kv.get(k), kvSet: vi.fn() }))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))

const { act, approveApp, glanceForDot, grantConsent, readUi, sawFront, takeScreenshot, takeZoom, windowPicture } = await import('./computer-use')
const { noteLists, setSelfWindow } = await import('./self-guard')
const { registerBrowserLibraryIpc } = await import('./browser-library')

const calm = { regions: [], pending: false, focusIn: false, editable: true, composer: false, typedAt: 0, zoom: 1 }
type R = { x: number; y: number; w: number; h: number }
// 20,30 in the window's page: 120,80 on the screen (and 3 points round it).
const LIST: R[] = [{ x: 20, y: 30, w: 60, h: 40 }]
/** The window's own side (renderer/lib/agent-guard.ts), on made-up lists. */
let lists: R[] = []
let regions: R[] = []
let answers = true
let watched: R[] | null = null
let place = OURS
const on = new Map<string, Set<() => void>>()
const wc = {
  on: vi.fn(),
  isDestroyed: () => false,
  isFocused: () => true,
  getZoomFactor: () => 1,
  executeJavaScript: (js: string) => {
    if (!answers) return new Promise(() => {})
    if (js.includes('start(')) watched = [...lists]
    else if (js.includes('stop(')) return Promise.resolve(watched)
    else return Promise.resolve({ ...calm, regions })
    return Promise.resolve(true)
  }
}
function show(next: R[]): void {
  const was = lists.length > 0
  lists = next
  watched?.push(...next)
  if (was !== next.length > 0) noteLists(wc as never, next.length > 0)
}
function move(x: number): void {
  place = { ...OURS, x }
  windows = windows!.map((w) => (w.name === 'Superagent' ? { ...w, x } : w))
  for (const f of on.get('move') ?? []) f()
}
const setWindow = (showing = true): void => {
  const win = {
    webContents: wc,
    isDestroyed: () => false,
    isVisible: () => showing,
    isMinimized: () => false,
    isFocused: () => true,
    getMediaSourceId: () => 'window:7:0',
    getContentBounds: () => place,
    getBounds: () => place,
    on: (n: string, f: () => void) => void on.set(n, (on.get(n) ?? new Set()).add(f)),
    removeListener: (n: string, f: () => void) => void on.get(n)?.delete(f)
  }
  setSelfWindow(() => win as never)
}
const at = (px: Uint8Array, x: number, y: number, w = W): number => px[(y * w + x) * 4]
const GREY = 0x2b
const greys = (px: Uint8Array): number => px.filter((v, i) => i % 4 === 0 && v === GREY).length
const picture = async (): Promise<Uint8Array> => (await takeScreenshot('a')).jpeg
const self = { pid: process.pid, app: { id: 'dev.superagent.app', name: 'Superagent' } } as never

beforeEach(async () => {
  windows = [ours]
  place = OURS
  onShot = () => {}
  onHelper = () => {}
  answers = true
  watched = null
  regions = []
  front = 'com.apple.Notes'
  setWindow()
  lists = []
  noteLists(wc as never, false)
  // One gone a moment ago counts as still on the screen.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5000 })
  grantConsent('a')
})
afterEach(() => vi.useRealTimers())

describe('what the person visited is not in an agent’s picture', () => {
  beforeEach(() => show(LIST))
  it('the screen: the list is grey, the page beside it stays', async () => {
    const px = await picture()
    expect(at(px, 150, 100)).toBe(GREY)
    expect(at(px, 119, 79)).toBe(GREY)
    expect(at(px, 210, 100)).toBe(255)
    expect(greys(px)).toBe(66 * 46)
  })
  it('a closer look, the picture beside a question at the dot, and our window alone', async () => {
    await picture()
    const z = await takeZoom('a', { x: 130, y: 90, width: 100, height: 60 })
    expect(at(z.jpeg, 10, 10, 100)).toBe(GREY)
    expect(at(z.jpeg, 80, 10, 100)).toBe(255)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      const dot = Buffer.from((await glanceForDot('a'))!.data, 'base64')
      expect(at(dot, 150, 100)).toBe(GREY)
    } finally { Object.defineProperty(process, 'platform', platform) }
    const w = await windowPicture('a', self)
    expect(at(w.jpeg, 50, 50, 200)).toBe(GREY)
    expect(at(w.jpeg, 110, 50, 200)).toBe(255)
  })
  it('another app’s window over it is shown, unless it came or went meanwhile; ours not on the screen covers nothing', async () => {
    const notes: Win = { name: 'Notes', bundle: 'com.apple.Notes', layer: 0, x: 0, y: 0, w: 150, h: 300 }
    windows = [notes, ours]
    const px = await picture()
    expect(at(px, 140, 100)).toBe(255)
    expect(at(px, 160, 100)).toBe(GREY)
    windows = [ours]
    onShot = () => (windows = [notes, ours])
    expect(at(await picture(), 140, 100)).toBe(GREY)
    onShot = () => {}
    windows = [notes]
    expect(greys(await picture())).toBe(0)
  })
  it('our window hidden: the picture is as it was', async () => {
    setWindow(false)
    expect(greys(await picture())).toBe(0)
  })
})

describe('beside the list', () => {
  beforeEach(() => show(LIST))
  it('its menu or tooltip, a small window of its own, is covered with it', async () => {
    windows = [{ ...ours, layer: 101, x: 200, y: 150, w: 90, h: 40 }, ours]
    expect(at(await picture(), 250, 170)).toBe(GREY)
    show([])
    vi.setSystemTime(Date.now() + 5000)
    expect(greys(await picture())).toBe(0)
  })
  it('the agent is told what the grey is', async () => {
    expect((await takeScreenshot('a')).covered).toContain('history or bookmarks')
    answers = false
    expect((await takeScreenshot('a')).covered).toContain('too busy')
    show([])
    vi.setSystemTime(Date.now() + 5000)
    expect((await takeScreenshot('a')).covered).toBe('')
  })
})

describe('what changes while the picture is taken', () => {
  it('a list closed meanwhile, one opened, and one that did both', async () => {
    show(LIST)
    onShot = () => show([])
    expect(at(await picture(), 150, 100)).toBe(GREY)
    vi.setSystemTime(Date.now() + 5000)
    onShot = () => show(LIST)
    expect(at(await picture(), 150, 100)).toBe(GREY)
    show([])
    vi.setSystemTime(Date.now() + 5000)
    onShot = () => {
      show(LIST)
      show([])
    }
    expect(at(await picture(), 150, 100)).toBe(GREY)
    onShot = () => {}
    vi.setSystemTime(Date.now() + 5000)
    expect(greys(await picture())).toBe(0)
  })
  it('our window moving: the list is covered all the way, whatever is in front', async () => {
    show(LIST)
    windows = [{ name: 'Notes', bundle: 'com.apple.Notes', layer: 0, x: 0, y: 0, w: 400, h: 300 }, ours]
    onShot = () => {
      move(160)
      move(130)
    }
    const px = await picture()
    for (let x = 120; x < 240; x++) expect(at(px, x, 100), String(x)).toBe(GREY)
    expect(at(px, 250, 100)).toBe(255)
  })
  it('our window by itself, dragged after it was listed: the list is where it is in the window', async () => {
    show(LIST)
    place = { ...OURS, x: 160 }
    const px = (await windowPicture('a', self)).jpeg
    for (let x = 20; x < 80; x++) expect(at(px, x, 50, 200), String(x)).toBe(GREY)
    expect(at(px, 110, 50, 200)).toBe(255)
  })
})

describe('a list that moves all the time', () => {
  const moving = async (n: number): Promise<number> => {
    show(LIST)
    onShot = () => {
      for (let i = 0; i < n; i++) show([{ ...LIST[0], x: LIST[0].x + (i % 7) / 10 }])
    }
    return greys(await picture())
  }
  it('to more places than are taken: the whole window is covered, never only the first ones', async () => {
    expect(await moving(300)).toBeLessThan(200 * 200)
    expect(await moving(500)).toBe(200 * 200)
  })
})

describe('a window that does not answer', () => {
  it('had no list open: nothing is covered, and it costs a moment', async () => {
    answers = false
    const t = performance.now()
    expect(greys(await picture())).toBe(0)
    expect(performance.now() - t).toBeLessThan(500)
  })
  it('has one open, opened one last thing, or is not known: covered whole, within half a second', async () => {
    answers = false
    show(LIST)
    const t = performance.now()
    expect(greys(await picture())).toBe(200 * 200)
    expect(performance.now() - t).toBeLessThan(800)
    show([])
    vi.setSystemTime(Date.now() + 5000)
    onShot = () => noteLists(wc as never, true)
    expect(greys(await picture())).toBe(200 * 200)
    noteLists(wc as never, false)
    onShot = () => {}
    vi.setSystemTime(Date.now() + 5000)
    expect(greys(await picture())).toBe(0)
    // Reloading.
    const [, navigates] = wc.on.mock.calls.find(([n]) => n === 'did-start-navigation')!
    navigates({ isMainFrame: true, isSameDocument: false })
    expect(greys(await picture())).toBe(200 * 200)
  })
})

describe('our window read by name', () => {
  it('is read again when a list came up where nothing was refused yet', async () => {
    front = 'dev.superagent.app'
    let reads = 0
    onHelper = (args) => {
      if (!args.includes('ax') || reads++) return
      show(LIST)
      regions = LIST
    }
    const ui = await readUi('a')
    expect(reads).toBe(2)
    expect(ui.texts.join()).toContain('117,77,66,46')
  })
})

describe('the address bar', () => {
  it('offers nothing from history or bookmarks to what an agent types; the person gets theirs as before', async () => {
    const asked: string[] = []
    const db = { prepare: (sql: string) => ({ all: () => (asked.push(sql), [{ url: 'https://clinic.test/', title: 'Results' }]) }) }
    registerBrowserLibraryIpc(() => db as never)
    const search = (q: string): unknown[] => [
      ...(handlers.get('history:search')!({}, q) as unknown[]),
      ...(handlers.get('browser-library:search-bookmarks')!({}, q) as unknown[])
    ]
    expect(search('cl')).toHaveLength(2)
    front = 'dev.superagent.app'
    approveApp('a', front)
    sawFront('a', front)
    const got: unknown[] = []
    onHelper = (args) => {
      if (args[0] === 'type') got.push(...search('cl'), 'asked')
    }
    await act('a', { type: 'type', text: 'cl' })
    expect(got).toEqual(['asked'])
    // The window hears the keys a moment later.
    expect(search('cl')).toEqual([])
    vi.setSystemTime(Date.now() + 2000)
    expect(search('cl')).toHaveLength(2)
    expect(asked).toHaveLength(4)
  })
})
