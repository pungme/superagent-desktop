import { createHash } from 'crypto'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync
} from 'fs'
import { basename, dirname, extname, join, resolve } from 'path'
import { fileMark, namedPaths } from './asked-files'
import { isLauncher, knownProgram, runsCode, runsScript, wordsAreItsOwn } from '../shared/keys'

/**
 * "Always allow" on a key's card (2026-12-29, "lets please add always allow please", on a python script).
 * A standing yes is for one command to the letter: `commandHash` (program, arguments, folder, how the key
 * is given, the files it names), and for a script also the code in its folder. Any of it changed: asked
 * again. What cannot be pinned like that gets no "Always", and the card says why: npm run, make,
 * terraform, `-m`, a command that can start another program, a program that is itself a script, and one inside the project that is not a plain
 * interpreter (security review #750).
 */

/** Interpreters that run the one file they are given, and the switches before it that load nothing themselves. */
const PLAIN: [name: RegExp, quiet: RegExp][] = [
  [/^(python|python\d[\d.]*|pypy\d*)$/, /^-[IBEsSuOP]+$/],
  [/^(node|nodejs)$/, /^(--no-warnings|--experimental-strip-types)$/],
  // No switch at all: perl's and ruby's -S runs the file found on the PATH, not the one named.
  [/^(ruby|perl)$/, /^$/]
]
/** What a script can load as code, and settings by their usual names. Other data it writes beside itself is not, or it would ask after every run. */
const CODE =
  /^[^./]+$|^\.env|\.(py|pyc|pyw|pyd|pyz|pth|egg|zip|so|dylib|node|wasm|[cm]?[jt]sx?|rb|pl|pm|sh|bash|zsh|toml|ya?ml|ini|cfg|conf|properties)$|^package\.json$|(config|settings).*\.json$/i

const real = (p: string): string => realpathSync(p)
const under = (p: string, dirs: string[]): boolean =>
  dirs.some((d) => d && (p === d || p.startsWith(d.replace(/\/+$/, '') + '/')))
const withReal = (d: string): string[] => {
  try {
    return [d, real(d)]
  } catch {
    return [d]
  }
}

/** `places`: the folders and files beside the command that count too. */
export type Standing = { hash: string; script: boolean; places: string[] } | { no: string }

const NOT_PINNED =
  'It can’t be always allowed: it runs whatever is in the project at that moment, so it asks each time.'

const ITSELF_A_SCRIPT =
  'It can’t be always allowed: this program is itself a script and can load files that are not checked, so it asks each time.'

function isScript(program: string): boolean {
  const fd = openSync(program, 'r')
  try {
    const head = Buffer.alloc(2)
    return readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === '#!'
  } finally {
    closeSync(fd)
  }
}

/** The script a plain `python3 x.py` runs, or null when that is not certain. `names`: what the program is called, and what it is. */
function scriptOf(
  names: string[],
  argv: string[],
  cwd: string
): { file: string; at: number } | null {
  const kind = PLAIN.find(([name]) => names.every((n) => name.test(n.toLowerCase())))
  if (!kind) return null
  const at = argv.findIndex((a, i) => i > 0 && !kind[1].test(a))
  if (at < 0 || argv[at].startsWith('-')) return null
  try {
    const p = real(resolve(cwd, argv[at]))
    return statSync(p).isFile() ? { file: p, at } : null
  } catch {
    return null
  }
}

const STARTS_ANOTHER =
  'It can’t be always allowed: this command can start another program, and what that one loads is not checked, so it asks each time.'
/** Code by its name, also in languages the lists above do not know. */
const CODE_FILE =
  /^\.(py|pyc|pyw|pyz|[cm]?[jt]sx?|rb|pl|pm|php|lua|r|jl|exs?|sh|bash|zsh|fish|ps1|bat|cmd|vbs|groovy|kts?|swift|go|java|jar|class|wasm|tcl|scpt|applescript|sb|d)$/i

/** A file that can be started, or is code for something that can. */
function runnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (CODE_FILE.test(extname(path)) || isScript(path)) return true
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The arguments name another program (security review, 2026-12-29: `arch -arm64 python3 x.py` passed for
 * an ordinary command, and nobody looked at the code beside x.py). Judged by what stands there and not
 * by who is in front, as the agent picks the words:
 *  - a file that can be started, or is code, anywhere;
 *  - an interpreter or runner by name, anywhere;
 *  - any program by name where a launcher takes it: first, after switches and their values, or after `--`.
 * Everyday words further on (`aws s3 cp`) are left alone. `script`: the arguments are a script's own, so
 * only whole ones count, not words in a sentence.
 */
