import { createHash } from 'crypto'
import { closeSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'fs'
import { readdir, rm } from 'fs/promises'
import { join, relative, sep } from 'path'
import { buildFolder, heldBy } from '../shared/held-folders'
import { recentTouch } from './disk-sweep-leftovers'

/**
 * Large caches of other apps: found, and deleted only when the person says so (2026-12-24: one app's cache had
 * grown to 45 GB with nobody noticing). Superagent cannot know what is in them, so nothing here is ever called
 * by a sweep. No Electron: sizes and open files come in as text, so tests run it on made-up folders.
 */
export interface BigCache {
  id: string
  path: string
  /** Where it was found; it must still be inside this when it is deleted. */
  root: string
  app: string
  /** "Supercut: motion" */
  title: string
  bytes: number
  /** Last change seen near its top, ms. */
  touchedAt: number
  /** Its maker marked it as a cache (CACHEDIR.TAG). */
  tagged: boolean
}

export const BIG_CACHE_BYTES = 1024 ** 3
/** Written to this recently: something is using it. */
export const CACHE_BUSY_MS = 10 * 60_000
const TAG = 'Signature: 8a477f597d28d172789f06886806bc55'

/** Folders whose direct subfolders are caches by their place. */
export function cacheRoots(home: string): string[] {
  return [
    join(home, 'Library', 'Caches'),
    join(home, '.cache'),
    join(home, '.gradle'),
    join(home, '.npm')
  ]
}

/** Not other apps' caches: macOS's own (and unreadable), and Superagent's, which has its own rules. */
const SKIP = /^(com\.apple\.|CloudKit$|FamilyCircle$|GeoServices$|SuperAgent$|superagent-updater$|\.)/i
/** In ~/.gradle and ~/.npm only these are caches; the rest is settings and logs. */
const ONLY: Record<string, RegExp> = { '.gradle': /^caches$/, '.npm': /^(_cacache|_npx)$/ }

const NAMES: Record<string, string> = {
  'ms-playwright': 'Playwright browsers',
  'org.swift.swiftpm': 'Swift packages',
  _cacache: 'npm packages',
  _npx: 'npx packages',
  caches: 'Gradle',
  BraveSoftware: 'Brave'
}

export const cacheId = (path: string): string =>
  createHash('sha256').update(path).digest('hex').slice(0, 16)

/** The maker's mark (bford.info/cachedir): this folder's contents can be made again. */
export function isTagged(dir: string): boolean {
  let fd: number | null = null
  try {
    const p = join(dir, 'CACHEDIR.TAG')
    if (!lstatSync(p).isFile()) return false
    fd = openSync(p, 'r')
    const b = Buffer.alloc(TAG.length)
    readSync(fd, b, 0, TAG.length, 0)
    return b.toString('utf8') === TAG
  } catch {
    return false
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** `du -xk -d 2 <root>` → path → bytes. */
export function parseDu(text: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\t(.+)$/.exec(l)
    if (m) out.set(m[2], Number(m[1]) * 1024)
  }
  return out
}

/**
 * The large caches under one root. An app's cache with one or more large folders in it is listed by those
 * folders ("Supercut: motion"), so a click deletes the part that grew and not the rest.
 */
export function cachesIn(root: string, sizes: Map<string, number>, min = BIG_CACHE_BYTES): BigCache[] {
  const out: BigCache[] = []
  const only = ONLY[root.slice(root.lastIndexOf(sep) + 1)]
  const add = (path: string, app: string, sub?: string): void => {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return
    out.push({
      id: cacheId(path),
      path,
      root,
      app,
      title: sub ? `${app}: ${sub}` : app,
      bytes: sizes.get(path) ?? 0,
      touchedAt: recentTouch(path, 2, 1000),
      tagged: isTagged(path)
    })
  }
  for (const [path, bytes] of sizes) {
    const rel = relative(root, path)
    if (!rel || rel.startsWith('..') || rel.includes(sep)) continue
    if (bytes < min || SKIP.test(rel) || (only && !only.test(rel))) continue
    const app = NAMES[rel] ?? rel
    const parts = [...sizes].filter(([p, b]) => p.startsWith(path + sep) && b >= min)
    if (parts.length && !only) for (const [p] of parts) add(p, app, p.slice(path.length + 1))
    else add(path, app)
  }
  return out
}

/** Build folders (by their name) their maker marked as a cache inside a project, at most `depth` down. Never through a link. */
export async function taggedIn(project: string, depth = 5, maxDirs = 8000): Promise<string[]> {
  const out: string[] = []
  let seen = 0
  const walk = async (dir: string, left: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    if (dir !== project && buildFolder(dir) && entries.some((e) => e.name === 'CACHEDIR.TAG' && e.isFile()) && isTagged(dir)) {
      out.push(dir)
      return
    }
    for (const e of entries) {
      if (++seen > maxDirs) return
      if (!e.isDirectory() || e.isSymbolicLink() || e.name === '.git' || e.name === 'node_modules') continue
      if (left > 1) await walk(join(dir, e.name), left - 1)
    }
  }
  await walk(project, depth)
  return out
}

/** Characters lsof does not print (a joined emoji, U+200B, one newer than its tables) come as "\xe2\x80\x8b": read back. */
const unescaped = (lsof: string): string =>
  lsof.replace(/(?:\\x[0-9a-f]{2})+/g, (m) => Buffer.from(m.replaceAll('\\x', ''), 'hex').toString('utf8'))

/** Programs with a file open under `path`, from `lsof -nP -Fcn` (their names, once each). */
export function openUnder(name: string, lsof: string): string[] {
  const out = new Set<string>()
  let cmd = ''
  // A name typed with a composed or a decomposed "é" is the same folder.
  const path = name.normalize('NFC')
  for (const l of unescaped(lsof).normalize('NFC').split('\n')) {
    if (l.startsWith('c')) cmd = l.slice(1)
    else if (l.startsWith('n') && (l.slice(1) === path || l.startsWith(path + sep, 1))) out.add(cmd)
  }
  return [...out]
}

export type CacheRefusal =
  | { why: 'gone' }
  | { why: 'not-a-cache' }
  | { why: 'open'; by: string[] }
  | { why: 'busy' }
  | { why: 'work' }
  | { why: 'agent' }

/** What a look through the whole folder found: a git repository of its own, something written lately. */
export interface Inside {
  git: boolean
  /** A bare one: no `.git`, only HEAD, objects and refs side by side. */
  bare: boolean
  recent: boolean
}

/**
 * May this cache be deleted right now? Judged from the disk, not from the list it was picked from: a real
 * folder (no link anywhere on the way), strictly inside its root and by its place a cache, with no git work
 * repository anywhere in it, in no agent's folder, that no program has open and nothing wrote to lately, however
 * deep. `lsof`, `inside` or `held` null means nobody could say, which counts as in use.
 */
export function cacheRefusal(
  c: Pick<BigCache, 'path' | 'root'>,
  home: string,
  lsof: string | null,
  inside: Inside | null,
  held: string[] | null
): CacheRefusal | null {
  const st = lstatSync(c.path, { throwIfNoEntry: false })
  if (!st) return { why: 'gone' }
  if (!st.isDirectory() || st.isSymbolicLink()) return { why: 'not-a-cache' }
  const rel = relative(c.root, c.path)
  if (!rel || rel.startsWith('..')) return { why: 'not-a-cache' }
  let real: string
  try {
    real = realpathSync(c.path)
    if (real !== join(realpathSync(c.root), rel)) return { why: 'not-a-cache' }
  } catch {
    return { why: 'gone' }
  }
  const first = rel.split(sep)[0]
  if (cacheRoots(home).includes(c.root)) {
    const only = ONLY[c.root.slice(c.root.lastIndexOf(sep) + 1)]
    if (SKIP.test(first) || (only && !only.test(first))) return { why: 'not-a-cache' }
  } else if (!buildFolder(c.path) || !isTagged(c.path)) return { why: 'not-a-cache' } // in a project: a build folder, and marked
  if (!held || heldBy(c.path, held) || heldBy(real, held)) return { why: 'agent' }
  // Package managers keep bare copies in their own caches; in a build folder one is somebody's work.
  if (inside?.git || (inside?.bare && !cacheRoots(home).includes(c.root))) return { why: 'work' }
  // lsof writes these its own way, so a match could be missed.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(real)) return { why: 'open', by: [] }
  if (!lsof) return { why: 'open', by: [] }
  const by = [...new Set([...openUnder(c.path, lsof), ...openUnder(real, lsof)])]
  if (by.length) return { why: 'open', by }
  if (!inside) return { why: 'open', by: [] }
  if (inside.recent) return { why: 'busy' }
  return null
}

/** Package managers' own download caches: each fetches again what is missing, by itself, on its next run. */
const REFETCHED = ['.npm/_cacache', '.cache/pip', 'Library/Caches/pip', 'Library/Caches/org.swift.swiftpm', 'Library/Caches/Homebrew', 'Library/Caches/go-build', '.cache/uv', 'Library/Caches/CocoaPods', 'Library/Caches/Yarn']
/** Not used for a day: nobody is in the middle of something with it. */
export const PROVABLE_IDLE_MS = 24 * 3_600_000

/**
 * May the clean-up agent clear it without asking? Only what is certain to come back by itself: a package
 * manager's download cache, or a build folder (known name AND marked) in a place only agents work in. Any other app's cache,
 * however clearly a cache, is the person's to decide. The caller still asks `cacheRefusal` right before.
 */
export function provable(c: Pick<BigCache, 'path' | 'root' | 'touchedAt'>, home: string, now: number): boolean {
  if (now - c.touchedAt < PROVABLE_IDLE_MS) return false
  if (REFETCHED.some((r) => c.path === join(home, r))) return true
  if (cacheRoots(home).includes(c.root)) return false
  return buildFolder(c.path) && isTagged(c.path) && /^\.(?:worktrees|superagent)$/.test(relative(c.root, c.path).split(sep)[0])
}

export function refusalText(r: CacheRefusal, title: string): string {
  switch (r.why) {
    case 'gone':
      return `${title} is already gone.`
    case 'open':
      return r.by.length
        ? `${r.by.slice(0, 2).join(' and ')} has files open in it. Quit it, then press Delete again.`
        : 'Could not check whether something is using it. Try again in a moment.'
    case 'busy':
      return 'Something wrote to it in the last ten minutes. Try again later.'
    case 'work':
      return `${title} has a git repository in it, so it was left alone.`
    case 'agent':
      return 'An agent is still working with that folder. Try again when it is done.'
    case 'not-a-cache':
      return 'This does not look like a cache any more, so it was left alone.'
  }
}

/** Empties the folder and keeps the folder itself, so its app finds it where it left it. */
export async function emptyCache(path: string): Promise<void> {
  for (const name of readdirSync(path))
    await rm(join(path, name), { recursive: true, force: true }).catch(() => undefined)
}
