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
