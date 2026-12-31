import { EventEmitter } from 'events'
import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ views: [] as { given: Record<string, unknown> }[], did: [] as string[] }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('events')
  class Contents extends EventEmitter {
    constructor(private name: string) {
      super()
    }
    loadURL = async (u: string): Promise<void> => void h.did.push(`${this.name} ${u.slice(0, 40)}`)
    setWindowOpenHandler = (): void => {}
    executeJavaScript = async (): Promise<void> => {}
    isDestroyed = (): boolean => false
    getURL = (): string => ''
  }
  return {
    BrowserWindow: class extends EventEmitter {
      webContents = new Contents('bar')
      contentView = { addChildView: () => {} }
      isDestroyed = (): boolean => false
      getContentBounds = (): object => ({ x: 0, y: 0, width: 400, height: 400 })
      setTitle = (): void => {}
    },
    WebContentsView: class {
      webContents: unknown
      constructor(given: Record<string, unknown>) {
        h.views.push({ given })
        this.webContents = given.webContents ?? new Contents('page')
      }
      setBackgroundColor = (): void => {}
      setBounds = (): void => {}
    }
  }
})
import { openPopupWindow } from './popup-window'

const ask = { parent: {} as never, width: 400, height: 400, show: false, openedBy: '', url: 'https://a.example/x', partition: 'persist:browser' }

it('Shift-click: without a page from Electron it makes one in the same browser and loads the address, once it is wired', () => {
  openPopupWindow({ ...ask, wire: () => void h.did.push('wired') })
  expect(h.views.at(-1)!.given).toMatchObject({ webPreferences: { partition: 'persist:browser', sandbox: true, contextIsolation: true, nodeIntegration: false } })
  expect(h.did.filter((d) => !d.startsWith('bar'))).toEqual(['wired', 'page https://a.example/x'])
})

it("window.open: Electron's page is kept as it is, and Electron loads it", () => {
  h.did.length = 0
  const page = new EventEmitter()
  Object.assign(page, { isDestroyed: () => false, getURL: () => '', loadURL: async () => h.did.push('loaded') })
  expect(openPopupWindow({ ...ask, contents: page as never, wire: () => void h.did.push('wired') })).toBe(page)
  expect(h.views.at(-1)!.given).toEqual({ webContents: page })
  expect(h.did.filter((d) => !d.startsWith('bar'))).toEqual(['wired'])
})

it('while a sign-in is asked for, the title names the site that asks, or no site', () => {
  let asks: string | null = null
  let changed = (): void => {}
  const page = new EventEmitter()
  const focus = vi.fn()
  const given = vi.fn()
  Object.assign(page, { isDestroyed: () => false, getURL: () => 'https://bank.example/in', focus })
  let win = new EventEmitter()
  const title = vi.fn()
  openPopupWindow({
    ...ask,
    contents: page as never,
    asks: () => asks,
    focus: given,
    wire: (w, _page, say) => {
      win = w as never
      Object.assign(w, { setTitle: title })
      changed = say
    }
  })
  return Promise.resolve().then(async () => {
    await new Promise((r) => setTimeout(r, 0))
    expect(title).toHaveBeenLastCalledWith('bank.example')
    asks = 'https://evil.example'
    changed()
    expect(title).toHaveBeenLastCalledWith('evil.example')
    // A proxy's, over a page of no site: no name, and not the page's either.
    asks = ''
    changed()
    expect(title).toHaveBeenLastCalledWith('Pop-up')
    asks = null
    changed()
    expect(title).toHaveBeenLastCalledWith('bank.example')
    // Who gets the keyboard is not decided here (browser-http-auth-keyboard.test.ts).
    win.emit('focus')
    expect(given).toHaveBeenCalledWith(win, page)
    expect(focus).not.toHaveBeenCalled()
  })
})
