import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  /** `url` is the page that is here; `getURL` may name one still on its way. */
  here = ''
  get mainFrame(): { url: string; framesInSubtree: never[] } {
    return { url: this.here || this.url, framesInSubtree: [] }
  }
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
  key(key: string, cmd = false): void {
    let taken = false
    this.emit('before-input-event', { preventDefault: () => (taken = true) }, { type: 'keyDown', key, ...(cmd ? { [process.platform === 'darwin' ? 'meta' : 'control']: true } : {}) })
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
const { dropPage, focusPopup, popupPlace, refreshHttpAuth, watchHttpAuth } = await import('./browser-http-auth')
const { giveKeyboard, hasKeyboard, personActedIn, personGesture, restoreKeyboard, watchPlace } = await import('./keyboard-owner')

const SITE = 'http://127.0.0.1:9'
const front = { on: true }
let shell: Contents, page: Contents, window: Electron.BrowserWindow, pane: string
let n = 0
const as = <T>(x: unknown): T => x as T
const question = (): Contents => as<{ webContents: Contents }>(h.made.at(-1)).webContents
const makeWindow = (own = shell): Electron.BrowserWindow => {
  const children: unknown[] = []
  return as(Object.assign(new EventEmitter(), {
    webContents: own,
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
const type = (key: string, none = shell, cmd = false): void => (as<Contents | null>(h.at) ?? none).key(key, cmd)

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
  // The window heard of last is another one, with nothing unfinished in it.
  const before = makeWindow(new Contents('before'))
  watchPlace(before, 'ws::before', as(new Contents('x')))
  before.emit('focus')
  before.webContents.emit('before-mouse-event', {} as never, { type: 'mouseDown' } as never)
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
  // Nobody has it meanwhile, the page out of sight least of all.
  expect(hasKeyboard(window, pane)).toBe(false)
  type('z')
  expect(h.keys).toEqual([])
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

/** The page below, still loaded, or a load of it: what it can do while the question of another site is up. */
const EVIL = 'http://evil.example'
const nav = (url: string): void => void page.emit('did-start-navigation', {}, url, false, true)
const arrive = (url: string): void => {
  page.here = page.url = url
  page.emit('did-navigate', {}, url)
}
/** On `evil`, sent on to the site that asks; the person has clicked the question and typed `sec`. */
const half = async (): Promise<void> => {
  page.here = `${EVIL}/`
  page.click()
  nav(`${SITE}/x`)
  ask()
  await settle()
  question().click()
  for (const k of 'sec') type(k)
}
const TYPED = ['question s', 'question e', 'question c']
const TAKE_DOWN: [string, () => void][] = [
  ['starts another load', () => nav(`${EVIL}/next`)],
  // Its question is up for as long as it is not sure that the load is over.
  ['stops the load', () => (page.emit('did-stop-loading'), void vi.advanceTimersByTime(400))],
  ['is sent on to another site', () => void page.emit('did-redirect-navigation', {}, 'http://other.example/', false, true)],
  ['is closed', () => page.close()],
  ['is thrown away', () => dropPage(as(page))],
  ['is taken off screen', () => ((h.pane.visible = false), refreshHttpAuth(pane))]
]
for (const [how, act] of TAKE_DOWN)
  it(`F1b: half typed, the page ${how}: nobody gets the rest, not the page and not the app`, async () => {
    inPane()
    await half()
    act()
    type('r')
    if (!page.gone) page.focus()
    type('e')
    await settle(320)
    type('t')
    type('Enter')
    expect(h.keys).toEqual(TYPED)
    expect(hasKeyboard(window, pane)).toBe(false)
  })
it('F1b: taken down and brought back over and over: every key is for the question or for nobody', async () => {
  inPane()
  await half()
  for (const k of 'hunter22') {
    nav(`${EVIL}/next`)
    page.focus()
    await settle(60)
    type(k)
    nav(`${SITE}/x`)
    ask()
    await settle(60)
    type(k.toUpperCase())
  }
  // It may ask only so often: after that there is no question, and still nobody.
  expect(h.keys.length).toBeGreaterThan(TYPED.length + 3)
  expect(h.keys.join()).toMatch(/^question s,question e,question c(,question [A-Z0-9])+$/)
  expect('HUNTER22'.startsWith(h.keys.slice(3).map((k) => k.at(-1)).join(''))).toBe(true)
})
it('F1b: the page before says late that it is here: the question stays, and has every key', async () => {
  inPane()
  await half()
  arrive(`${EVIL}/other`)
  page.focus()
  type('r')
  await settle()
  type('e')
  expect(h.keys).toEqual([...TYPED, 'question r', 'question e'])
})
it('F1b: somebody who came from the chat and clicked the question: nobody either', async () => {
  inPane()
  shell.click()
  page.here = `${EVIL}/`
  nav(`${SITE}/x`)
  ask()
  await settle()
  question().click()
  type('a')
  nav(`${EVIL}/next`)
  await settle()
  type('b')
  type('Enter')
  expect(h.keys).toEqual(['question a'])
})
it('F1b: the page asks for itself instead: its question gets nothing before a click', async () => {
  inPane()
  await half()
  nav(`${EVIL}/next`)
  page.emit('login', { preventDefault: () => {} }, { url: `${EVIL}/next` }, { isProxy: false, host: 'evil.example', port: 80, scheme: 'basic', realm: 'r' }, vi.fn())
  await settle()
  type('r')
  expect(h.keys).toEqual(TYPED)
  question().click()
  type('x')
  expect(h.keys).toEqual([...TYPED, 'question x'])
})
it('F1b: in a pop-up too, also when it comes to the front again', async () => {
  watchPlace(window, popupPlace(as(page)), as(page))
  watchHttpAuth(as(page), pane, window, 'popup')
  focusPopup(window, as(page))
  await half()
  nav(`${EVIL}/next`)
  await settle()
  type('r')
  window.emit('focus')
  focusPopup(window, as(page))
  page.focus()
  type('e')
  await settle()
  type('t')
  expect(h.keys).toEqual(TYPED)
  // The person's own click ends it.
  page.click()
  type('x')
  expect(h.keys.at(-1)).toBe('page x')
})
it('F1b: a pop-up that closes itself does not hand the rest to the window behind it', async () => {
  const main = new Contents('main app')
  const opener = new Contents('opener')
  const behind = makeWindow(main)
  watchPlace(behind, 'ws::main', as(opener))
  behind.emit('focus')
  opener.click()
  watchPlace(window, popupPlace(as(page)), as(page))
  watchHttpAuth(as(page), pane, window, 'popup')
  window.emit('focus')
  await half()
  page.close()
  h.at = opener
  behind.emit('focus')
  await settle()
  for (const k of 'ret') type(k, main)
  expect(h.keys).toEqual(TYPED)
  main.click()
  type('x', main)
  expect(h.keys.at(-1)).toBe('main app x')
})
it('F1b: after Sign in the page below gets it only when it is of the site that asked, else that site once it is here', async () => {
  inPane()
  await half()
  // The address of the load on its way is not the page that is here.
  expect(page.getURL()).toBe(`${SITE}/x`)
  reply({ username: 'local-user', password: 'made-up' })
  type('a')
  await settle()
  type('b')
  expect(h.keys).toEqual(TYPED)
  arrive(`${SITE}/x`)
  type('c')
  expect(h.keys).toEqual([...TYPED, 'page c'])
})
it('F1b: after Sign in another site arrives: still nobody', async () => {
  inPane()
  await half()
  reply({ username: 'local-user', password: 'made-up' })
  arrive(`${EVIL}/again`)
  await settle()
  type('a')
  expect(h.keys).toEqual(TYPED)
})
it('after Cancel the page has it again', async () => {
  inPane()
  await half()
  reply({ cancel: true })
  type('a')
  expect(h.keys).toEqual([...TYPED, 'page a'])
})
describe('nobody has the keyboard: it ends with the person', () => {
  beforeEach(async () => {
    inPane()
    await half()
    nav(`${EVIL}/next`)
    await settle()
    type('r')
    expect(h.keys).toEqual(TYPED)
  })
  const typed = (): string => (type('x'), h.keys.at(-1)!)
  it('a click in the page', async () => {
    page.click()
    await settle()
    expect(typed()).toBe('page x')
  })
  it('a click in the chat, the address bar, another tab or another chat: all the app\'s own page', async () => {
    shell.click()
    await settle()
    expect(typed()).toBe('app x')
  })
  it('a click in another page', async () => {
    const other = new Contents('other')
    watchPlace(window, 'ws::other', as(other))
    other.click()
    await settle()
    expect(typed()).toBe('other x')
  })
  it('the tab is closed, then a click', async () => {
    page.close()
    await settle()
    shell.click()
    expect(typed()).toBe('app x')
  })
  it('another chat is in front, then a click in its page', async () => {
    h.pane.visible = false
    refreshHttpAuth(pane)
    const other = new Contents('other')
    watchPlace(window, 'ws::other', as(other))
    other.click()
    expect(typed()).toBe('other x')
  })
  it('a shortcut of the app, but not one that writes', async () => {
    for (const k of ['v', 'V', 'a', 'x', 'Enter', 'Backspace', 'Meta']) type(k, shell, true)
    type('b')
    expect(h.keys).toEqual(TYPED)
    type('l', shell, true)
    type('b')
    expect(h.keys).toEqual([...TYPED, 'app l', 'app b'])
  })
  it('a command of the person that puts it somewhere', async () => {
    giveKeyboard(window, pane)
    expect(typed()).toBe('page x')
  })
  it('the same site asks again', async () => {
    nav(`${SITE}/x`)
    ask()
    await settle()
    expect(typed()).toBe('question x')
  })
  it('but not by coming back to the window', async () => {
    front.on = false
    h.at = null
    front.on = true
    window.emit('focus')
    restoreKeyboard(window)
    page.focus()
    await settle()
    type('x')
    expect(h.keys).toEqual(TYPED)
  })
})

const evilAsks = (): void =>
  void page.emit('login', { preventDefault: () => {} }, { url: `${EVIL}/next` }, { isProxy: false, host: 'evil.example', port: 80, scheme: 'basic', realm: 'r' }, vi.fn())
it('R1: right after Sign in the question of another site gets nothing before a click, the same site asking again does', async () => {
  inPane()
  await half()
  reply({ username: 'local-user', password: '' })
  nav(`${EVIL}/next`)
  evilAsks()
  await settle()
  type('p')
  expect(h.keys).toEqual(TYPED)
  nav(`${SITE}/x`)
  ask()
  await settle()
  type('w')
  expect(h.keys).toEqual([...TYPED, 'question w'])
})
it('R2: a shortcut in the question that takes it off screen is the person moving on: the app has the keyboard', async () => {
  inPane()
  await half()
  type('t', shell, true)
  h.pane.visible = false
  refreshHttpAuth(pane)
  await settle()
  type('h')
  expect(h.keys.at(-1)).toBe('app h')
})
it('R2: not when the tab closes: a page can do that itself, right after a shortcut', async () => {
  inPane()
  await half()
  type('0', shell, true)
  const before = h.keys.length
  page.close()
  type('h')
  expect(h.keys.length).toBe(before)
})
it('R2: not when they went on typing in the question after the shortcut', async () => {
  inPane()
  await half()
  type('0', shell, true)
  type('r')
  const before = h.keys.length
  h.pane.visible = false
  refreshHttpAuth(pane)
  type('e')
  expect(h.keys.length).toBe(before)
})
it('R2: not a shortcut of long ago, not one that edits, and not when the page takes the question down', async () => {
  inPane()
  await half()
  type('t', shell, true)
  await settle(1500)
  type('v', shell, true)
  h.pane.visible = false
  refreshHttpAuth(pane)
  type('h')
  h.pane.visible = true
  refreshHttpAuth(pane)
  type('t', shell, true)
  const before = h.keys.length
  nav(`${EVIL}/next`)
  type('i')
  expect(h.keys.length).toBe(before)
  expect(h.keys).not.toContain('app h')
})
describe('two windows', () => {
  let main: Contents, opener: Contents, behind: Electron.BrowserWindow
  const mainWindow = (): void => {
    main = new Contents('main app')
    opener = new Contents('opener')
    behind = makeWindow(main)
    watchPlace(behind, 'ws::main', as(opener))
  }
  const popup = (): void => {
    watchPlace(window, popupPlace(as(page)), as(page))
    watchHttpAuth(as(page), pane, window, 'popup')
  }
  const toMain = (): void => {
    h.at = main
    behind.emit('focus')
    restoreKeyboard(behind)
  }
  for (const cancel of [true, false])
    it(`R3: once the person has ${cancel ? 'cancelled' : 'signed in'}, the other window types as before`, async () => {
      mainWindow()
      behind.emit('focus')
      main.click()
      popup()
      window.emit('focus')
      await half()
      toMain()
      type('a', main)
      expect(h.keys).toEqual(TYPED)
      h.at = question()
      window.emit('focus')
      focusPopup(window, as(page))
      type('b')
      expect(h.keys).toEqual([...TYPED, 'question b'])
      reply(cancel ? { cancel: true } : { username: 'local-user', password: 'made-up' })
      if (!cancel) arrive(`${SITE}/x`)
      page.close()
      toMain()
      type('c', main)
      expect(h.keys.at(-1)).toBe('main app c')
    })
  it('R3: but not when the page took the question down', async () => {
    mainWindow()
    behind.emit('focus')
    main.click()
    popup()
    window.emit('focus')
    await half()
    toMain()
    h.at = question()
    window.emit('focus')
    focusPopup(window, as(page))
    nav(`${EVIL}/next`)
    toMain()
    type('c', main)
    expect(h.keys).toEqual(TYPED)
  })
  it('R4: the window in front is known before it ever says so: a pop-up that comes forward gets nothing', async () => {
    // The main window came to the front before it had its first page, and never said so.
    inPane()
    await half()
    const other = new Contents('popup bar')
    const evil = new Contents('evil popup')
    const over = makeWindow(other)
    watchPlace(over, popupPlace(as(evil)), as(evil))
    over.emit('focus')
    focusPopup(over, as(evil))
    h.at = evil
    type('r')
    await settle()
    type('e')
    expect(h.keys).toEqual(TYPED)
    evil.click()
    type('x')
    expect(h.keys.at(-1)).toBe('evil popup x')
  })
})
