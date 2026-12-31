import { EventEmitter } from 'events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * Where typing goes while a sign-in question is up, with the real keyboard-owner.ts: never to the page below.
 * Pages and windows are stand-ins that focus the way the system does: a focus says so, and a key arrives where
 * the focus is.
 */
const h = vi.hoisted(() => ({
  ipc: null as unknown as (e: unknown, raw: unknown) => void,
  sent: [] as { nonce: string }[],
  /** What has the focus, and every key a page was given for good. */
  at: null as unknown,
  keys: [] as string[],
  made: [] as unknown[],
  pane: { visible: true }
}))
let ids = 0
class Contents extends EventEmitter {
  id = ++ids
  mainFrame = { framesInSubtree: [] }
  gone = false
  url = ''
  session = { webRequest: { onBeforeRequest: vi.fn(), onResponseStarted: vi.fn() }, clearAuthCache: async () => {}, clearData: async () => {} }
  constructor(public name: string) {
    super()
  }
  getURL = (): string => this.url
  isDestroyed = (): boolean => this.gone
  isDevToolsOpened = (): boolean => false
  isLoadingMainFrame = (): boolean => false
  isFocused = (): boolean => h.at === this
  setWindowOpenHandler(): void {}
  focus(): void {
    if (h.at === this) return
    h.at = this
    this.emit('focus')
  }
  /** One key of the person. */
  key(key: string): void {
    let taken = false
    this.emit('before-input-event', { preventDefault: () => (taken = true) }, { type: 'keyDown', key })
    if (!taken) h.keys.push(`${this.name} ${key}`)
  }
  sendInputEvent(e: { type: string; keyCode: string }): void {
    if (e.type === 'keyDown') this.key(e.keyCode)
  }
  click(): void {
    this.focus()
    this.emit('before-mouse-event', {}, { type: 'mouseDown' })
  }
  send(_c: string, s: { nonce: string }): void {
    h.sent.push(s)
  }
  async loadURL(): Promise<void> {
    setTimeout(() => this.emit('did-finish-load'), 0)
  }
  close(): void {
    this.gone = true
    if (h.at === this) h.at = null
    this.emit('destroyed')
  }
}
vi.mock('electron', () => ({
  ipcMain: { on: (_c: string, f: typeof h.ipc) => (h.ipc = f) },
  WebContentsView: class {
    webContents = new Contents('question')
    constructor() {
      h.made.push(this)
    }
    setBackgroundColor(): void {}
    setBounds(): void {}
  }
}))
vi.mock('./automation', () => ({ dropRecordedSince: () => {} }))
vi.mock('./browser', () => ({ paneForOffer: () => ({ visible: h.pane.visible, view: { getBounds: () => ({}) } }) }))
const { focusPopup, popupPlace, refreshHttpAuth, watchHttpAuth } = await import('./browser-http-auth')
const { giveKeyboard, hasKeyboard, personActedIn, personGesture, restoreKeyboard, watchPlace } = await import('./keyboard-owner')

const SITE = 'http://127.0.0.1:9'
const front = { on: true }
let shell: Contents, page: Contents, window: Electron.BrowserWindow, pane: string
let n = 0
const as = <T>(x: unknown): T => x as T
const question = (): Contents => as<{ webContents: Contents }>(h.made.at(-1)).webContents
const makeWindow = (): Electron.BrowserWindow => {
  const children: unknown[] = []
  return as(Object.assign(new EventEmitter(), {
    webContents: shell,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => front.on,
    getContentBounds: () => ({ x: 0, y: 0, width: 400, height: 500 }),
    contentView: { children, addChildView: (v: unknown) => children.push(v), removeChildView: (v: unknown) => children.splice(children.indexOf(v) >>> 0, 1) }
  }))
}
const ask = (realm = 'r'): void =>
  void page.emit('login', { preventDefault: () => {} }, { url: `${SITE}/x` }, { isProxy: false, host: '127.0.0.1', port: 9, scheme: 'basic', realm }, vi.fn())
