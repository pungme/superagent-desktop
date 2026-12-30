import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { webcrypto, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { visible } from '../shared/keys'
import { APP_LIMITS } from '../shared/user-apps'
import { MAC_LIMITS, type MacAskFile } from '../shared/user-app-mac'
import { namedPaths } from './asked-files'
import { cardText } from './guardrail'
import { O_NOFOLLOW_ANY } from './user-app-files'

/**
 * What a yes to a command is for. When the question opens, the app's files are copied into a private
 * folder of Superagent's, outside the one its agent works in; the card is written from that copy, and
 * the command runs in it. Editing the app's files, while the question stands there or while the command
 * runs, changes nothing that runs (security review, 2026-12-30).
 *
 * Nothing here holds the main thread: files are read and fingerprinted elsewhere, and all together
 * they may weigh what an app may weigh (APP_LIMITS). Files outside the app are never read, however
 * many a command names: they are named on the card, and looked at by size and times.
 */
export interface Copied {
  /** The private folder the command runs in. */
  dir: string
  marks: Map<string, string>
  texts: Map<string, string | null>
}
const LEFT_OUT = new Set(['.git', 'node_modules'])

async function mark(b: Buffer): Promise<string> {
  return Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex')
}
/** At most `max` bytes of a plain file that no link leads to. */
async function read(path: string, max: number): Promise<Buffer> {
  const f = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (process.platform === 'darwin' ? O_NOFOLLOW_ANY : (constants.O_NOFOLLOW ?? 0)))
  try {
    if (!(await f.stat()).isFile()) throw new Error('not a file')
    const parts: Buffer[] = []
    let size = 0
    for (;;) {
      const b = Buffer.alloc(Math.min(256 * 1024, max + 1 - size))
      const { bytesRead } = await f.read(b, 0, b.length, null)
      if (!bytesRead) return Buffer.concat(parts, size)
      size += bytesRead
      if (size > max) throw new Error('too big')
      parts.push(b.subarray(0, bytesRead))
    }
  } finally {
    await f.close()
  }
}
/** Every plain file under a folder; links are left out. Throws when there are too many. */
async function list(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 8) throw new Error('too deep')
    for (const e of (await readdir(join(dir, rel), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (LEFT_OUT.has(e.name)) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(r, depth + 1)
      else if (e.isFile()) out.push(r)
      if (out.length > APP_LIMITS.sourceFiles) throw new Error('too many')
    }
  }
  await walk('', 0)
  return out
}

/** Its files, copied into a new private folder under `root`. Throws, and leaves nothing, when they are too many or too big. */
export async function copyApp(files: string, root: string): Promise<Copied> {
  // The person may keep their Library behind a link; nothing from the app's own folder down may be one.
  const app = dirname(files)
  const from = join(await realpath(dirname(app)), basename(app), basename(files))
  const dir = join(root, randomUUID())
  const marks = new Map<string, string>()
  const texts = new Map<string, string | null>()
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    let room: number = APP_LIMITS.sourceBytes
    for (const rel of await list(from)) {
      const body = await read(join(from, rel), room)
      room -= body.length
      const to = join(dir, rel)
      await mkdir(dirname(to), { recursive: true, mode: 0o700 })
      await writeFile(to, body, { flag: 'wx', mode: 0o600 })
      await chmod(to, (await lstat(join(from, rel))).mode & 0o100 ? 0o500 : 0o400)
      marks.set(rel, await mark(body))
      const text = body.length > MAC_LIMITS.script ? null : body.toString('utf8')
      texts.set(rel, text !== null && !text.includes('\0') && Buffer.from(text, 'utf8').equals(body) ? text : null)
    }
    return { dir: await realpath(dir), marks, texts }
  } catch (e) {
    await rm(dir, { recursive: true, force: true })
    throw e
  }
}
/** The copy still holds what the card showed, and nothing else. */
export async function sameCopy(c: Copied): Promise<boolean> {
  try {
    const now = await list(c.dir)
    if (now.length !== c.marks.size) return false
    for (const rel of now) if (c.marks.get(rel) !== (await mark(await read(join(c.dir, rel), APP_LIMITS.sourceBytes)))) return false
    return true
  } catch {
    return false
  }
}
export const dropCopy = (c: Copied): Promise<void> => rm(c.dir, { recursive: true, force: true }).catch(() => undefined)
/** None of them outlives Superagent. */
export const dropCopies = (root: string): void => {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch (e) {
    console.error('[app-mac] copies of apps could not be removed', String(e))
  }
}

