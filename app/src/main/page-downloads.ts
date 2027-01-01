import { app, dialog, ipcMain, shell, type BrowserWindow, type DownloadItem, type Session, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, renameSync, copyFileSync, rmSync } from 'fs'
import { execFile } from 'child_process'
import { basename, dirname, join } from 'path'
import {
  CHOICE_MS,
  MAX_FINISHED,
  browserOf,
  createGestures,
  freeName,
  isRisky,
  noRoomFor,
  refusedRow,
  safeName,
  takeChoice,
  waitsForPerson,
  downloadLine,
  type Choice,
  type DownloadRow
} from '../shared/page-downloads'
import { siteName, siteOf } from '../shared/site-permissions'
import { onIncognitoEnd } from './incognito-ids'
import { isId, isOneOf, speaksFor } from './pane-caller'

/**
 * Downloads from pages in the built-in browser. Each one used to stop the person with macOS's save window,
 * also when an agent's click started it.
 *
 * What the person starts goes to the Downloads folder at once, one file for one click. What they did not start (an agent's press, a
 * page on its own), and anything that can run programs, waits as a row in the pane for their yes. Until then
 * it is only in a folder of Superagent's, under a name that opens nothing, and it is deleted with a no.
 * The row is Superagent's own HTML: no page and no agent's tool can press it.
 *
 * "Save As…" from our own menu goes the same way, to the place the person picked. That pick belongs to the
 * page it was made on and to one download; it is over when the page goes elsewhere or after a minute.
 */

interface Pane {
  id: string
  window: BrowserWindow
  visible: boolean
}
interface Entry {
  row: DownloadRow
  /** Null: saved from the app's own window, which has no list. */
  pane: Pane | null
  /** Its tab is closed and it runs on: every tab left in that browser (browserOf) shows it. */
  left?: string
  /** The pane it was started in, also once that is gone: whose download it was. */
  madeIn: string
  item: DownloadItem
  /** Where the bytes are while it is not finished. */
  part: string
  /** Picked by the person, who also said yes to replacing what is there. */
  to?: string
  file?: string
  agreed: boolean
  finishing?: boolean
}

interface Wiring {
  /** The pane whose bar shows it. */
  paneOf: (wc: WebContents) => Pane | null
  /** The person's own press behind this, no agent near: which one, or null. */
  gestureOf: (pane: Pane, wc: WebContents) => string | null
}

type Shown = Pick<Entry, 'row' | 'pane' | 'left'>

let swept = false
/** Every tab there is, also one asleep. */
let openTabs: () => string[] = () => []
const entries = new Map<string, Entry>()
/** By pane: the line for what was not started. */
const refused = new Map<string, Shown & { pane: Pane }>()
const useGesture = createGestures()
const wirings = new WeakMap<Session, Wiring | null>()
const choices = new WeakMap<WebContents, Choice[]>()

/** "Save As…" from our own menu: this address, from this page, once, to the place the person just picked. */
export function saveTo(wc: WebContents, url: string, path: string): void {
  if (wc.isDestroyed()) return
  listen(wc.session)
  let mine = choices.get(wc)
  if (!mine) {
    choices.set(wc, (mine = []))
    wc.on('did-start-navigation', (d) => {
      if (d.isMainFrame && !d.isSameDocument) choices.get(wc)?.splice(0)
    })
  }
  mine.push({ url, path, until: Date.now() + CHOICE_MS })
  wc.downloadURL(url)
}

/** What was not started comes first: below a full list nobody would see it. */
const listOf = (paneId: string): Shown[] =>
  [...refused.values(), ...entries.values()].filter((e) => inList(e, paneId))

/** One tab's list: its own rows, and what tabs that were closed in its browser left behind. */
const inList = (e: Shown, paneId: string): boolean =>
  e.left === undefined ? e.pane?.id === paneId : e.left === browserOf(paneId)

