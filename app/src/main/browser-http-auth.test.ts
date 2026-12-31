import { EventEmitter } from 'events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** The wiring with a stand-in Electron: which callbacks get an answer, and what is kept when. */
const h = vi.hoisted(() => ({
  ipc: null as unknown as (e: unknown, raw: unknown) => void,
  sent: [] as { nonce: string }[],
  views: [] as { webContents: FakeContents }[]
}))
class FakeSession {
  cleared = 0
  webRequest = { onBeforeRequest: vi.fn(), onResponseStarted: vi.fn() }
  clearAuthCache = async (): Promise<void> => void this.cleared++
  clearData = vi.fn(async () => {})
}
let ids = 0
class FakeContents extends EventEmitter {
  id = ++ids
  mainFrame = { framesInSubtree: [] as { url: string }[] }
  gone = false
  url = ''
  constructor(public session = new FakeSession()) {
    super()
  }
  getURL = (): string => this.url
  isDestroyed = (): boolean => this.gone
  isDevToolsOpened = (): boolean => false
  isLoadingMainFrame = (): boolean => false
  /** What the tab remembers; `stuck`: an entry will not go. */
  past: string[] = []
  stuck = false
  navigationHistory = {
    getAllEntries: () => this.past.map((url) => ({ url, title: '' })),
    getActiveIndex: () => this.past.lastIndexOf(this.url),
    removeEntryAtIndex: (i: number) => !this.stuck && this.past.splice(i, 1).length === 1
  }
  reload = vi.fn()
  setWindowOpenHandler(): void {}
  send(_c: string, s: { nonce: string }): void {
    h.sent.push(s)
  }
  async loadURL(): Promise<void> {
    setTimeout(() => this.emit('did-finish-load'), 0)
  }
  close(): void {
    this.gone = true
    this.emit('destroyed')
  }
}
vi.mock('electron', () => ({
  ipcMain: { on: (_c: string, f: typeof h.ipc) => (h.ipc = f) },
  WebContentsView: class {
    webContents = new FakeContents()
    constructor() {
      h.views.push(this)
    }
    setBackgroundColor(): void {}
    setBounds(): void {}
  }
}))
vi.mock('./keyboard-owner', () => ({ watchPlace: () => {} }))
vi.mock('./automation', () => ({ dropRecordedSince: () => {} }))
vi.mock('./browser', () => ({
  paneForOffer: () => ({ visible: true, view: { getBounds: () => ({}) } })
}))
const { watchHttpAuth, leavingFor, pageClosedBy, personRetriesHttpAuth } = await import('./browser-http-auth')
const { authAsking, authHeld, heldPages, httpSecretCount } = await import('./http-auth-guard')
const { loadAddress } = await import('./typed-login')
const { PROMPT_LIMITS } = await import('../shared/http-auth')

const SITE = 'http://127.0.0.1:9'
const children: unknown[] = []
const window = {
  isDestroyed: () => false,
  getContentBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
  contentView: {
    children,
    addChildView: (v: unknown) => children.push(v),
    removeChildView: (v: unknown) => children.splice(children.indexOf(v) >>> 0, 1)
  }
} as unknown as Electron.BrowserWindow
let n = 0
let pane = ''
let wc: FakeContents
const as = (c: FakeContents): Electron.WebContents => c as unknown as Electron.WebContents
const start = (url: string, ours = false): void => {
  if (ours) leavingFor(as(wc), url)
  wc.emit('did-start-navigation', {}, url, false, true)
}
const arrive = (url: string): void => {
  wc.url = url
  if (wc.past.at(-1) !== url) wc.past.push(url)
  wc.emit('did-navigate', {}, url)
}
const login = (realm = 'r', site = SITE): ReturnType<typeof vi.fn> => {
  const cb = vi.fn()
  const auth = { isProxy: false, host: '127.0.0.1', port: 9, scheme: 'basic', realm }
  wc.emit('login', { preventDefault: () => {} }, { url: `${site}/x` }, auth, cb)
  return cb
}
const reply = async (raw: Record<string, unknown>): Promise<void> => {
  await vi.advanceTimersByTimeAsync(1)
  const page = h.views.at(-1)!.webContents
  const main = {}
  h.ipc(
    { senderFrame: main, sender: { id: page.id, mainFrame: main } },
    { nonce: h.sent.at(-1)!.nonce, ...raw }
  )
}
const signIn = (password = 'local-test-password'): Promise<void> =>
  reply({ username: 'local-user', password })

