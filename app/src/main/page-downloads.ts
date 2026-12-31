import { app, ipcMain, shell, type BrowserWindow, type DownloadItem, type Session, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, renameSync, copyFileSync, rmSync } from 'fs'
import { execFile } from 'child_process'
import { join } from 'path'
import {
  freeName,
  isRisky,
  safeName,
  waitsForPerson,
  type DownloadRow
} from '../shared/page-downloads'
import { siteName, siteOf } from '../shared/site-permissions'
import { onIncognitoEnd } from './incognito-ids'

/**
 * Downloads from pages in the built-in browser. Each one used to stop the person with macOS's save window,
 * also when an agent's click started it.
 *
 * What the person starts goes to the Downloads folder at once. What they did not start (an agent's press, a
 * page on its own), and anything that can run programs, waits as a row in the pane for their yes. Until then
 * it is only in a folder of Superagent's, under a name that opens nothing, and it is deleted with a no.
 * The row is Superagent's own HTML: no page and no agent's tool can press it.
 */

interface Pane {
  id: string
  window: BrowserWindow
  visible: boolean
}
interface Entry {
  row: DownloadRow
  pane: Pane
  item: DownloadItem
  /** Where the bytes are while it is not finished. */
  part: string
  file?: string
  agreed: boolean
  finishing?: boolean
}

const MAX_WAITING = 8
let swept = false
const entries = new Map<string, Entry>()
/** "Save As…" from our own menu: the place the person just picked for this address. */
const picked = new Map<string, string>()

export function saveTo(wc: WebContents, url: string, path: string): void {
  picked.set(url, path)
  wc.downloadURL(url)
}

const rowsOf = (paneId: string): DownloadRow[] =>
  [...entries.values()].filter((e) => e.pane.id === paneId).map((e) => e.row)

function show(pane: Pane): void {
  if (!pane.window.isDestroyed())
    pane.window.webContents.send(`browser:downloads:${pane.id}`, rowsOf(pane.id))
}

const holdDir = (): string => {
  const dir = join(app.getPath('userData'), 'browser-downloads')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** The person's Downloads; a test run keeps its files in its own data folder. */
const downloadsDir = (): string => {
  const dir = process.env.COVE_USER_DATA
    ? join(process.env.COVE_USER_DATA, 'Downloads')
    : app.getPath('downloads')
  mkdirSync(dir, { recursive: true })
  return dir
}

function move(from: string, to: string): void {
  try {
    renameSync(from, to)
  } catch {
    // Downloads on another disk.
    copyFileSync(from, to)
    rmSync(from, { force: true })
  }
}

/** The Mac's mark for "came from the web": it checks such a file before it opens it. Electron sets none. */
const markFromWeb = (file: string): Promise<void> =>
  new Promise((done, fail) => {
    if (process.platform !== 'darwin') return done()
    const at = Math.floor(Date.now() / 1000).toString(16)
    const mark = `0083;${at};Superagent;${randomUUID().toUpperCase()}`
    execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, file], (e) => (e ? fail(e) : done()))
  })

/** Finished and agreed to: under its own name in Downloads. */
async function finish(e: Entry): Promise<void> {
  if (e.finishing) return
  e.finishing = true
  try {
    await markFromWeb(e.part)
    const dir = downloadsDir()
    const file = join(dir, freeName(e.row.name, (n) => existsSync(join(dir, n))))
    move(e.part, file)
    e.file = file
    e.row = { ...e.row, name: file.slice(dir.length + 1), state: 'done' }
  } catch {
    e.row = { ...e.row, state: 'failed' }
  }
  show(e.pane)
}

function forget(e: Entry): void {
  entries.delete(e.row.id)
  if (!e.file) rmSync(e.part, { force: true })
  show(e.pane)
}

/** What a crash or a quit left behind. At the app's start; once, as downloads of this run may be going. */
export function sweepHeldDownloads(): void {
  if (!swept) rmSync(join(app.getPath('userData'), 'browser-downloads'), { recursive: true, force: true })
  swept = true
}

// What an incognito chat had not finished ends with it; what is already in Downloads is the person's.
onIncognitoEnd((chatId) => {
  for (const e of [...entries.values()]) {
    if (!e.pane.id.includes(chatId)) continue
    // On its way into Downloads after a yes: that move is let finish.
    if (e.finishing) entries.delete(e.row.id)
    else forget(e)
    if (e.item.getState() === 'progressing') e.item.cancel()
  }
})