function show({ pane, left }: Pick<Shown, 'pane' | 'left'>): void {
  if (!pane || pane.window.isDestroyed()) return
  for (const id of left === undefined ? [pane.id] : openTabs().filter((t) => browserOf(t) === left))
    pane.window.webContents.send(`browser:downloads:${id}`, listOf(id).map((e) => e.row))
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

/** True: written anew on another disk, where the mark may not have come along. */
function move(from: string, to: string): boolean {
  try {
    renameSync(from, to)
    return false
  } catch {
    // Downloads on another disk.
    copyFileSync(from, to)
    rmSync(from, { force: true })
    return true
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

/** Nothing is kept, and the person reads why. */
function fail(e: Entry, why?: string): void {
  rmSync(e.part, { force: true })
  e.row = { ...e.row, state: 'failed', why }
  if (!e.pane) {
    entries.delete(e.row.id)
    dialog.showErrorBox(`${e.row.name} was not saved`, why ?? 'The download stopped.')
  }
  show(e)
}

/** Finished and agreed to: under its own name in Downloads, or where the person picked. */
async function finish(e: Entry): Promise<void> {
  if (e.finishing) return
  e.finishing = true
  try {
    await markFromWeb(e.part)
  } catch {
    return fail(e, 'Not kept: it could not be marked as from the web, so macOS would not check it')
  }
  try {
    const dir = e.to ? dirname(e.to) : downloadsDir()
    const file = e.to ?? join(dir, freeName(e.row.name, (n) => existsSync(join(dir, n))))
    const again = move(e.part, file)
    e.file = file
    e.row = { ...e.row, name: basename(file), state: 'done' }
    if (again) await markFromWeb(file).catch(() => (e.row = { ...e.row, unmarked: true }))
  } catch {
    return fail(e, `It could not be saved in ${e.row.where ?? 'Downloads'}`)
  }
  if (!e.pane) {
    entries.delete(e.row.id)
    if (e.row.unmarked) dialog.showErrorBox(e.row.name, downloadLine(e.row))
  }
  show(e)
}

function forget(e: Entry): void {
  entries.delete(e.row.id)
  if (!e.file) rmSync(e.part, { force: true })
  show(e)
}

/** What a crash or a quit left behind. At the app's start; once, as downloads of this run may be going. */
export function sweepHeldDownloads(): void {
  if (!swept) rmSync(join(app.getPath('userData'), 'browser-downloads'), { recursive: true, force: true })
  swept = true
}

/** What the person already said yes to and is running finishes, as in any browser. */
const runsOn = (e: Entry): boolean => e.agreed && (e.row.state === 'going' || !!e.finishing) && !e.file

function throwAway(e: Entry): void {
  entries.delete(e.row.id)
  if (!e.file) rmSync(e.part, { force: true })
  if (e.item.getState() === 'progressing') e.item.cancel()
}

/**
 * A tab is closed, and what waited in it goes: nobody can answer it any more. What runs on moves to the
 * other tabs of its browser, where it can still be seen and stopped.
 */
export function closePaneDownloads(paneId: string): void {
  refused.delete(paneId)
  for (const e of [...entries.values()].filter((x) => x.left === undefined && x.pane?.id === paneId)) {
    if (!runsOn(e)) throwAway(e)
    else {
      e.left = browserOf(paneId)
      show(e)
    }
  }
}

/** No window or browser is left to show it in. */
function letGo(e: Entry): void {
  if (!runsOn(e)) return throwAway(e)
  e.pane = null
  e.left = undefined
}

/** A chat or a project is deleted: what its closed tabs left behind has no list any more. */
export function closeBrowserDownloads(id: string): void {
  for (const e of [...entries.values()]) if (e.left === id || e.left?.startsWith(id + '::')) letGo(e)
}

// What an incognito chat had not finished ends with it, agreed to or not, also what its closed tabs left running
// (an ordinary chat's runs on); what is already in Downloads, or on its way there, is the person's.
onIncognitoEnd((chatId) => {
  for (const id of [...refused.keys()]) if (id.includes(chatId)) refused.delete(id)
  for (const e of [...entries.values()]) {
    if (!e.madeIn.includes(chatId)) continue
    if (e.finishing) entries.delete(e.row.id)
    else throwAway(e)
  }
})

export function wireDownloads(ses: Session, wiring: Wiring): void {
  sweepHeldDownloads()
  listen(ses)
  wirings.set(ses, wiring)
}

function listen(ses: Session): void {
  if (wirings.has(ses)) return
  wirings.set(ses, null)
  ses.on('will-download', (event, item, wc) => {
    // A local PDF saved back to its own file (browser.ts).
    if (item.getSavePath()) return
    // Refused already, by the listener before this one (own-page.ts): no row for it.
    if (event.defaultPrevented) return
    const choice = takeChoice((wc && choices.get(wc)) ?? [], item.getURLChain()[0], Date.now())
    const wiring = wirings.get(ses)
    // Not ours to answer: the app's own window, and nobody picked a place.
    if (!choice && !wiring) return
    const pane = (wc && wiring?.paneOf(wc)) || null
    if (choice) return start(item, pane, wc, choice.path)
    if (!pane) return event.preventDefault()
    // A window that was closed took its panes along without a word.
    for (const e of [...entries.values()])
      if (e.pane?.window.isDestroyed()) {
        refused.delete(e.pane.id)
        letGo(e)
      }
    const byPerson = useGesture(wiring!.gestureOf(pane, wc))
    const here = (e: Entry): boolean => e.left === undefined && e.pane?.id === pane.id
    const open = [...entries.values()].filter((e) => e.pane)
    const mine = open.filter(here).map((e) => e.row)
    const others = open.filter((e) => !here(e)).map((e) => e.row)
    const why = noRoomFor(mine, others, byPerson)
    if (!why) return start(item, pane, wc, undefined, byPerson)
    event.preventDefault()
    const old = refused.get(pane.id)?.row
    refused.set(pane.id, { row: refusedRow(old, randomUUID(), safeName(item.getFilename()), siteWords(wc, item), why), pane })
    show({ pane })
  })
}

const siteWords = (wc: WebContents, item: DownloadItem): string => {
  const site = siteOf(wc.getURL()) ?? siteOf(item.getURL())
  return site ? siteName(site) : 'This page'
}

function start(item: DownloadItem, pane: Pane | null, wc: WebContents, to?: string, byPerson = true): void {
  const id = randomUUID()
  const name = to ? basename(to) : safeName(item.getFilename())
  const risky = isRisky(name)
  // They picked this file and its place in macOS's own window: that is the yes.
  const waits = !to && waitsForPerson(byPerson, risky)
  const part = join(holdDir(), `${id}.part`)
  item.setSavePath(part)
  const e: Entry = {
    row: {
      id,
      name,
      from: siteWords(wc, item),
      state: waits ? 'ask' : 'going',
      got: 0,
      total: item.getTotalBytes(),
      risky,
      ...(to ? { where: basename(dirname(to)) || dirname(to) } : {})
    },
    pane,
    madeIn: pane?.id ?? '',
    item,
    part,
    to,
    agreed: !waits
  }
  entries.set(id, e)
  const over = [...entries.values()].filter(
    (x) => pane && inList(x, pane.id) && (x.row.state === 'done' || x.row.state === 'failed')
  )
  for (const old of over.slice(0, Math.max(0, over.length - MAX_FINISHED))) forget(old)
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
    show(e)
  })
  item.once('done', (_ev, state) => {
    if (!entries.has(id)) return rmSync(part, { force: true })
    e.row = { ...e.row, got: item.getReceivedBytes() }
    // Quitting, or the app's own window: nobody needs a message about what was stopped on purpose.
    if (state === 'cancelled' && !e.pane) return forget(e)
    if (state !== 'completed') return fail(e)
    // A small file can be whole before the pause took hold: it still waits.
    if (e.agreed) void finish(e)
    show(e)
  })
  show(e)
}

const ACTS = ['keep', 'pause', 'resume', 'cancel', 'open', 'show', 'hide'] as const
export type DownloadAct = (typeof ACTS)[number]

export function registerPageDownloadsIpc(tabs: () => string[] = () => []): void {
  openTabs = tabs
  ipcMain.handle('browser:downloads-now', (ev, paneId: unknown): DownloadRow[] =>
    isId(paneId)
      ? listOf(paneId)
          .filter((e) => speaksFor(ev, e.pane?.window))
          .map((e) => e.row)
      : []
  )
  ipcMain.handle('browser:download-act', async (ev, id: unknown, act: unknown): Promise<boolean> => {
    const line = isId(id) && [...refused.values()].find((r) => r.row.id === id)
    if (line) {
      if (act !== 'hide' || !speaksFor(ev, line.pane.window)) return false
      refused.delete(line.pane.id)
      show(line)
      return true
    }
    const e = isId(id) ? entries.get(id) : undefined
    if (!e?.pane || !speaksFor(ev, e.pane.window) || !isOneOf(ACTS, act)) return false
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
        // Never a program, nor what macOS would not check: those are only shown in Finder.
        if (row.state !== 'done' || !e.file || row.risky || row.unmarked) return false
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
    show(e)
    return true
  })
}
