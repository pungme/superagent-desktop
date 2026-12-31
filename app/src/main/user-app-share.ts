import { randomUUID } from 'node:crypto'
import { app, dialog, type BrowserWindow } from 'electron'
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { staysHome, WITH_AGENT, WITHOUT_AGENT } from '../shared/app-catalog'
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
import { APP_LIMITS, type UserApp } from '../shared/user-apps'
import {
  fingerprint,
  keepVersion,
  listSource,
  readBounded,
  readData,
  readSourceFile
} from './user-app-files'
import { flushAllAppData } from './user-app-view'
import { createUserApp, openUserApp, pathsOf, tellApps, userApp } from './user-apps'

/**
 * Sending an app to one person, and opening one somebody sent. Only the app's own files go: never
 * what it saved for the person, its chat or its earlier versions. What is written INTO those files
 * goes with them, whatever the search finds.
 */
/** Our pages say what to ask the agent for (catalog/shared.js); a copy that leaves does not. */
function withoutAgent(page: Uint8Array): Uint8Array {
  const text = Buffer.from(page).toString('utf8')
  return text.includes(WITH_AGENT) ? Buffer.from(text.replace(WITH_AGENT, WITHOUT_AGENT)) : page
}

function sources(
  id: string
): { files: Record<string, Uint8Array>; skipped: string[] } | { why: string } {
  const dir = pathsOf(id).files
  const big = { why: 'This agent is too big to send: it can be 5 MB in all, and 2 MB for one file.' }
  const list = listSource(dir)
  if (list.over) return big
  const files: Record<string, Uint8Array> = {}
  const skipped: string[] = []
  // Counted by what was read, not by what the list said a moment ago.
  let left: number = APP_LIMITS.sourceBytes
  for (const f of list.files) {
    // What an agent handed in or worked out is the person's material, not the app.
    if (staysHome(f)) continue
    if (!goodAppPath(f)) {
      skipped.push(f)
      continue
    }
    const r = readSourceFile(dir, f, Math.min(APP_LIMITS.fileBytes, left))
    if (!r.ok)
      return r.why === 'big'
        ? big
        : { why: `Nothing was sent: “${f}” changed while it was read, or is a link to another file.` }
    // Its next agent has no way to fill it, so the page must not say so.
    files[f] = f === 'index.html' ? withoutAgent(r.body) : r.body
    left -= r.body.length
  }
  return { files, skipped }
}

export interface ShareCheck {
  name: string
  files: string[]
  bytes: number
  skipped: string[]
  /** It uses this Mac: for the other person that part does not work. */
  needsMac: boolean
  /** Files that can hold rows of things: the person is told to look. */
  dataFiles: string[]
  findings: Finding[]
}

