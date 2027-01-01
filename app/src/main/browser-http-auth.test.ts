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
vi.mock('./keyboard-owner', () => ({ watchPlace: () => {}, giveKeyboard: () => {}, passKeyboard: () => {}, restoreKeyboard: () => {}, keyboardKept: () => false, leftByShortcut: () => false, questionAnswered: () => {} }))
vi.mock('./automation', () => ({ dropRecordedSince: () => {} }))
vi.mock('./browser', () => ({
  paneForOffer: () => ({ visible: true, view: { getBounds: () => ({}) } })
}))
const { askedBy, dropPage, leavesClosedPage, watchHttpAuth, pageClosedBy, signInsForgotten, personRetriesHttpAuth } = await import('./browser-http-auth')
const { authAsking, authHeld, closeAddress, heldPages, httpSecretCount, isClosedAddress } = await import('./http-auth-guard')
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
/** `ours`: asked of Superagent itself, which takes a new page where browser.ts does (pageFor). */
const start = (url: string, ours = false): void => {
  if (ours && leavesClosedPage(as(wc), url)) {
    const old = wc
    wc = new FakeContents(old.session)
    dropPage(as(old))
    watchHttpAuth(as(wc), pane, window)
    old.close()
  }
  wc.emit('did-start-navigation', {}, url, false, true)
}
const arrive = (url: string): void => {
  wc.url = url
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
  void loadAddress(as(wc), to)
  start(`${SITE}/x`)
  const typed = login()
  expect(typed.mock.calls).toEqual([['local-user', 'local-typed']])
  expect(authAsking(pane)).toBe(false)
  expect(login()).not.toHaveBeenCalled()
  expect(authAsking(pane)).toBe(true)
})
it('T1, T3: a closed page stays closed for as long as it lives, wherever it goes; a new one takes its place', async () => {
  login()
  await signIn()
  arrive(`${SITE}/x`)
  const old = wc
  // Sent on to an address that fails: the page never arrived, the address counts as closed all the same.
  start(`${SITE}/hop`)
  wc.emit('did-redirect-navigation', {}, 'http://else.test/dead?p=1', false, true)
  wc.emit('did-fail-load', {}, -102, '', 'http://else.test/dead?p=1', true)
  start('data:text/html,error')
  arrive('data:text/html,error')
  expect(authHeld(pane)).toBe(true)
  expect(isClosedAddress(pane, 'http://else.test/dead?p=1')).toBe(true)
  // Going on by itself is no way out, also to an address anyone may see.
  start('http://else.test/clean')
  arrive('http://else.test/clean')
  expect(authHeld(pane)).toBe(true)
  start('http://else.test/open', true)
  arrive('http://else.test/open')
  expect(wc).not.toBe(old)
  expect(authHeld(pane)).toBe(false)
  // Its own word that it went comes late, and takes nothing of the new page along.
  old.emit('destroyed')
  start('http://else.test/dead?p=1', true)
  expect(authHeld(pane)).toBe(true)
})
it('K1, K2: names the site that asks, and drops its question once the load goes to another site', () => {
  const redirect = (url: string): boolean => wc.emit('did-redirect-navigation', {}, url, false, true)
  arrive(`${SITE}/x`)
  start(`${SITE}/slow`)
  // Its own address, also on the way and there: the question stays, and the page's way there does not name it.
  const cb = login()
  redirect(`${SITE}/slower`)
  expect(askedBy(as(wc))?.site).toBe(SITE)
  redirect('http://bank.test/')
  expect(askedBy(as(wc))).toBe(null)
  expect(cb.mock.calls).toEqual([[]])
  // The page still there asks on: it is not the site the load goes to any more.
  expect(login()).toHaveBeenCalledWith()
  expect(askedBy(as(wc))).toBe(null)
  // There without a redirect we heard of.
  arrive(`${SITE}/x`)
  const late = login()
  arrive('http://bank.test/')
  expect(askedBy(as(wc))).toBe(null)
  expect(late.mock.calls).toEqual([[]])
  // A proxy is no website: the page's site is named with it, and a blob: page's is the site that made it.
  arrive(`blob:${SITE}/1`)
  const n = askedBy(as(wc))?.n
  wc.emit('login', { preventDefault: () => {} }, { url: 'http://cdn.test/' }, { isProxy: true, host: 'p', port: 1, scheme: 'basic', realm: 'r' }, vi.fn())
  expect(askedBy(as(wc))).toMatchObject({ site: SITE })
  expect(askedBy(as(wc))?.n).not.toBe(n)
})
it('K2: a page that says late that it came leaves the question of the load after it alone', () => {
  start('data:text/html,new tab')
  start(`${SITE}/x`)
  const cb = login()
  arrive('data:text/html,new tab')
  expect(askedBy(as(wc))?.site).toBe(SITE)
  expect(cb).not.toHaveBeenCalled()
  wc.emit('did-redirect-navigation', {}, 'http://bank.test/', false, true)
  expect(askedBy(as(wc))).toBe(null)
})
it('a page that says late that it came, before the next load asks: that load still asks, and stays closed if it was', async () => {
  start('data:text/html,new tab')
  start(`${SITE}/x`)
  arrive('data:text/html,new tab')
  login()
  expect(askedBy(as(wc))?.site).toBe(SITE)
  // The load goes on: signed in, it arrives, and what ends then opens nothing.
  await signIn()
  arrive(`${SITE}/x`)
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(400)
  expect(authHeld(pane)).toBe(true)
  // A closed page that comes late is not opened again when the load after it ends without a page.
  start('http://else.test/one')
  start('http://else.test/file')
  arrive('http://else.test/one')
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(400)
  expect(authHeld(pane)).toBe(true)
})
it('a page on its way to another site cannot ask for itself when it comes late', () => {
  start(`${SITE}/one`)
  start('http://bank.test/')
  arrive(`${SITE}/one`)
  expect(login()).toHaveBeenCalledWith()
  expect(askedBy(as(wc))).toBe(null)
})
it('K1: says so when one question takes the place of another', async () => {
  const said = vi.fn()
  wc.close()
  const c = (wc = new FakeContents(wc.session))
  watchHttpAuth(as(c), pane, window, 'pane', undefined, said)
  arrive(`${SITE}/x`)
  login('a')
  login('b')
  await vi.advanceTimersByTimeAsync(1)
  said.mockClear()
  const first = askedBy(as(c))!.n
  await signIn()
  await vi.advanceTimersByTimeAsync(1)
  expect(said).toHaveBeenCalled()
  said.mockClear()
  expect(askedBy(as(c))!.n).not.toBe(first)
  await reply({ cancel: true })
  await vi.advanceTimersByTimeAsync(1)
  expect(askedBy(as(c))).toBe(null)
  expect(said).toHaveBeenCalled()
})
it('T2, T5: one address, however it is written, is closed or open once', () => {
  closeAddress(pane, 'http://x@else.test/a|b^c?p=1', SITE)
  for (const same of ['http://else.test/a%7Cb%5Ec?p=1', 'http://y:z@else.test/a|b^c?p=1'])
    expect(isClosedAddress(pane, same), same).toBe(true)
  expect(isClosedAddress(pane, 'http://else.test/a|b^c?p=2')).toBe(false)
})
it('T4: a download that shut the whole tab opens its other pages again, but not one that used the sign-in', async () => {
  const copy = new FakeContents(wc.session)
  const user = new FakeContents(wc.session)
  arrive('http://else.test/')
  watchHttpAuth(as(copy), pane, window, 'twin')
  watchHttpAuth(as(user), pane, window, 'popup')
  start(`${SITE}/file`, true)
  login()
  await signIn()
  expect(pageClosedBy(as(copy))).toBe(SITE)
  const before = wc.session.webRequest.onBeforeRequest.mock.calls[0][0]
  before({ url: `${SITE}/img`, webContentsId: user.id, resourceType: 'mainFrame' }, vi.fn())
  wc.emit('did-stop-loading')
  await vi.advanceTimersByTimeAsync(400)
  expect(pageClosedBy(as(wc))).toBe(null)
  expect(pageClosedBy(as(copy))).toBe(null)
  expect(pageClosedBy(as(user))).toBe(SITE)
  copy.close()
  user.close()
})
it('V1: a new copy is closed when the page it copies is, not by what is left of the page before', async () => {
  const copy = (of: FakeContents): FakeContents => {
    const c = new FakeContents(of.session)
    watchHttpAuth(as(c), pane, window, 'twin', undefined, undefined, pageClosedBy(as(of)))
    return c
  }
  login()
  await signIn()
  const first = copy(wc)
  expect(pageClosedBy(as(first))).toBe(SITE)
  const popup = new FakeContents(wc.session)
  watchHttpAuth(as(popup), pane, window, 'popup')
  dropPage(as(first))
  start('http://else.test/', true)
  // The window of the old page is still closing, and agents stay out until it went.
  const second = copy(wc)
  expect(pageClosedBy(as(second))).toBe(null)
  expect(authHeld(pane)).toBe(true)
  popup.close()
  expect(authHeld(pane)).toBe(false)
  // The copy follows its page there, and is shut as before.
  start(`${SITE}/x`)
  second.emit('did-start-navigation', {}, `${SITE}/x`, false, true)
  expect(pageClosedBy(as(second))).toBe(SITE)
  first.close()
  second.close()
})
it('a tab a closed page opened, and one that slept closed, start closed', () => {
  const tab = new FakeContents()
  watchHttpAuth(as(tab), 'ws::other-tab', window, 'pane', undefined, undefined, SITE)
  tab.emit('did-start-navigation', {}, 'http://else.test/', false, true)
  tab.emit('did-navigate', {}, 'http://else.test/')
  expect(pageClosedBy(as(tab))).toBe(SITE)
  tab.close()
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

it('waits for every sign-in that is being forgotten, not only the last one (#882)', async () => {
  const one = wc
  const two = new FakeContents(wc.session)
  watchHttpAuth(as(two), 'ws2::two', window)
  const go: (() => void)[] = []
  wc.session.clearAuthCache = () => new Promise<void>((r) => void go.push(r))
  login()
  await signIn()
  one.close()
  await vi.advanceTimersByTimeAsync(0)
  let over = false
  void signInsForgotten(as(two).session).then(() => (over = true))
  // Another one begins while the first is still on.
  wc = two
  start(`${SITE}/x`)
  login()
  await signIn()
  two.close()
  await vi.advanceTimersByTimeAsync(0)
  expect(go).toHaveLength(2)
  go[0]()
  await vi.advanceTimersByTimeAsync(3000)
  expect(over, 'the later one is still on').toBe(false)
  go[1]()
  await vi.advanceTimersByTimeAsync(1000)
  while (go.length > 2) go.pop()!()
  await vi.advanceTimersByTimeAsync(3000)
  expect(over).toBe(true)
})
it('a browser that could not forget ends the wait too, and the site stays closed (#882)', async () => {
  const other = new FakeContents(wc.session)
  watchHttpAuth(as(other), 'ws2::other', window)
  login()
  await signIn()
  wc.session.clearAuthCache = async () => { throw new Error('no') }
  wc.close()
  await vi.advanceTimersByTimeAsync(3000)
  await signInsForgotten(as(other).session)
  const before = wc.session.webRequest.onBeforeRequest.mock.calls.at(-1)![0]
  before({ url: `${SITE}/img`, webContentsId: other.id, resourceType: 'image' }, vi.fn())
  expect(authHeld('ws2::other')).toBe(true)
  other.close()
})
