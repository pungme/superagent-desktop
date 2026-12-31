import { EventEmitter } from 'events'
import { mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** The channels and the download path themselves (main/page-downloads.ts, site-permissions.ts, pane-caller.ts). */
const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  errors: [] as string[],
  markFails: false,
  opened: [] as string[],
  data: ''
}))
vi.mock('electron', () => ({
  app: { getPath: () => h.data },
  dialog: { showErrorBox: (t: string, m: string) => void h.errors.push(`${t}: ${m}`) },
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => void h.handlers.set(ch, fn) },
  shell: { openPath: async (p: string) => (h.opened.push(p), ''), showItemInFolder: () => {} }
}))
vi.mock('child_process', async (real) => ({
  ...(await real<typeof import('child_process')>()),
  execFile: (_c: string, _a: string[], done: (e: Error | null) => void) =>
    setImmediate(() => done(h.markFails ? new Error('no') : null))
}))
vi.mock('./computer-settings', () => ({ settingGet: () => null, settingSet: () => {} }))

import * as downloads from './page-downloads'
import { registerPageDownloadsIpc, saveTo, wireDownloads } from './page-downloads'
import { guardSession, registerSitePermissionsIpc } from './site-permissions'
import { isFindText, isId, pointOf, speaksFor } from './pane-caller'

const dir = mkdtempSync(join(tmpdir(), 'cove-guards-'))
h.data = join(dir, 'data')
process.env.COVE_USER_DATA = h.data
const realPlatform = process.platform
Object.defineProperty(process, 'platform', { value: 'darwin' })
afterAll(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  rmSync(dir, { recursive: true, force: true })
})

let frame = 1
class Wc extends EventEmitter {
  mainFrame = { frameTreeNodeId: frame++ }
  sent: [string, unknown][] = []
  asked: string[] = []
  constructor(public session: Ses, public url = 'https://shop.example/') {
    super()
  }
  isDestroyed = (): boolean => false
  getURL = (): string => this.url
  send = (ch: string, v: unknown): void => void this.sent.push([ch, v])
  downloadURL = (u: string): void => void this.asked.push(u)
}
class Ses extends EventEmitter {
  request: (...a: unknown[]) => void = () => {}
  setDevicePermissionHandler = (): void => {}
  setPermissionCheckHandler = (): void => {}
  setPermissionRequestHandler = (fn: (...a: unknown[]) => void): void => void (this.request = fn)
}
class Item extends EventEmitter {
  path = ''
  state = 'progressing'
  paused = false
  prevented = false
  constructor(public chain: string[], public name: string) {
    super()
  }
  getURLChain = (): string[] => this.chain
  getURL = (): string => this.chain[this.chain.length - 1]
  getFilename = (): string => this.name
  getSavePath = (): string => this.path
  setSavePath = (p: string): void => {
    this.path = p
    writeFileSync(p, 'bytes of ' + this.name)
  }
  getTotalBytes = (): number => 9
  getReceivedBytes = (): number => 9
  getState = (): string => this.state
  isPaused = (): boolean => this.paused
  pause = (): void => void (this.paused = true)
  resume = (): void => void (this.paused = false)
  cancel = (): void => this.end('cancelled')
  end = (state = 'completed'): void => {
    this.state = state
    this.emit('done', {}, state)
  }
}

const appWindow = (): { id: number; webContents: Wc; isDestroyed: () => boolean } => {
  const webContents = new Wc(new Ses(), 'file:///app')
  return { id: frame, webContents, isDestroyed: () => false }
}
type Win = ReturnType<typeof appWindow>
const from = (w: Win, over: object = {}): never =>
  ({ sender: w.webContents, senderFrame: w.webContents.mainFrame, ...over }) as never
const call = (ch: string, ...a: unknown[]): unknown => h.handlers.get(ch)!(...a)

