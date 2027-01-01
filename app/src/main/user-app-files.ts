import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, extname, join, sep } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { APP_LIMITS, APP_SCHEME, isAppId } from '../shared/user-apps'
import { FROM_AGENT } from '../shared/app-catalog'
import { EMPTY_BYTES, entryBytes, goodKey } from '../shared/user-app-data'

/**
 * An app's folder, and the only ways in. No Electron here, so the tests run it on real folders.
 *
 *   apps/<id>/files/     what its agent writes and its page is served (and nothing else is)
 *   apps/<id>/data.json  what the page keeps for the person: never served, never undone
 *   apps/<id>/history/   earlier versions of files/, for Undo
 *
 * `files/` is the agent's working folder, so data and history sit outside it.
 */
export interface AppPaths {
  dir: string
  files: string
  data: string
  history: string
}
/**
 * An id is also the host of its page's address, and a host of digits alone is read as an IP address: `sa-app://907182622736/`
 * is refused as invalid, and that app's page never opened (one new app in 280). So there is always a letter in it.
 */
export function newAppId(random = (): string => randomBytes(6).toString('hex')): string {
  let id = random()
  while (!/[a-z]/.test(id)) id = random()
  return id
}
export function appPaths(root: string, id: string): AppPaths {
  if (!isAppId(id)) throw new Error('Not an app')
  const dir = join(root, id)
  return { dir, files: join(dir, 'files'), data: join(dir, 'data.json'), history: join(dir, 'history') }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav'
}

/**
 * The page may run what is in its own folder and nothing else: no other address to load from, send
 * to, frame or submit to. Inline script and style are allowed because an app is usually one file,
 * and its own script can already do everything the page can.
 */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  // The page itself is sandboxed, like any frame it makes: a sandboxed frame in a page that is not
  // gets a process of its own, out of reach of what user-app-lock.ts takes away (name look-ups).
  'sandbox allow-scripts allow-forms'
].join('; ')

/**
 * For an app that uses the Mac (user-app-mac.ts): only scripts that are files of its own. What a
 * helper read (a file's name, a line of an invoice) may hold anything, and as HTML it stays text.
 */
export const APP_CSP_STRICT = APP_CSP.replace("script-src 'self' 'unsafe-inline'", "script-src 'self'; script-src-attr 'none'")

export const appHeaders = (type: string, strict = false): Record<string, string> => ({
  'content-type': type,
  'content-security-policy': strict ? APP_CSP_STRICT : APP_CSP,
  'x-content-type-options': 'nosniff',
  // A sandboxed page has no origin, so its own files are "another site's" to it: fetch, modules, fonts.
  // Nobody else can ask: the address is answered in this app's session only.
  'access-control-allow-origin': 'null',
  'x-dns-prefetch-control': 'off',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy':
    'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), bluetooth=(), clipboard-read=(), payment=()'
})