function startsAnother(
  args: string[],
  cwd: string | null,
  find: (name: string) => string | null,
  { script, own }: { script: boolean; own: boolean }
): boolean {
  const manifests = new Set(namedPaths([''], cwd))
  if (namedPaths(['', ...args], cwd).some((p) => !manifests.has(p) && runnable(p))) return true
  if (own) return false
  const called = (w: string, known: (n: string) => boolean): boolean => {
    if (!w || w.includes('/')) return false
    if (known(w)) return true
    const p = find(w)
    return !!p && known(basename(real(p)))
  }
  const words = args.flatMap((a) => [a, ...a.split(script ? /=/ : /[\s=,;:'"()]+/)])
  if (words.some((w) => called(w, runsCode))) return true
  if (script) return false
  let first = true
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') first = true
    else if (first && !a.startsWith('-')) {
      if (knownProgram(a) || (!a.includes('/') && find(a))) return true
      // The value of the switch before it, perhaps: then the next word is still first.
      first = i > 0 && args[i - 1].startsWith('-') && args[i - 1] !== '--'
    }
  }
  return false
}

/** What an "Always" on this card would be for, or why there is none. `hash`: from `commandHash`. */
export function standingFor(
  hash: string,
  commands: { argv: string[]; path: string }[],
  cwd: string | null,
  agentDirs: string[],
  /** Where a program of that name is, on the PATH the command gets. */
  find: (name: string) => string | null
): Standing {
  const places = new Set<string>()
  const theirs = agentDirs.filter(Boolean).flatMap(withReal)
  try {
    for (const c of commands) {
      const program = real(c.path)
      // A wrapper (pyenv's python3, a deploy in ~/bin): what it goes on to load is not in the command.
      if (isScript(program)) return { no: ITSELF_A_SCRIPT }
      const names = [basename(c.argv[0]), basename(c.path), basename(program)]
      if (names.some(isLauncher)) return { no: STARTS_ANOTHER }
      const own = [c.path, program].filter((p) => under(p, theirs))
      // By its name first: a python in a venv runs scripts like any other.
      const script =
        own.length > 0 || names.some((n) => runsScript([n, ...c.argv.slice(1)], c.path, []))
      if (!script) {
        const its = names.every((n) => wordsAreItsOwn([n, ...c.argv.slice(1)]))
        if (startsAnother(c.argv.slice(1), cwd, find, { script: false, own: its }))
          return { no: STARTS_ANOTHER }
        if (cwd) return { no: NOT_PINNED }
        continue
      }
      const run = cwd && scriptOf(names, c.argv, cwd)
      if (!run) return { no: NOT_PINNED }
      if (startsAnother(c.argv.slice(run.at + 1), cwd, find, { script: true, own: false }))
        return { no: STARTS_ANOTHER }
      places.add(dirname(run.file))
      // An interpreter in the project: what lies beside it, and a venv's own settings.
      for (const p of own) {
        places.add(dirname(p))
        const venv = join(dirname(p), '../pyvenv.cfg')
        if (existsSync(venv)) places.add(venv)
      }
    }
    const h = createHash('sha256').update(hash)
    const list = [...places].sort()
    for (const p of list) h.update(JSON.stringify([p, fileMark(p, { only: CODE })]))
    return { hash: h.digest('hex'), script: list.length > 0, places: list }
  } catch {
    return { no: 'It can’t be always allowed: there is too much code beside it to keep an eye on.' }
  }
}

/** Which files those are and when they last changed, and the folders they are in. */
export interface Stamp {
  files: string
  folders: Map<string, { ino: number; ctime: number; mtime: number }>
}

/** Folders and links on the way to `path`, itself too, as far up as the person could move them. */
function wayTo(path: string, into: Stamp['folders']): void {
  const me = process.getuid?.()
  for (let d = path; !into.has(d); d = dirname(d)) {
    const l = lstatSync(d)
    if (me !== undefined && l.uid !== me) return
    if (!l.isFile()) into.set(d, { ino: l.ino, ctime: l.ctimeMs, mtime: l.mtimeMs })
    if (d === dirname(d)) return
  }
}

/**
 * Taken before the command runs and again after it: the files can be swapped once they have been
 * checked, and put back. Null when it cannot be told.
 */
export function stampOf(
  commands: { argv: string[]; path: string }[],
  cwd: string | null,
  places: string[]
): Stamp | null {
  try {
    const h = createHash('sha256')
    const used = new Set<string>()
    const mark = (p: string, only?: RegExp): void => {
      const m = fileMark(p, { only, times: true, folders: used })
      h.update(JSON.stringify([p, m]))
      if (m !== 'none') for (const x of withReal(p)) used.add(x)
    }
    for (const c of commands) for (const p of [c.path, ...namedPaths(c.argv, cwd)]) mark(p)
    for (const p of places) mark(p, CODE)
    const folders: Stamp['folders'] = new Map()
    for (const p of used) wayTo(p, folders)
    return { files: h.digest('hex'), folders }
  } catch {
    return null
  }
}

/**
 * Nothing was swapped between the two. Moving a folder sets its own ctime and not its mtime; writing in
 * it sets both, and that is fine: a script may write beside itself. So a move hidden behind a new file
 * in the same folder is not noticed. An agent with the person's account can always get round this, and
 * the card says so.
 */
export function sameStamp(was: Stamp | null, now: Stamp | null): boolean {
  if (!was || !now || was.files !== now.files) return false
  return [...was.folders].every(([p, a]) => {
    const b = now.folders.get(p)
    return !!b && a.ino === b.ino && (a.ctime === b.ctime || a.mtime !== b.mtime)
  })
}