/** Pages of other projects, made by a test. */
const more = new Map<Wc, { id: string; window: Win; visible: boolean }>()
let n = 0
let gesture: string | null
/** The tabs that are open. */
let tabs: string[] = []
let win: Win
let other: Win
let ses: Ses
let page: Wc
let paneId: string
registerPageDownloadsIpc(() => tabs)
registerSitePermissionsIpc()
beforeEach(() => {
  h.markFails = false
  h.errors = []
  h.opened = []
  rmSync(join(h.data, 'Downloads'), { recursive: true, force: true })
  win = appWindow()
  other = appWindow()
  ses = new Ses()
  page = new Wc(ses)
  paneId = `ws${++n}::chat`
  gesture = `g${n}`
  const pane = { id: paneId, window: win, visible: true } as never
  wireDownloads(ses as never, {
    paneOf: (w) => ((w as never) === page ? pane : (more.get(w as never) ?? null)) as never,
    gestureOf: () => gesture
  })
  guardSession(ses as never, (w) => ((w as never) === page ? pane : null))
})
const load = (url: string, name = url.split('/').pop()!, wc = page): Item => {
  const item = new Item([url], name)
  wc.session.emit('will-download', { preventDefault: () => (item.prevented = true) }, item, wc)
  return item
}
type Row = { id: string; name: string; state: string; why?: string; where?: string; unmarked?: boolean }
const rows = (w = win): Row[] => call('browser:downloads-now', from(w), paneId) as Row[]
const saved = (): string[] => (existsSync(join(h.data, 'Downloads')) ? readdirSync(join(h.data, 'Downloads')) : [])
const soon = (): Promise<void> => new Promise((r) => setTimeout(r, 20))
const clear = (): void => rows().forEach((r) => call('browser:download-act', from(win), r.id, 'hide'))

describe('who may speak for a page (R1)', () => {
  it('only the main frame of the window the page is in', () => {
    expect(speaksFor(from(win), win as never)).toBe(true)
    expect(speaksFor(from(other), win as never)).toBe(false)
    expect(speaksFor(from(win, { senderFrame: { frameTreeNodeId: 9999 } }), win as never)).toBe(false)
    expect(speaksFor(from(win, { senderFrame: null }), win as never)).toBe(false)
    expect(speaksFor(from(win), undefined)).toBe(false)
    expect(speaksFor(from(win), { ...win, isDestroyed: () => true } as never)).toBe(false)
  })

  it('downloads: reads and acts are refused to another window, a frame, and nonsense', async () => {
    gesture = null
    load('https://shop.example/a.pdf')
    const [row] = rows()
    expect(row.state).toBe('ask')
    expect(rows(other)).toEqual([])
    const inFrame = from(win, { senderFrame: { frameTreeNodeId: 9999 } })
    expect(call('browser:downloads-now', inFrame, paneId)).toEqual([])
    for (const bad of [undefined, 7, {}, '', 'x'.repeat(400)]) expect(call('browser:downloads-now', from(win), bad)).toEqual([])
    expect(await call('browser:download-act', from(other), row.id, 'keep')).toBe(false)
    expect(await call('browser:download-act', inFrame, row.id, 'keep')).toBe(false)
    for (const bad of ['KEEP', 'toString', '', null, ['keep'], {}])
      expect(await call('browser:download-act', from(win), row.id, bad)).toBe(false)
    expect(rows()[0].state).toBe('ask')
    expect(await call('browser:download-act', from(win), row.id, 'keep')).toBe(true)
    clear()
  })

  it('permission questions: the same', async () => {
    let said: boolean | undefined
    ses.request(page, 'geolocation', (yes: boolean) => (said = yes), { requestingUrl: page.url })
    // Asking for it from elsewhere shows nothing, and does not start the half second.
    expect(call('browser:permission-now', from(other), paneId)).toBeNull()
    expect(call('browser:permission-now', from(win, { senderFrame: null }), paneId)).toBeNull()
    for (const bad of [undefined, 1, {}]) expect(call('browser:permission-now', from(win), bad)).toBeNull()
    const card = call('browser:permission-now', from(win), paneId) as { id: string }
    await new Promise((r) => setTimeout(r, 550))
    expect(call('browser:permission-answer', from(other), card.id, 'allow')).toBe(false)
    expect(call('browser:permission-answer', from(win), card.id, 'yes')).toBe(false)
    expect(call('browser:permission-answer', from(win), { id: card.id }, 'once')).toBe(false)
    expect(said).toBeUndefined()
    expect(call('browser:permission-answer', from(win), card.id, 'once')).toBe(true)
    expect(said).toBe(true)
  })

  it('looks at what it is given', () => {
    expect(isId('ws::chat::t1-ab')).toBe(true)
    expect([isId(null), isId(''), isId('a'.repeat(301))]).toEqual([false, false, false])
    expect([isFindText('x'), isFindText(''), isFindText('x'.repeat(1001)), isFindText({})]).toEqual([true, true, false, false])
    expect(pointOf({ x: 3.6, y: 0 })).toEqual({ x: 4, y: 0 })
    for (const bad of [null, 'x', {}, { x: 1 }, { x: '1', y: 1 }, { x: NaN, y: 1 }, { x: -1, y: 1 }, { x: 1e9, y: 1 }]) expect(pointOf(bad)).toBeNull()
  })
})