beforeEach(() => {
  vi.useFakeTimers()
  pane = `ws::chat-${++n}`
  wc = new FakeContents()
  watchHttpAuth(as(wc), pane, window)
  start(`${SITE}/x`)
})
afterEach(async () => {
  if (!wc.gone) wc.close()
  await vi.advanceTimersByTimeAsync(2000)
  expect(authHeld(pane)).toBe(false)
  expect(httpSecretCount()).toBe(0)
  vi.useRealTimers()
})

it('stays closed while the signed-in page is open, and forgets on leaving', async () => {
  const cb = login()
  expect(authAsking(pane)).toBe(true)
  await signIn()
  expect(cb).toHaveBeenCalledWith('local-user', 'local-test-password')
  arrive(`${SITE}/x`)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(authHeld(pane)).toBe(true)
  expect(httpSecretCount()).toBe(1)
  // Where the page itself goes is still closed; so is its own site from the address bar.
  start('http://else.test/?from-page')
  arrive('http://else.test/?from-page')
  expect(authHeld(pane)).toBe(true)
  start(`${SITE}/public`, true)
  arrive(`${SITE}/public`)
  expect(authHeld(pane)).toBe(true)
  start('http://else.test/', true)
  arrive('http://else.test/')
  // The same site as the address above, so it is loaded once more (S1).
  await vi.advanceTimersByTimeAsync(1)
  expect(wc.reload).toHaveBeenCalledTimes(1)
  start('http://else.test/')
  arrive('http://else.test/')
  expect(authHeld(pane)).toBe(false)
  expect(httpSecretCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(2000)
  expect(wc.session.cleared).toBe(2)
  expect(wc.session.webRequest.onBeforeRequest).toHaveBeenLastCalledWith(null)
  // Back to a page it reached from the closed one.
  start('http://else.test/?from-page')
  arrive('http://else.test/?from-page')
  expect(authHeld(pane)).toBe(true)
})
it('forgets a refused password at once', async () => {
  login()
  await signIn('local-wrong-password')
  expect(httpSecretCount()).toBe(1)
  login()
  expect(httpSecretCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(h.sent.at(-1)).toMatchObject({ retry: true })
})
it('answers every request it turns away, and every waiting one when the page goes', () => {
  const same = Array.from({ length: PROMPT_LIMITS.callbacks + 3 }, () => login())
  expect(same.filter((cb) => cb.mock.calls.length === 1)).toHaveLength(3)
  const others = Array.from({ length: PROMPT_LIMITS.waiting + 2 }, (_, i) => login(`r${i}`))
  expect(others.filter((cb) => cb.mock.calls.length === 1)).toHaveLength(3)
  wc.close()
  for (const cb of [...same, ...others]) expect(cb.mock.calls).toEqual([[]])
})
it('pauses a site after Cancel, also across its own reloads, until the person goes there', async () => {
  const first = login()
  const second = login('another realm')
  await reply({ cancel: true })
  expect(first.mock.calls).toEqual([[]])
  expect(second.mock.calls).toEqual([[]])
  start(`${SITE}/again`)
  expect(login('third').mock.calls).toEqual([[]])
  expect(authHeld(pane)).toBe(false)
  personRetriesHttpAuth(pane)
  expect(login('third')).not.toHaveBeenCalled()
  expect(authAsking(pane)).toBe(true)
})
it('a page that reloads itself runs out of questions', () => {
  const asked: boolean[] = []
  for (let i = 0; i < PROMPT_LIMITS.perSite + 3; i++) {
    start(`${SITE}/${i}`)
    login()
    asked.push(authAsking(pane))
  }
  expect(asked.filter(Boolean)).toHaveLength(PROMPT_LIMITS.perSite)
})
it('closes another chat whose page asks the signed-in site for something', async () => {
  const other = new FakeContents(wc.session)
  const away = new FakeContents(wc.session)
  watchHttpAuth(as(other), 'ws2::other', window)
  watchHttpAuth(as(away), 'ws2::away', window)
  login()
  await signIn()
  expect(authHeld('ws2::other')).toBe(false)
  const before = wc.session.webRequest.onBeforeRequest.mock.calls[0][0]
  const done = vi.fn()
  before({ url: `${SITE}/img`, webContentsId: other.id, resourceType: 'image' }, done)
  expect(done).toHaveBeenCalledWith({})
  expect(authHeld('ws2::other')).toBe(true)
  expect(authHeld('ws2::away')).toBe(false)
  // A worker's request: nobody can say whose page it is for.
  before({ url: `${SITE}/sw`, resourceType: 'xhr' }, done)
  expect(authHeld('ws2::away')).toBe(true)
  wc.close()
  await vi.advanceTimersByTimeAsync(2000)
  expect(authHeld('ws2::away')).toBe(false)
  expect(authHeld('ws2::other')).toBe(true)
  other.close()
  away.close()
  expect(authHeld('ws2::other')).toBe(false)
})
it('is closed as soon as it heads back to a closed address, before it arrives', async () => {
  login()
  await signIn()
  start('http://else.test/', true)
  arrive('http://else.test/')
  expect(authHeld(pane)).toBe(false)
  start(`${SITE}/landing?p=x`)
  expect(authHeld(pane)).toBe(true)
})
it('says why when leaving another page ended this sign-in', async () => {
  const other = new FakeContents(wc.session)
  watchHttpAuth(as(other), 'ws2::ended', window)
  login()
  await signIn()
  const cb = vi.fn()
  const ask = (): boolean =>
    other.emit('login', { preventDefault: () => {} }, { url: `${SITE}/x` }, { isProxy: true, host: 'p', port: 1, scheme: 'basic', realm: 'r' }, cb)
  other.url = `${SITE}/x`
  ask()
  await signIn()
  wc.close()
  ask()
  await vi.advanceTimersByTimeAsync(1)
  expect(h.sent.at(-1)).toMatchObject({ ended: true, retry: false })
  other.close()
})
it('a name and password typed in the address answer first, once; refused, the person is asked', async () => {
  const to = `http://local-user:local-typed@127.0.0.1:9/x`
  leavingFor(as(wc), to)
  void loadAddress(as(wc), to)
  start(`${SITE}/x`)
  const typed = login()
  expect(typed.mock.calls).toEqual([['local-user', 'local-typed']])
  expect(authAsking(pane)).toBe(false)
  expect(login()).not.toHaveBeenCalled()
  expect(authAsking(pane)).toBe(true)
})
it('S1: stays closed until the closed addresses are out of the tab, and the page is loaded again without them', async () => {
  login()
  await signIn()
  arrive(`${SITE}/x`)
  start('http://else.test/?p=local-test-password')
  arrive('http://else.test/?p=local-test-password')
  wc.stuck = true
  start('http://else.test/clean', true)
  arrive('http://else.test/clean')
  await vi.advanceTimersByTimeAsync(3000)
  expect(authHeld(pane)).toBe(true)
  expect(wc.reload).not.toHaveBeenCalled()
  wc.stuck = false
  await vi.advanceTimersByTimeAsync(400)
  expect(wc.past).toEqual(['http://else.test/clean'])
  expect(wc.reload).toHaveBeenCalledTimes(1)
  // Its first load still has them (navigation.activation).
  expect(authHeld(pane)).toBe(true)
  start('http://else.test/clean')
  arrive('http://else.test/clean')
  expect(authHeld(pane)).toBe(false)
  expect(wc.reload).toHaveBeenCalledTimes(1)
})
it('S3: a load that ends without a page leaves things as they were, unless the page used the sign-in itself', async () => {
  arrive(`${SITE}/x`)
  start('http://else.test/', true)
  arrive('http://else.test/')
  const file = async (): Promise<void> => {
    personRetriesHttpAuth(pane)
    start(`${SITE}/file`, true)
    login()
    await signIn()
    expect(authHeld(pane)).toBe(true)
  }
  await file()
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(400)
  expect(authHeld(pane)).toBe(false)
  expect(httpSecretCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(2000)
  await file()
  const before = wc.session.webRequest.onBeforeRequest.mock.calls.at(-1)![0]
  before({ url: `${SITE}/img`, webContentsId: wc.id, resourceType: 'image' }, vi.fn())
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(400)
  expect(authHeld(pane)).toBe(true)
  // An error page is a page.
  start('http://else.test/', true)
  arrive('http://else.test/')
  expect(authHeld(pane)).toBe(false)
  start(`${SITE}/file`, true)
  wc.emit('did-fail-load', {}, -102, '', '', true)
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(400)
  expect(authHeld(pane)).toBe(true)
})
it('S5: names the site signed in to, wherever its page went', async () => {
  login()
  await signIn()
  arrive(`${SITE}/x`)
  start('http://local-test-password.else.test/')
  arrive('http://local-test-password.else.test/')
  expect(heldPages().filter((p) => p.base === pane)).toEqual([{ base: pane, site: SITE }])
  expect(pageClosedBy(as(wc))).toBe(SITE)
})
it('S3: the end of the page before it does not end a load that has just begun', async () => {
  login()
  await signIn()
  arrive(`${SITE}/x`)
  start('http://else.test/', true)
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(100)
  arrive('http://else.test/')
  await vi.advanceTimersByTimeAsync(400)
  expect(authHeld(pane)).toBe(false)
})