/** The check, and the very bytes it looked at. */
function examine(
  id: string
): { check: ShareCheck; files: Record<string, Uint8Array> } | { why: string } {
  const a = userApp(id)
  if (!a) return { why: 'That agent is gone.' }
  const got = sources(id)
  if ('why' in got) return got
  const { files, skipped } = got
  if (!files['index.html']) return { why: 'There is nothing to send yet: the agent has no page.' }
  flushAllAppData()
  return {
    files,
    check: {
      name: a.name,
      files: Object.keys(files),
      bytes: Object.values(files).reduce((n, b) => n + b.length, 0),
      skipped,
      needsMac: !!a.mac && !a.mac.problem && a.mac.helpers > 0,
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
  if (!a || 'why' in seen) return { why: 'why' in seen ? seen.why : 'That agent is gone.' }
  const { check, files } = seen
  // Looked at again here: the page may have changed since the window showed it.
  if (check.findings.some((f) => !o.seen?.includes(f.what + f.example)))
    return { findings: check.findings }
  const name = o.name.trim() || a.name
  const safe =
    name
      .replace(/[/\\:.]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Agent'
  const options: Electron.SaveDialogOptions = {
    title: 'Save the agent as a file',
    defaultPath: join(app.getPath('downloads'), `${safe}.${APP_FILE_EXT}`),
    filters: [{ name: 'Superagent agent', extensions: [APP_FILE_EXT] }]
  }
  const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (r.canceled || !r.filePath) return { cancelled: true }
  // Beside it first, then in its place: a full disk leaves no half file under its name.
  const part = join(dirname(r.filePath), `.${randomUUID()}.part`)
  try {
    writeFileSync(part, packApp({ name, line: o.line, icon: a.icon, color: a.color, files }), {
      flag: 'wx'
    })
    renameSync(part, r.filePath)
  } catch {
    rmSync(part, { force: true })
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
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    if (!fstatSync(fd).isFile()) return { why: 'The file could not be read.' }
    const body = readBounded(fd, APP_FILE_MAX)
    if (!body) return { why: 'This file is too big to be an agent.' }
    text = body.toString('utf8')
  } catch {
    return { why: 'The file could not be read.' }
  } finally {
    if (fd !== undefined) closeSync(fd)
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
    title: 'Open an agent somebody sent you',
    properties: ['openFile'],
    filters: [{ name: 'Superagent agent', extensions: [APP_FILE_EXT] }]
  }
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return r.canceled || !r.filePaths[0] ? null : readShareFile(r.filePaths[0])
}

const STAGED = '.incoming-'
const appsRoot = (): string => join(app.getPath('userData'), 'apps')

/** Unpacked beside the apps, whole or not at all, and only then an app. */
function install(
  p: { name: string; icon?: string; color?: string; files: Record<string, Uint8Array> },
  origin: 'made' | 'received'
): UserApp {
  mkdirSync(appsRoot(), { recursive: true })
  const dir = mkdtempSync(join(appsRoot(), STAGED))
  try {
    for (const [path, bytes] of Object.entries(p.files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), bytes, { flag: 'wx' })
    }
    const { files, bytes } = listSource(dir)
    const sent = Object.values(p.files)
    if (files.length !== sent.length || bytes !== sent.reduce((n, b) => n + b.length, 0))
      throw new Error('not everything was written')
    const { name, icon, color } = p
    const made = createUserApp({ name, icon, color }, { dir, origin, sourceHash: fingerprint(dir) })
    try {
      keepVersion(pathsOf(made.id))
    } catch (e) {
      console.error('[user-apps] no first version kept', made.id, e) // it works, without that Undo step
    }
    return made
  } finally {
    rmSync(dir, { recursive: true, force: true }) // gone already when it became the app
  }
}

/** What a crash in the middle of an unpacking left behind. */
export function sweepStaged(): void {
  try {
    for (const n of readdirSync(appsRoot()))
      if (n.startsWith(STAGED)) rmSync(join(appsRoot(), n), { recursive: true, force: true })
  } catch {
    // no apps yet
  }
}

/** Throws when it could not be added: then nothing of it is there, and the same token works again. */
export function addReceived(token: string): { id: string } | null {
  const p = waiting.get(token)
  if (!p) return null
  const { id } = install(p, 'received')
  waiting.delete(token)
  tellApps()
  openUserApp(id)
  return { id }
}

export function cancelReceived(token: string): void {
  waiting.delete(token)
}

const CLEAN_BRIEF = `This is a copy of one of my agents that I want to send to someone else. Take everything that is mine out of its files: names, amounts, dates, addresses, account numbers, keys, and any list of my own things written into the code or into data files. It must start empty and still work, asking for what it needs. Keep what it does and how it looks. When you are done, say in a few lines what you took out, and anything you were not sure about.`

/** A second app with the same pages and none of the entries, for its agent to take the person's data out of. */
export async function shareCopy(
  id: string
): Promise<{ id: string; error?: string } | { why: string } | null> {
  const a = userApp(id)
  if (!a) return null
  const got = sources(id)
  if ('why' in got) return got
  const made = install(
    { name: `${a.name} to share`, icon: a.icon, color: a.color, files: got.files },
    a.origin === 'received' ? 'received' : 'made'
  )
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