/* ---------- what the command names ---------- */

export interface Named {
  /** Shown whole on the card: files of the app the command names, or a shown file speaks of. */
  files: MacAskFile[]
  /** The app's other files: in the copy, not shown. */
  others: string[]
  /** Outside the app: not copied, so they can change after the yes. */
  outside: string[]
  /** Those, as they were. */
  marks: Map<string, string>
}
const SCRIPT = /\.(sh|bash|zsh|command|tool|py|pl|pm|rb|js|cjs|mjs|ts|mts|php|lua|tcl|swift|applescript|scpt|scptd|workflow|jxa|awk|r)$/i
const NAMED = 200

const outsideMark = async (p: string): Promise<{ mark: string; ours: boolean; script: boolean } | null> => {
  let st: Awaited<ReturnType<typeof stat>>
  try {
    st = await stat(p)
  } catch {
    return null
  }
  // The system's own: only an administrator changes them.
  const ours = st.uid !== 0
  if (!st.isFile()) return { mark: `${st.dev}:${st.ino}`, ours, script: false }
  let script = SCRIPT.test(p)
  if (!script && ours) {
    try {
      const f = await open(p, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
      try {
        const b = Buffer.alloc(2)
        script = (await f.read(b, 0, 2, 0)).bytesRead === 2 && b.toString('latin1') === '#!'
      } finally {
        await f.close()
      }
    } catch {
      // cannot be read: named like any other
    }
  }
  return { mark: [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':'), ours, script }
}

/**
 * `argv` with its program found. `never`: folders whose files would go round the copy (the app's own
 * folder by its real path, Superagent's data). A sentence for the app's agent when it cannot be asked.
 */
export async function namedBy(argv: string[], c: Copied, never: string[]): Promise<Named | { why: string }> {
  const inside = (p: string, d: string): boolean => p.toLowerCase() === d.toLowerCase() || p.toLowerCase().startsWith(`${d.toLowerCase()}/`)
  const shown = new Set<string>()
  const outside: string[] = []
  const marks = new Map<string, string>()
  const paths = [resolve(argv[0]), ...namedPaths(argv, c.dir)]
  if (paths.length > 20_000) return { why: 'The command names too many files.' }
  let files = 0
  for (const p of new Set(paths)) {
    if (inside(p, c.dir)) {
      const rel = p.slice(c.dir.length + 1)
      if (c.marks.has(rel)) shown.add(rel)
      continue
    }
    if (never.some((d) => inside(p, d))) return { why: 'Name the app’s own files by their path in its folder, such as helpers/start.sh.' }
    const m = await outsideMark(p)
    if (!m) continue
    if (++files > NAMED) return { why: `The command names more than ${NAMED} files.` }
    const real = await realpath(p).catch(() => p)
    if (never.some((d) => inside(real, d))) return { why: 'The command names a link into Superagent’s own folder.' }
    if (!m.ours) continue
    // A script the agent could still edit after the yes. Only the program itself may be one (npm, brew).
    if (m.script && p !== resolve(argv[0])) return { why: `Put the script ${p.slice(-80)} into this app’s folder and name it from there: a command runs only scripts that are shown to the person.` }
    outside.push(p)
    marks.set(p, m.mark)
  }
  // What a shown file loads is shown too, as far as it says its name.
  for (const rel of shown) {
    const text = c.texts.get(rel)
    if (text) for (const other of c.marks.keys()) if (!shown.has(other) && text.includes(basename(other))) shown.add(other)
  }
  return {
    files: [...shown].map((rel) => {
      const text = c.texts.get(rel) ?? null
      return { name: visible(rel), text: text === null ? null : cardText('', text), ...(text === null ? { why: 'It cannot be shown: it is too big or not plain text.' } : {}) }
    }),
    others: [...c.marks.keys()].filter((r) => !shown.has(r)).map(visible),
    outside: outside.map(visible),
    marks
  }
}
export async function sameOutside(n: Named): Promise<boolean> {
  for (const [p, was] of n.marks) if ((await outsideMark(p))?.mark !== was) return false
  return true
}