describe('a place the person picked (R2)', () => {
  const url = 'https://shop.example/pic.png'
  it('is for that page and one download', async () => {
    const to = join(dir, 'mine.png')
    writeFileSync(to, 'old')
    saveTo(page as never, url, to)
    expect(page.asked).toEqual([url])
    // The same address from another page of the same browser: an ordinary download, and the pick stays.
    const elsewhere = load(url, 'pic.png', new Wc(ses))
    expect(elsewhere.prevented).toBe(true)
    const item = load(url)
    // Nothing is replaced before it is whole.
    expect(readFileSync(to, 'utf8')).toBe('old')
    item.end()
    await vi.waitFor(() => expect(rows()[0]).toMatchObject({ state: 'done', name: 'mine.png' }))
    expect(readFileSync(to, 'utf8')).toBe('bytes of pic.png')
    // Again, from the page itself: it asks, and goes nowhere near the picked place.
    gesture = null
    load(url).end()
    expect(rows().map((r) => r.state)).toEqual(['done', 'ask'])
    clear()
  })
  it('ends when the page goes elsewhere, and after a minute', () => {
    gesture = null
    saveTo(page as never, url, join(dir, 'gone.png'))
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    load(url)
    expect(rows()[0]).toMatchObject({ state: 'ask', name: 'pic.png' })
    clear()
    vi.useFakeTimers()
    saveTo(page as never, url, join(dir, 'late.png'))
    vi.setSystemTime(Date.now() + 61_000)
    load(url)
    vi.useRealTimers()
    expect(rows()[0]).toMatchObject({ state: 'ask', name: 'pic.png' })
    clear()
  })
  it('without the mark nothing is kept, and it says so', async () => {
    h.markFails = true
    const to = join(dir, 'unmarked.png')
    writeFileSync(to, 'old')
    saveTo(page as never, url, to)
    load(url).end()
    await vi.waitFor(() => expect(rows()[0].state).toBe('failed'))
    expect(rows()[0].why).toContain('could not be marked')
    expect(readFileSync(to, 'utf8')).toBe('old')
    clear()
    load('https://shop.example/a.pdf').end()
    await vi.waitFor(() => expect(rows()[0].state).toBe('failed'))
    expect(saved()).toEqual([])
    clear()
  })
  it("works from the app's own window, which has no list: a failure is a message", async () => {
    const own = win.webContents
    const to = join(dir, 'from-app.png')
    saveTo(own as never, url, to)
    load(url, 'pic.png', own).end()
    await vi.waitFor(() => expect(existsSync(to)).toBe(true))
    expect(h.errors).toEqual([])
    h.markFails = true
    saveTo(own as never, url, join(dir, 'from-app-2.png'))
    load(url, 'pic.png', own).end()
    await vi.waitFor(() => expect(h.errors[0]).toContain('was not saved'))
    expect(existsSync(join(dir, 'from-app-2.png'))).toBe(false)
    // A download there that nobody picked a place for is left to Electron, as before.
    expect(load(url, 'pic.png', own).path).toBe('')
  })
})