/** How many of its style files a page may name to main, and how long an address may be. */
export const STYLE_ADDRESSES = { count: 50, chars: 2000 } as const
/** Those a page named, which is not to be trusted: few, short, and each file once whatever stands after `?`. */
export function styleAddresses(said: unknown): string[] {
  if (!Array.isArray(said)) return []
  const short = said
    .slice(0, STYLE_ADDRESSES.count)
    .filter((u): u is string => typeof u === 'string' && u.length < STYLE_ADDRESSES.chars)
  return [...new Set(short.map((u) => u.split(/[?#]/, 1)[0]))]
}

export type Served =
  | { ok: true; body: Buffer; type: string }
  | { ok: false; status: 403 | 404 | 413; why: string }

/**
 * The file an address asks for, only when it really is a plain file inside this app's folder.
 * The address is checked, then the place on disk it leads to after every link is followed: a link
 * inside the folder that points out of it is refused like a `..` is.
 */
export function readAppFile(filesDir: string, appId: string, url: string): Served {
  const no = (status: 403 | 404 | 413, why: string): Served => ({ ok: false, status, why })
  let path: string
  try {
    const u = new URL(url)
    if (u.protocol !== `${APP_SCHEME}:` || u.host !== appId || u.username || u.password)
      return no(403, 'another app')
    path = decodeURIComponent(u.pathname)
  } catch {
    return no(403, 'bad address')
  }
  const parts = path.split('/').filter(Boolean)
  if (/[\\\0]/.test(path) || parts.some((p) => p.startsWith('.'))) return no(403, 'outside')
  if (!parts.length) parts.push('index.html')
  let real: string
  try {
    const root = realpathSync(filesDir)
    real = realpathSync(join(root, ...parts))
    if (!real.startsWith(root + sep)) return no(403, 'outside')
  } catch {
    return no(404, 'missing')
  }
  let fd: number
  try {
    // Never through a link swapped in after the check, and never stuck on a pipe.
    fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch {
    return no(404, 'missing')
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) return no(404, 'not a file')
    if (st.size > APP_LIMITS.fileBytes) return no(413, 'too big')
    const body = Buffer.alloc(st.size)
    let at = 0
    while (at < st.size) {
      const n = readSync(fd, body, at, st.size - at, at)
      if (!n) break
      at += n
    }
    return {
      ok: true,
      body: body.subarray(0, at),
      type: TYPES[extname(real).toLowerCase()] ?? 'application/octet-stream'
    }
  } finally {
    closeSync(fd)
  }
}

/** Every plain file under files/ (links and hidden files left out), and what they weigh. */
export function listSource(filesDir: string): { files: string[]; bytes: number; over: boolean } {
  const files: string[] = []
  let bytes = 0
  let over = false
  const walk = (rel: string, depth: number): void => {
    if (over) return
    let names: string[]
    try {
      names = readdirSync(join(filesDir, rel)).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith('.')) continue
      const r = rel ? `${rel}/${name}` : name
      const st = lstatSync(join(filesDir, r), { throwIfNoEntry: false })
      if (!st) continue
      if (st.isDirectory()) {
        if (depth < 8) walk(r, depth + 1)
        else over = true
      } else if (st.isFile()) {
        files.push(r)
        bytes += st.size
      }
      if (files.length > APP_LIMITS.sourceFiles || bytes > APP_LIMITS.sourceBytes) {
        over = true
        return
      }
    }
  }
  walk('', 0)
  return { files, bytes, over }
}

/** At most `max` bytes, by what is really read: a file that grows meanwhile does not get past it. */
export function readBounded(fd: number, max: number): Buffer | null {
  const parts: Buffer[] = []
  let size = 0
  for (;;) {
    const part = Buffer.alloc(Math.min(64 * 1024, max + 1 - size))
    const n = readSync(fd, part, 0, part.length, null)
    if (!n) return Buffer.concat(parts, size)
    size += n
    if (size > max) return null
    parts.push(part.subarray(0, n))
  }
}

/** macOS: a link anywhere in the path, not only at its end, fails the open. Not in Node's constants. */
export const O_NOFOLLOW_ANY = 0x20000000

/**
 * One listed file for a package that leaves this Mac: its own bytes, or a refusal. The list is made
 * before the read, so by then the file, or a folder above it, may have been swapped for a link to
 * something of the person's. macOS refuses that in the open itself; elsewhere the opened file must
 * be the one at the plain path, before and after. A second name (hard link) for a file is refused too.
 */
export function readSourceFile(
  filesDir: string,
  rel: string,
  max: number
): { ok: true; body: Buffer } | { ok: false; why: 'big' | 'unsafe' } {
  const unsafe = { ok: false, why: 'unsafe' } as const
  const parts = rel.split('/')
  if (parts.some((x) => !x || x === '..' || x === '.' || /[\\\0]/.test(x))) return unsafe
  let fd: number | undefined
  try {
    const app = dirname(filesDir)
    // The person may keep their Library behind a link; nothing from the app's own folder down may be one.
    const steps = [realpathSync(dirname(app))]
    for (const x of [basename(app), basename(filesDir), ...parts]) steps.push(join(steps.at(-1)!, x))
    const path = steps.at(-1)!
    const chain = (): string =>
      steps
        .slice(1)
        .map((s) => {
          const st = lstatSync(s, { bigint: true })
          if (st.isSymbolicLink()) throw new Error('a link')
          return `${st.dev}:${st.ino}`
        })
        .join('/')
    const before = chain()
    fd = openSync(
      path,
      constants.O_RDONLY |
        (constants.O_NONBLOCK ?? 0) |
        (process.platform === 'darwin' ? O_NOFOLLOW_ANY : (constants.O_NOFOLLOW ?? 0))
    )
    const st = fstatSync(fd, { bigint: true })
    if (!st.isFile() || st.nlink > 1n) return unsafe
    if (process.platform === 'linux' && readlinkSync(`/proc/self/fd/${fd}`) !== path) return unsafe
    if (before !== chain() || !before.endsWith(`/${st.dev}:${st.ino}`)) return unsafe
    const body = readBounded(fd, max)
    return body ? { ok: true, body } : { ok: false, why: 'big' }
  } catch {
    return unsafe
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/* ---------- Undo: whole versions of files/ ---------- */

/** What makes the app: not what its agent handed in, which waits for the page and is no change to it. */
const own = (dir: string): string[] => listSource(dir).files.filter((f) => f !== FROM_AGENT)

export function fingerprint(dir: string): string {
  const h = createHash('sha256')
  for (const f of own(dir)) {
    h.update(f).update('\0')
    try {
      h.update(readFileSync(join(dir, f)))
    } catch {
      h.update('gone')
    }
    h.update('\0')
  }
  return h.digest('hex')
}

export function versionsOf(p: AppPaths): number[] {
  try {
    return readdirSync(p.history)
      .filter((n) => /^\d+$/.test(n))
      .map(Number)
      .sort((a, b) => a - b)
  } catch {
    return []
  }
}

/** Only plain files are copied, so a link can neither enter a version nor come back from one. */
function copySource(from: string, to: string): void {
  mkdirSync(to, { recursive: true })
  for (const f of own(from)) {
    const dest = join(to, f)
    mkdirSync(join(dest, '..'), { recursive: true })
    cpSync(join(from, f), dest, { dereference: false, mode: constants.COPYFILE_FICLONE })
  }
}

/**
 * Keep the app as it is now, if it differs from the newest version kept. Called when a turn of its
 * agent starts and ends, so "Undo last change" is one whole change the person asked for, however
 * many edits it took. Nothing to keep (no page yet) or too big: not kept.
 */
export function keepVersion(p: AppPaths): boolean {
  const { files, over } = listSource(p.files)
  if (!files.includes('index.html') || over) return false
  const all = versionsOf(p)
  const last = all.at(-1)
  if (last !== undefined && fingerprint(join(p.history, String(last))) === fingerprint(p.files))
    return false
  const n = (last ?? 0) + 1
  const tmp = join(p.history, `.new-${process.pid}`)
  rmSync(tmp, { recursive: true, force: true })
  copySource(p.files, tmp)
  renameSync(tmp, join(p.history, String(n)))
  for (const old of [...all, n].slice(0, -APP_LIMITS.versions - 1))
    rmSync(join(p.history, String(old)), { recursive: true, force: true })
  return true
}

/** How many times Undo can go back from here. */
export function undoSteps(p: AppPaths): number {
  const all = versionsOf(p)
  if (!all.length) return 0
  const last = join(p.history, String(all.at(-1)))
  return fingerprint(last) === fingerprint(p.files) ? all.length - 1 : all.length
}

/** Put the version before this one back. What the app keeps for the person is not touched. */
export function undoVersion(p: AppPaths): boolean {
  if (undoSteps(p) < 1) return false
  const all = versionsOf(p)
  const newest = String(all.at(-1))
  // Edits since the newest version was kept (a turn was cut): those are the change to undo.
  const same = fingerprint(join(p.history, newest)) === fingerprint(p.files)
  const target = same ? String(all.at(-2)) : newest
  // The folder itself stays (its agent works in it); only what is inside is swapped.
  const next = join(p.dir, `.undo-${process.pid}`)
  rmSync(next, { recursive: true, force: true })
  copySource(join(p.history, target), next)
  for (const name of readdirSync(p.files)) {
    if (!name.startsWith('.') && name !== FROM_AGENT) rmSync(join(p.files, name), { recursive: true, force: true })
  }
  for (const name of readdirSync(next)) renameSync(join(next, name), join(p.files, name))
  rmSync(next, { recursive: true, force: true })
  if (same) rmSync(join(p.history, newest), { recursive: true, force: true })
  return true
}

/* ---------- What the app keeps ---------- */

export type AppData = Record<string, string>

export function dataBytes(d: AppData): number {
  let n = EMPTY_BYTES
  for (const [k, v] of Object.entries(d)) n += entryBytes(k, v)
  return n
}

/** Values are JSON text, kept as text: nothing here reads what an app stored. */
export function readData(p: AppPaths): AppData {
  const out: AppData = Object.create(null)
  if (!existsSync(p.data)) return out
  try {
    const raw = JSON.parse(readFileSync(p.data, 'utf8')) as Record<string, unknown>
    for (const [k, v] of Object.entries(raw)) if (goodKey(k) && typeof v === 'string') out[k] = v
  } catch {
    // Unreadable: kept aside, never written over.
    try {
      renameSync(p.data, `${p.data}.unreadable-${Date.now()}`)
    } catch {
      // nothing more to do
    }
  }
  return out
}

/** The changes a page sent, checked again here: the page's own limits are only a courtesy. */
export function applyData(
  data: AppData,
  changes: unknown
): { ok: true; data: AppData } | { ok: false; why: string } {
  if (!Array.isArray(changes)) return { ok: false, why: 'bad change' }
  const next: AppData = Object.assign(Object.create(null) as AppData, data)
  for (const c of changes) {
    if (!Array.isArray(c) || typeof c[0] !== 'string' || !goodKey(c[0]))
      return { ok: false, why: 'bad key' }
    if (c[1] === null) delete next[c[0]]
    else if (typeof c[1] === 'string') next[c[0]] = c[1]
    else return { ok: false, why: 'bad value' }
  }
  if (Object.keys(next).length > APP_LIMITS.dataKeys || dataBytes(next) > APP_LIMITS.dataBytes)
    return { ok: false, why: 'full' }
  return { ok: true, data: next }
}

export function writeData(p: AppPaths, data: AppData): void {
  // A deleted app's folder is not made again by a late write.
  if (!existsSync(p.dir)) return
  const tmp = `${p.data}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 })
    renameSync(tmp, p.data)
  } catch (e) {
    // Half a file on a full disk would only keep it full.
    rmSync(tmp, { force: true })
    throw e
  }
}
