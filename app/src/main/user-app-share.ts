import { randomUUID } from 'node:crypto'
import { app, dialog, type BrowserWindow } from 'electron'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  APP_FILE_EXT,
  APP_FILE_MAX,
  goodAppPath,
  packApp,
  privateFindings,
  readPackage,
  type AppPackage,
  type Finding
} from '../shared/user-app-package'
import { fingerprint, keepVersion, listSource, readData } from './user-app-files'
import { flushAllAppData } from './user-app-view'
import { setAppRow } from './user-apps-store'
import { createUserApp, openUserApp, pathsOf, tellApps, userApp } from './user-apps'
import { getDb } from './store'

/**
 * Sending an app to one person, and opening one somebody sent. Only the app's own pages go: never
 * what was typed into it, its chat or its earlier versions.
 */
function sources(id: string): { files: Record<string, Uint8Array>; skipped: string[] } {
  const dir = pathsOf(id).files
  const files: Record<string, Uint8Array> = {}
  const skipped: string[] = []
  for (const f of listSource(dir).files) {
    if (goodAppPath(f)) files[f] = readFileSync(join(dir, f))
    else skipped.push(f)
  }
  return { files, skipped }
}

export interface ShareCheck {
  name: string
  files: number
  bytes: number
  skipped: string[]
  /** Files that can hold rows of things: the person is told to look. */
  dataFiles: string[]
  findings: Finding[]
}

/** The check, and the very bytes it looked at. */
function examine(
  id: string
): { check: ShareCheck; files: Record<string, Uint8Array> } | { why: string } {
  const a = userApp(id)
  if (!a) return { why: 'That app is gone.' }
  if (listSource(pathsOf(id).files).over)
    return { why: 'This app is too big to send: it can be 5 MB in all.' }
  const { files, skipped } = sources(id)
  if (!files['index.html']) return { why: 'There is nothing to send yet: the app has no page.' }
  flushAllAppData()
  return {
    files,
    check: {
      name: a.name,
      files: Object.keys(files).length,
      bytes: Object.values(files).reduce((n, b) => n + b.length, 0),
      skipped,
      dataFiles: Object.keys(files).filter((f) => /\.(json|csv|txt)$/i.test(f)),
      findings: privateFindings(files, readData(pathsOf(id)))
    }
  }
}

export function checkShare(id: string): ShareCheck | { why: string } {
  const r = examine(id)
  return 'why' in r ? r : r.check
}

export type Saved =
  { saved: string } | { cancelled: true } | { why: string } | { findings: Finding[] }

export async function saveShare(
  win: BrowserWindow | null,
  id: string,
  o: { name: string; line: string; seen?: string[] }
): Promise<Saved> {
  const a = userApp(id)
  const seen = examine(id)
  if (!a || 'why' in seen) return { why: 'why' in seen ? seen.why : 'That app is gone.' }
  const { check, files } = seen
  // Looked at again here: the page may have changed since the window showed it.
  if (check.findings.some((f) => !o.seen?.includes(f.what + f.example)))
    return { findings: check.findings }
  const name = o.name.trim() || a.name
  const safe =
    name
      .replace(/[/\\:.]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'App'
  const options: Electron.SaveDialogOptions = {
    title: 'Save the app as a file',
    defaultPath: join(app.getPath('downloads'), `${safe}.${APP_FILE_EXT}`),
    filters: [{ name: 'Superagent app', extensions: [APP_FILE_EXT] }]
  }
  const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (r.canceled || !r.filePath) return { cancelled: true }
  try {
    writeFileSync(r.filePath, packApp({ name, line: o.line, icon: a.icon, color: a.color, files }))
  } catch {
    return { why: 'The file could not be written there.' }
  }
  return { saved: r.filePath }
}

/* ---------- a file somebody sent ---------- */

/** Read and checked, waiting for the person's Add. Nothing of it is run or written before that. */
const waiting = new Map<string, AppPackage>()

export interface Received {
  token: string
  name: string
  line: string
  icon: AppPackage['icon']
  color: AppPackage['color']
  files: number
  bytes: number
}
export type Opened = Received | { why: string } | null

export function readShareFile(path: string): Opened {
  let text: string
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > APP_FILE_MAX) return { why: 'This file is too big to be an app.' }
    text = readFileSync(path, 'utf8')
  } catch {
    return { why: 'The file could not be read.' }
  }
  const r = readPackage(text)
  if (!r.ok) return { why: r.why }
  const token = randomUUID()
  waiting.clear()
  waiting.set(token, r.app)
  const { name, line, icon, color, files } = r.app
  return {
    token,
    name,
    line,
    icon,
    color,
    files: Object.keys(files).length,
    bytes: Object.values(files).reduce((n, b) => n + b.length, 0)
  }
}

export async function chooseShareFile(win: BrowserWindow | null): Promise<Opened> {
  const options: Electron.OpenDialogOptions = {
    title: 'Open an app somebody sent you',
    properties: ['openFile'],
    filters: [{ name: 'Superagent app', extensions: [APP_FILE_EXT] }]
  }
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return r.canceled || !r.filePaths[0] ? null : readShareFile(r.filePaths[0])
}

function write(id: string, files: Record<string, Uint8Array>): void {
  const root = pathsOf(id).files
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), bytes, { flag: 'wx' })
  }
}

export function addReceived(token: string): { id: string } | null {
  const p = waiting.get(token)
  if (!p) return null
  waiting.delete(token)
  const { id } = createUserApp(p)
  // Marked before a file lands, and before its chat can start an agent.
  setAppRow(getDb(), id, { origin: 'received' })
  write(id, p.files)
  keepVersion(pathsOf(id))
  setAppRow(getDb(), id, { sourceHash: fingerprint(pathsOf(id).files) })
  tellApps()
  openUserApp(id)
  return { id }
}

export function cancelReceived(token: string): void {
  waiting.delete(token)
}

const CLEAN_BRIEF = `This is a copy of one of my apps that I want to send to someone else. Take everything that is mine out of its files: names, amounts, dates, addresses, account numbers, keys, and any list of my own things written into the code or into data files. It must start empty and still work, asking for what it needs. Keep what it does and how it looks. When you are done, say in a few lines what you took out, and anything you were not sure about.`

/** A second app with the same pages and none of the entries, for its agent to take the person's data out of. */
export async function shareCopy(id: string): Promise<{ id: string; error?: string } | null> {
  const a = userApp(id)
  if (!a) return null
  const made = createUserApp({ name: `${a.name} to share`, icon: a.icon, color: a.color })
  if (a.origin === 'received') setAppRow(getDb(), made.id, { origin: 'received' })
  write(made.id, sources(id).files)
  keepVersion(pathsOf(made.id))
  tellApps()
  openUserApp(made.id)
  const { askFromDot } = await import('./companion/rpc')
  const sent = await askFromDot(made.chatId, CLEAN_BRIEF)
  return sent.ok ? { id: made.id } : { id: made.id, error: sent.error }
}

/* ---------- a double click in Finder ---------- */

const queue: string[] = []
let show: (() => void) | null = null
/** Before the app is ready: macOS asks for the file very early. */
export function catchAppFiles(): void {
  app.on('open-file', (e, path) => {
    if (!path.toLowerCase().endsWith(`.${APP_FILE_EXT}`)) return
    e.preventDefault()
    queue.push(path)
    show?.()
  })
}
export function onAppFile(cb: () => void): void {
  show = cb
}
export function takeAppFile(): Opened {
  const path = queue.pop()
  queue.length = 0
  return path ? readShareFile(path) : null
}
