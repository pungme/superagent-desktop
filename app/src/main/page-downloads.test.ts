import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** A download that waits for the person's yes, in a chat that is then deleted, and what a crash left. */
const dir = mkdtempSync(join(tmpdir(), 'page-downloads-'))
vi.stubEnv('COVE_USER_DATA', dir)
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  ipcMain: { handle: () => undefined },
  shell: {}
}))

const { closeBrowserDownloads, closePaneDownloads, wireDownloads } = await import('./page-downloads')
const { endIncognito, noteIncognito, resetIncognito } = await import('./incognito-ids')

const held = join(dir, 'browser-downloads')
const parts = (): string[] => (existsSync(held) ? readdirSync(held) : [])

/** Chromium's side of one download: it writes where it is told, and says so when it is cancelled. */
class Item extends EventEmitter {
  path = ''
  state = 'progressing'
  constructor(readonly name: string) {
    super()
  }
  getSavePath = (): string => this.path
  setSavePath = (p: string): void => {
    this.path = p
    writeFileSync(p, this.name)
  }
  getURL = (): string => `http://localhost/${this.name}`
  getURLChain = (): string[] => [this.getURL()]
  getFilename = (): string => this.name
  getTotalBytes = (): number => 10
  getReceivedBytes = (): number => 5
  getState = (): string => this.state
  isPaused = (): boolean => true
  pause = (): void => undefined
  resume = (): void => undefined
  cancel = (): void => {
    this.state = 'cancelled'
    this.emit('done', {}, 'cancelled')
  }
}
const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }

let presses = 0
/** A page of `paneId` starts a download: nobody pressed for it, or the person did and it runs at once. */
function download(paneId: string, name: string, byPerson = false): Item {
  const ses = new EventEmitter()
  wireDownloads(ses as never, {
    paneOf: () => ({ id: paneId, window, visible: true }) as never,
    gestureOf: () => (byPerson ? `press ${++presses}` : null)
  })
  const item = new Item(name)
  ses.emit('will-download', { preventDefault: () => undefined }, item, { getURL: () => 'http://localhost/' })
  return item
}

beforeEach(() => resetIncognito())
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('a download waiting for a yes', () => {
  it('ends with its incognito chat, file and all, and an ordinary chat’s goes on waiting', () => {
    noteIncognito('chat-secret')
    const plain = download('ws::chat-plain', 'plain.txt')
    const secret = download('ws::chat-secret::t2', 'secret.txt')
    const whole = download('ws::chat-secret', 'whole.txt')
    whole.state = 'completed'
    whole.emit('done', {}, 'completed')
    expect(parts()).toHaveLength(3)
    endIncognito('chat-secret')
    expect(secret.state).toBe('cancelled')
    expect(plain.state).toBe('progressing')
    expect(parts().map((f) => join(held, f))).toEqual([plain.path])
  })

  it.each(['chat end first', 'window closes the pages first'])(
    'one that runs ends with the incognito chat too, also from a tab closed earlier; an ordinary chat’s runs on (%s)',
    (order) => {
      const [p, s] = [`plain-${presses}`, `secret-${presses}`]
      noteIncognito(s)
      const items = [p, s].map((chat) => [download(`ws::${chat}`, `${chat}.zip`, true), download(`ws::${chat}::t2`, `${chat}-tab.zip`, true)])
      for (const chat of [p, s]) closePaneDownloads(`ws::${chat}::t2`)
      const pages = (chat: string): void => (closePaneDownloads(`ws::${chat}`), closeBrowserDownloads(`ws::${chat}`))
      if (order === 'chat end first') endIncognito(s)
      for (const chat of [p, s]) pages(chat)
      endIncognito(s)
      expect(items.map((two) => two.map((i) => i.state))).toEqual([
        ['progressing', 'progressing'],
        ['cancelled', 'cancelled']
      ])
      expect(items[1].map((i) => existsSync(i.path))).toEqual([false, false])
      expect(items[0].map((i) => existsSync(i.path))).toEqual([true, true])
      items[0].forEach((i) => i.cancel())
    }
  )

  it('left by a crash is swept at the start, before any page opens, and only then', () => {
    rmSync(held, { recursive: true, force: true })
    mkdirSync(held)
    writeFileSync(join(held, 'left.part'), 'x')
    vi.resetModules()
    return import('./page-downloads').then((fresh) => {
      fresh.sweepHeldDownloads()
      expect(parts()).toEqual([])
      mkdirSync(held, { recursive: true })
      writeFileSync(join(held, 'now.part'), 'x')
      fresh.sweepHeldDownloads()
      expect(parts()).toEqual(['now.part'])
    })
  })
})