describe('one click, one download (R3)', () => {
  it('the first is saved, the rest of the same click ask, and there is an end to it', async () => {
    const items = Array.from({ length: 12 }, (_, i) => load(`https://shop.example/${i}.pdf`))
    expect(rows().map((r) => r.state)).toEqual(['failed', 'going', ...Array(7).fill('ask')])
    expect(rows()[0]).toMatchObject({ name: '4 downloads', why: expect.stringMatching(/^Not started: this page/) })
    expect(items.map((i) => i.prevented)).toEqual([...Array(8).fill(false), ...Array(4).fill(true)])
    items[0].end()
    await soon()
    expect(saved()).toEqual(['0.pdf'])
    // A new click is one more, for as long as there is room.
    gesture = 'next'
    load('https://shop.example/more.pdf')
    expect(rows().find((r) => r.name === 'more.pdf')?.state).toBe('going')
    gesture = 'after'
    expect(load('https://shop.example/full.pdf').prevented).toBe(true)
    clear()
  })
})

describe('waiting downloads of other pages (N1)', () => {
  const close = (id: string): void => (downloads as unknown as { closePaneDownloads?: (id: string) => void }).closePaneDownloads?.(id)
  const held = (): number => {
    const d = join(h.data, 'browser-downloads')
    return existsSync(d) ? readdirSync(d).length : 0
  }
  /** Pages in other projects, each with as many waiting files as one page may have. */
  const crowd = (pages: number): string[] => {
    gesture = null
    return Array.from({ length: pages }, (_, p) => {
      const wc = new Wc(ses, 'https://other.example/')
      const id = `crowd${++n}::chat`
      more.set(wc, { id, window: win, visible: false })
      for (let i = 0; i < 8; i++) load(`https://other.example/${p}-${i}.zip`, undefined, wc)
      return id
    })
  }
  const answer = (id: string): void =>
    (call('browser:downloads-now', from(win), id) as Row[]).forEach((r) => call('browser:download-act', from(win), r.id, 'cancel'))

  it('do not stop what the person clicks in another project', async () => {
    const ids = crowd(3)
    gesture = 'click-a'
    const mine = load('https://shop.example/report.pdf')
    expect(mine.prevented).toBe(false)
    expect(rows()).toMatchObject([{ name: 'report.pdf', state: 'going' }])
    mine.end()
    await vi.waitFor(() => expect(saved()).toEqual(['report.pdf']))
    // Their click on a program still asks, and is not refused either.
    gesture = 'click-b'
    expect(load('https://shop.example/tool.dmg').prevented).toBe(false)
    expect(rows().at(-1)).toMatchObject({ name: 'tool.dmg', state: 'ask' })
    ids.forEach(answer)
    clear()
  })

  it('go with their page when it closes, and stop counting', () => {
    const before = held()
    const ids = crowd(3)
    expect(held()).toBe(before + 24)
    ids.forEach(close)
    expect(held()).toBe(before)
    gesture = null
    // Nobody clicked: this one is under the limit for all, and there is room again.
    expect(load('https://shop.example/a.pdf').prevented).toBe(false)
    ids.forEach(answer)
    clear()
  })

  it('a refusal is one line that says so, and goes away', async () => {
    const ids = crowd(3)
    for (let i = 0; i < 3; i++) expect(load(`https://shop.example/r${i}.pdf`).prevented).toBe(true)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ state: 'failed', name: '3 downloads' })
    expect(rows()[0].why).toMatch(/^Not started/)
    expect(win.webContents.sent.at(-1)).toEqual([`browser:downloads:${paneId}`, rows()])
    expect(rows(other)).toEqual([])
    expect(await call('browser:download-act', from(other), rows()[0]?.id, 'hide')).toBe(false)
    expect(await call('browser:download-act', from(win), rows()[0]?.id, 'hide')).toBe(true)
    expect(rows()).toEqual([])
    ids.forEach(answer)
  })

  it('a download the person started goes on when its tab closes, seen and stopped from the tabs beside it', async () => {
    const beside = `${paneId}::t1-ab`
    const list = (id: string, w = win): Row[] => call('browser:downloads-now', from(w), id) as Row[]
    tabs = [beside, `${paneId}x::t1`, 'dtab-1-a']
    gesture = 'c1'
    const going = load('https://shop.example/big.zip')
    gesture = 'c2'
    const paused = load('https://shop.example/later.zip')
    gesture = 'c3'
    const unwanted = load('https://shop.example/unwanted.zip')
    await call('browser:download-act', from(win), rows()[1].id, 'pause')
    close(paneId)
    expect(paused.state).toBe('cancelled')
    expect(list(beside)).toMatchObject([
      { name: 'big.zip', state: 'going' },
      { name: 'unwanted.zip', state: 'going' }
    ])
    expect(win.webContents.sent.at(-1)).toEqual([`browser:downloads:${beside}`, list(beside)])
    // Not in another chat, the desktop's browser or another window.
    expect([list(tabs[1]), list(tabs[2]), list(beside, other)]).toEqual([[], [], []])
    const id = list(beside)[1].id
    expect(await call('browser:download-act', from(other), id, 'cancel')).toBe(false)
    expect(await call('browser:download-act', from(win), id, 'cancel')).toBe(true)
    expect(unwanted.state).toBe('cancelled')
    // That tab closed too: still there for whichever is left.
    close(beside)
    going.end()
    await vi.waitFor(() => expect(saved()).toEqual(['big.zip']))
    await vi.waitFor(() => expect(list(beside)).toMatchObject([{ name: 'big.zip', state: 'done' }]))
    expect(h.errors).toEqual([])
    await call('browser:download-act', from(win), list(beside)[0].id, 'hide')
    expect(list(beside)).toEqual([])
  })

  it('finished downloads of closed tabs count in the twenty rows a tab shows', async () => {
    const beside = `${paneId}::t1-ab`
    tabs = [beside]
    const tab = new Wc(ses)
    more.set(tab, { id: beside, window: win, visible: true })
    const list = (): Row[] => call('browser:downloads-now', from(win), beside) as Row[]
    const going = Array.from({ length: 5 }, (_, i) => ((gesture = `e${n}-${i}`), load(`https://shop.example/left${i}.zip`)))
    close(paneId)
    going.forEach((g) => g.end())
    await vi.waitFor(() => expect(list().filter((r) => r.state === 'done')).toHaveLength(5))
    for (let i = 0; i < 20; i++) {
      gesture = `f${n}-${i}`
      load(`https://shop.example/own${i}.zip`, undefined, tab).end()
      await vi.waitFor(() => expect(list().at(-1)).toMatchObject({ name: `own${i}.zip`, state: 'done' }))
    }
    gesture = `f${n}-last`
    load('https://shop.example/last.zip', undefined, tab)
    expect(list().filter((r) => r.state === 'done')).toHaveLength(20)
    expect(list()[0].name).toBe('own0.zip')
    list().forEach((r) => call('browser:download-act', from(win), r.id, 'cancel'))
  })

  it('a deleted chat keeps no list: what runs finishes, the rest is forgotten', async () => {
    tabs = [`${paneId}::t1`]
    gesture = 'd1'
    const going = load('https://shop.example/last.zip')
    close(paneId)
    downloads.closeBrowserDownloads?.(paneId)
    expect(rows()).toEqual([])
    going.end()
    await vi.waitFor(() => expect(saved()).toEqual(['last.zip']))
    expect(h.errors).toEqual([])
  })
})