export function wireDownloads(
  ses: Session,
  {
    paneOf,
    byPerson
  }: {
    /** The pane whose bar shows it. */
    paneOf: (wc: WebContents) => Pane | null
    /** The person pressed something in this pane just now, and no agent was near. */
    byPerson: (pane: Pane, wc: WebContents) => boolean
  }
): void {
  sweepHeldDownloads()
  ses.on('will-download', (event, item, wc) => {
    // A local PDF saved back to its own file (browser.ts).
    if (item.getSavePath()) return
    const chosen = item.getURLChain().map((u) => picked.get(u)).find(Boolean)
    if (chosen) {
      for (const u of item.getURLChain()) picked.delete(u)
      item.setSavePath(chosen)
      item.once('done', (_e, state) => void (state === 'completed' && markFromWeb(chosen).catch(() => {})))
      return
    }
    const pane = wc ? paneOf(wc) : null
    const asking = [...entries.values()].filter((e) => e.pane.id === pane?.id && e.row.state === 'ask')
    if (!pane || asking.length >= MAX_WAITING) return event.preventDefault()
    const id = randomUUID()
    const name = safeName(item.getFilename())
    const risky = isRisky(name)
    const waits = waitsForPerson(byPerson(pane, wc), risky)
    const part = join(holdDir(), `${id}.part`)
    item.setSavePath(part)
    const site = siteOf(wc.getURL()) ?? siteOf(item.getURL())
    const e: Entry = {
      row: {
        id,
        name,
        from: site ? siteName(site) : 'This page',
        state: waits ? 'ask' : 'going',
        got: 0,
        total: item.getTotalBytes(),
        risky
      },
      pane,
      item,
      part,
      agreed: !waits
    }
    entries.set(id, e)
    if (waits) item.pause()
    let told = 0
    item.on('updated', (_ev, state) => {
      if (!e.agreed) return
      e.row = {
        ...e.row,
        got: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        state: state === 'interrupted' ? 'failed' : item.isPaused() ? 'paused' : 'going'
      }
      if (Date.now() - told < 250) return
      told = Date.now()
      show(pane)
    })
    item.once('done', (_ev, state) => {
      if (!entries.has(id)) return rmSync(part, { force: true })
      e.row = { ...e.row, got: item.getReceivedBytes() }
      if (state !== 'completed') e.row = { ...e.row, state: 'failed' }
      // A small file can be whole before the pause took hold: it still waits.
      else if (e.agreed) void finish(e)
      show(pane)
    })
    show(pane)
  })
}

export type DownloadAct = 'keep' | 'pause' | 'resume' | 'cancel' | 'open' | 'show' | 'hide'

export function registerPageDownloadsIpc(
  isAppWindow: (e: Electron.IpcMainInvokeEvent) => boolean
): void {
  ipcMain.handle('browser:downloads-now', (_e, paneId: string) => rowsOf(paneId))
  ipcMain.handle('browser:download-act', async (ev, id: string, act: DownloadAct): Promise<boolean> => {
    const e = entries.get(id)
    if (!e || !isAppWindow(ev)) return false
    const { item, row } = e
    switch (act) {
      case 'keep':
        if (row.state !== 'ask') return false
        e.agreed = true
        e.row = { ...row, state: 'going' }
        if (item.getState() === 'completed') void finish(e)
        else item.resume()
        break
      case 'pause':
        if (row.state !== 'going') return false
        item.pause()
        e.row = { ...row, state: 'paused' }
        break
      case 'resume':
        if (row.state !== 'paused') return false
        item.resume()
        e.row = { ...row, state: 'going' }
        break
      case 'open':
        // Never a program: those are only shown in Finder.
        if (row.state !== 'done' || !e.file || row.risky) return false
        return (await shell.openPath(e.file)) === ''
      case 'show':
        if (row.state !== 'done' || !e.file) return false
        shell.showItemInFolder(e.file)
        return true
      case 'cancel':
      case 'hide':
        forget(e)
        if (item.getState() === 'progressing') item.cancel()
        return true
    }
    show(e.pane)
    return true
  })
}