const settle = (ms = 200): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const reply = (raw: object): void => {
  const main = {}
  h.ipc({ senderFrame: main, sender: { id: question().id, mainFrame: main } }, { nonce: h.sent.at(-1)!.nonce, ...raw })
}
/** Types where the focus is, or in the shell when nothing has it. */
const type = (key: string): void => (as<Contents | null>(h.at) ?? shell).key(key)

beforeEach(() => {
  vi.useFakeTimers()
  h.at = null
  h.keys = []
  h.made = []
  h.pane.visible = true
  front.on = true
  pane = `ws::k${++n}`
  shell = new Contents('app')
  page = new Contents('page')
  page.url = `${SITE}/x`
  window = makeWindow()
})
afterEach(async () => {
  if (!page.gone) page.close()
  await settle(3000)
  vi.useRealTimers()
})
const inPane = (): void => {
  watchPlace(window, pane, as(page))
  watchHttpAuth(as(page), pane, window)
}

it('F1: typed without a click, right after a link: all of it goes to the question, none to the page', async () => {
  inPane()
  page.click()
  type('a')
  ask()
  type('b')
  await settle()
  type('c')
  // The page takes the keyboard for itself, again and again: keys on the way are for the question all the same.
  page.focus()
  type('d')
  await settle()
  page.focus()
  await settle()
  type('e')
  expect(h.keys).toEqual(['page a', 'question b', 'question c', 'question d', 'question e'])
  expect(h.at).toBe(question())
})
it('F1: it goes back to the page when the question goes, without the password counting as a click in the page', async () => {
  inPane()
  page.click()
  ask()
  await settle()
  question().click()
  type('p')
  reply({ username: 'local-user', password: 'made-up' })
  expect(h.at).toBe(page)
  expect(hasKeyboard(window, pane)).toBe(true)
  expect(personActedIn(window, pane)).toBe(false)
  expect(personGesture(window, pane)).toBe(null)
  type('x')
  expect(h.keys).toEqual(['question p', 'page x'])
})
it('one question after another: no key in between reaches the page', async () => {
  inPane()
  page.click()
  ask('one')
  ask('two')
  await settle()
  reply({ username: 'local-user', password: 'made-up' })
  type('a')
  await settle()
  type('b')
  expect(h.keys).toEqual(['question a', 'question b'])
})
it('the chat keeps the keyboard when a page asks', async () => {
  inPane()
  shell.click()
  ask()
  await settle()
  type('a')
  expect(h.at).toBe(shell)
  expect(h.keys).toEqual(['app a'])
})
it('a window that is not in front gets no focus; back in front, the question has the keyboard', async () => {
  inPane()
  page.click()
  front.on = false
  h.at = null
  ask()
  await settle()
  expect(h.at).toBe(null)
  front.on = true
  restoreKeyboard(window)
  expect(h.at).toBe(question())
  // And gone while away: nothing is brought forward either.
  front.on = false
  h.at = null
  reply({ cancel: true })
  expect(h.at).toBe(null)
  expect(hasKeyboard(window, pane)).toBe(true)
})
it('off screen it lets go, and has the keyboard again when it is back', async () => {
  inPane()
  page.click()
  ask()
  await settle()
  h.pane.visible = false
  refreshHttpAuth(pane)
  expect(hasKeyboard(window, pane)).toBe(true)
  h.pane.visible = true
  // What browser.ts does for a page that is on screen again.
  giveKeyboard(window, pane)
  refreshHttpAuth(pane)
  type('a')
  expect(h.keys).toEqual(['question a'])
})
it('M1: in a pop-up the question has the keyboard and keeps it, also when it was in front already', async () => {
  watchPlace(window, popupPlace(as(page)), as(page))
  watchHttpAuth(as(page), pane, window, 'popup')
  focusPopup(window, as(page))
  await settle()
  type('a')
  ask()
  type('b')
  await settle()
  type('c')
  // It comes to the front again, and somebody presses the bar.
  focusPopup(window, as(page))
  await settle()
  type('d')
  shell.click()
  await settle()
  type('e')
  page.focus()
  type('f')
  await settle()
  expect(h.keys).toEqual(['page a', 'question b', 'question c', 'question d', 'question e', 'question f'])
  reply({ cancel: true })
  await settle()
  type('g')
  expect(h.keys.at(-1)).toBe('page g')
})
