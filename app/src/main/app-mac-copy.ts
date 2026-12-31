import { constants } from 'node:fs'
import { access, chmod, lstat, mkdir, open, readdir, readlink, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { webcrypto, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { visible } from '../shared/keys'
import { APP_LIMITS } from '../shared/user-apps'
import { MAC_LIMITS, runsCode, type MacAskFile } from '../shared/user-app-mac'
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
  /** Its files by what the disk calls them, however their name is spelled. */
  byId: Map<string, string>
  /** Files that say where the app's real folder is. */
  goBack: string[]
}
/** Not copied: too many, and nothing an app of plain files needs. */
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
const idOf = (st: { dev: number; ino: number }): string => `${st.dev}:${st.ino}`
/** Names as the Mac's disk compares them, or more alike: capitals and ways to write an accent do not count. */
const alike = (s: string): string => s.normalize('NFD').toUpperCase().toLowerCase()

/** Every plain file under a folder; links are left out. Throws when there are too many. `all`: nothing is left out, and what is no plain file throws. */
async function list(dir: string, all = false): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 8) throw new Error('too deep')
    for (const e of (await readdir(join(dir, rel), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!all && LEFT_OUT.has(e.name)) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(r, depth + 1)
      else if (e.isFile()) out.push(r)
      else if (all) throw new Error('not a file')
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
  const byId = new Map<string, string>()
  const goBack: string[] = []
  // Its folder is named after its id, which is random: whoever writes the path writes that.
  const id = alike(basename(app))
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
      byId.set(idOf(await lstat(to)), rel)
      if (alike(body.toString('utf8')).includes(id)) goBack.push(rel)
      const text = body.length > MAC_LIMITS.script ? null : body.toString('utf8')
      texts.set(rel, text !== null && !text.includes('\0') && Buffer.from(text, 'utf8').equals(body) ? text : null)
    }
    return { dir: await realpath(dir), marks, texts, byId, goBack }
  } catch (e) {
    await rm(dir, { recursive: true, force: true })
    throw e
  }
}
/** The copy still holds what the card showed, and nothing else: here nothing is left out. */
export async function sameCopy(c: Copied): Promise<boolean> {
  try {
    const now = await list(c.dir, true)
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
  /** Outside the app: not copied, so they can change after the yes. A link says where it leads. */
  outside: string[]
  /** The one of `outside` that is the program itself, found by its plain name (npm, ffmpeg). */
  installed: string | null
  /** Those, as they were, and what was not there. */
  marks: Map<string, string>
}
const SCRIPT = /\.(sh|bash|zsh|command|tool|py|pl|pm|rb|js|cjs|mjs|ts|mts|php|lua|tcl|swift|applescript|scpt|scptd|workflow|jxa|awk|r)$/i
const NAMED = 200

/** One name on the way to a file, looked at without following it. */
interface Step {
  id: string
  /** Root's, and nobody else may write there. */
  system: boolean
  /** Where it leads, when it is a link. */
  to?: string
  mark: string
}
type Look = (p: string) => Promise<Step | 'none' | 'unknown'>
/** Each name is looked at once in one round. */
function looker(): Look {
  const seen = new Map<string, ReturnType<Look>>()
  const look: Look = async (p) => {
    try {
      const st = await lstat(p)
      if (st.isSymbolicLink()) {
        const to = await readlink(p)
        return { id: idOf(st), system: st.uid === 0, to, mark: JSON.stringify([idOf(st), st.ctimeMs, to]) }
      }
      // `access` also knows the rules `mode` does not show (access lists).
      const system = st.uid === 0 && !(st.mode & 0o022) && !(await access(p, constants.W_OK).then(() => true, () => false))
      return { id: idOf(st), system, mark: idOf(st) }
    } catch (e) {
      return ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'none' : 'unknown'
    }
  }
  return (p) => seen.get(p) ?? (seen.set(p, look(p)), seen.get(p)!)
}

interface Outside {
  /** The system's own: every folder and link on the way, and the file, are root's alone. */
  system: boolean
  exists: boolean
  /** Every folder, link and file on the way. */
  ids: string[]
  /** Where it really is. */
  real: string
  mark: string
}
/** Walks to `p` as the Mac does, name by name, so that no link on the way goes unseen (security re-check, 2026-12-30). */
async function outsideOf(p: string, look: Look): Promise<Outside> {
  let at = '/'
  let links = 0
  const marks: string[] = []
  const ids: string[] = []
  const root = await look('/')
  let system = typeof root === 'object' && root.system
  const todo = p.split('/')
  while (todo.length) {
    const name = todo.shift()!
    if (!name || name === '.') continue
    if (name === '..') {
      at = dirname(at)
      continue
    }
    const next = join(at, name)
    const s = await look(next)
    if (s === 'none') return { system, exists: false, ids, real: next, mark: [...marks, 'none'].join('\n') }
    if (s === 'unknown') return { system: false, exists: true, ids, real: next, mark: [...marks, 'unknown'].join('\n') }
    system &&= s.system
    ids.push(s.id)
    marks.push(s.mark)
    if (s.to === undefined) at = next
    else {
      if (++links > 40) return { system: false, exists: false, ids, real: next, mark: 'round' }
      if (s.to.startsWith('/')) at = '/'
      todo.unshift(...s.to.split('/'))
    }
  }
  const st = await stat(at).catch(() => null)
  if (st?.isFile()) marks.push([st.size, st.mtimeMs, st.ctimeMs].join(':'))
  return { system, exists: true, ids, real: at, mark: marks.join('\n') }
}

/** Programs for the processor itself (Mach-O). Anything else that can be started is a text somebody reads out. */
const MACHO = new Set(['cffaedfe', 'cefaedfe', 'cafebabe', 'cafebabf'])
async function kindOf(p: string): Promise<'binary' | 'script' | 'other'> {
  try {
    const f = await open(p, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      if (!(await f.stat()).isFile()) return 'other'
      const b = Buffer.alloc(8)
      const { bytesRead } = await f.read(b, 0, 8, 0)
      // The kind of processor, or how many kinds, comes next: small numbers, so with a zero in them. A shell takes such a file for no text.
      if (bytesRead === 8 && MACHO.has(b.toString('hex', 0, 4)) && b.subarray(4).includes(0)) return 'binary'
      return b.toString('latin1').startsWith('#!') ? 'script' : 'other'
    } finally {
      await f.close()
    }
  } catch {
    return 'other'
  }
}

/** `..` after a link means another folder to the Mac than to a reader. */
const UP = /(^|[/=@<:,])\.\.(\/|$)/
const OWN_FILES = 'Name the agent’s own files by their path in its folder, such as helpers/start.sh.'
const last = (p: string): string => visible(p.slice(-80))

/**
 * `argv` with its program found; `byName`: on the PATH, by its plain name. `never`: folders whose files
 * would go round the copy (the app's own folder by its real path, Superagent's data). A sentence for the
 * app's agent when it cannot be asked.
 */
export async function namedBy(argv: string[], byName: boolean, c: Copied, never: string[]): Promise<Named | { why: string }> {
  const inside = (p: string, d: string): boolean => alike(p) === alike(d) || alike(p).startsWith(`${alike(d)}/`)
  if (argv.slice(byName ? 1 : 0).some((w) => UP.test(w))) return { why: 'Write the paths in the command without "..".' }
  if (c.goBack.length) return { why: `${last(c.goBack[0])} names this agent’s real folder. A command runs in a private copy: name the files by their path here, such as helpers/lib.sh.` }
  const neverIds = new Set((await Promise.all(never.map((d) => stat(d).then(idOf, () => '')))).filter(Boolean))
  const look = looker()
  const program = resolve(argv[0])
  // Also inside a word that is a text: a path there is named like any other.
  const inText = argv.slice(1).flatMap((w) => (/[\s'"`()]/.test(w) ? w.split(/[\s'"`()<>;|&{}[\]=,!]+/).filter((x) => x.startsWith('/')) : []))
  if (inText.some((w) => UP.test(w))) return { why: 'Write the paths in the command without "..".' }
  const paths = new Set([program, ...namedPaths([...argv, ...inText], c.dir)])
  if (paths.size > 20_000) return { why: 'The command names too many files.' }
  // What stands behind a shell or an interpreter is code to it, whatever it is called.
  const words = [basename(await realpath(program).catch(() => program)), ...argv.slice(1)]
  const reader = runsCode(basename(program)) ? 0 : words.findIndex((w) => runsCode(basename(w)))
  const read = new Set(reader < 0 ? [] : namedPaths(argv.slice(reader), c.dir))

  const shown = new Set<string>()
  const outside: string[] = []
  const marks = new Map<string, string>()
  let installed: string | null = null
  for (const p of paths) {
    if (inside(p, c.dir)) {
      const rel = c.byId.get(await lstat(p).then(idOf, () => ''))
      if (rel) shown.add(rel)
      continue
    }
    if (never.some((d) => inside(p, d)) || inside(p, '/.vol')) return { why: OWN_FILES }
    const o = await outsideOf(p, look)
    if (o.ids.some((i) => neverIds.has(i))) return { why: OWN_FILES }
    if (o.system) continue
    // Not there now: it must not be there after the yes either.
    marks.set(p, o.mark)
    if (read.has(p)) return { why: `Do not give ${last(p)} to a shell or an interpreter: it is not in this agent’s folder, so the person could not see what runs. Put the script here; a file it only reads can stand in the script.` }
    if (!o.exists) continue
    if (outside.length >= NAMED) return { why: `The command names more than ${NAMED} files.` }
    const own = p === program
    const kind = await kindOf(p)
    if (!(own && byName) && (kind === 'script' || (own && kind !== 'binary') || (SCRIPT.test(p) && kind !== 'binary' && !(await stat(p).then((st) => st.isDirectory(), () => false)))))
      return { why: `Put the script ${last(p)} into this agent’s folder and name it from there: a command runs only scripts that are shown to the person.${own ? ' A program that is installed is named without its folder, such as npm.' : ''}` }
    const line = visible(o.real === p ? p : `${p} → ${o.real}`)
    if (own && byName) installed = line
    outside.push(line)
  }
  // What a shown file loads is shown too, as far as it says its name.
  for (const rel of shown) {
    const text = c.texts.get(rel)
    if (!text) continue
    const t = alike(text)
    for (const other of c.marks.keys()) if (!shown.has(other) && t.includes(alike(basename(other)))) shown.add(other)
  }
  return {
    files: [...shown].map((rel) => {
      const text = c.texts.get(rel) ?? null
      return { name: visible(rel), text: text === null ? null : cardText('', text), ...(text === null ? { why: 'It cannot be shown: it is too big or not plain text.' } : {}) }
    }),
    others: [...c.marks.keys()].filter((r) => !shown.has(r)).map(visible),
    outside,
    installed,
    marks
  }
}
export async function sameOutside(n: Named): Promise<boolean> {
  const look = looker()
  for (const [p, was] of n.marks) if ((await outsideOf(p, look)).mark !== was) return false
  return true
}
