import { createHash } from 'crypto'
import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from 'fs'
import { basename, dirname, extname, join, resolve } from 'path'
import { fileMark, namedPaths, type Asked } from './asked-files'
import { isReally, keyStandsAlone, listed, type Given } from './key-programs'
import { ALWAYS_FOR_PROGRAMS, runsCode } from '../shared/keys'

/**
 * "Always allow" on a key's card (2026-12-29, "lets please add always allow please", on a python script).
 * A standing yes is for one command to the letter: `commandHash` (program, arguments, folder, how the key
 * is given, the files it names), and for a script also the code in its folder. Any of it changed: asked
 * again. It is offered for two things only, and the card says why not for the rest: python, node, ruby and
 * perl running a file they are given, and the short list in key-programs.ts (security review #750).
 */

/** Interpreters that run the one file they are given, and the switches before it that load nothing themselves. */
const PLAIN: [kind: string, name: RegExp, quiet: RegExp][] = [
  ['python', /^python[\d.]*$/, /^-[IBEsSuOP]+$/],
  ['node', /^(node|nodejs)$/, /^(--no-warnings|--experimental-strip-types)$/],
  // No switch at all: perl's and ruby's -S runs the file found on the PATH, not the one named.
  ['ruby', /^ruby$/, /^$/],
  ['perl', /^perl$/, /^$/]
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

/** `places`: the folders and files beside the command whose code counts too; `whole`: folders of which all does. */
export type Standing =
  { hash: string; script: boolean; places: string[]; whole: string[] } | { no: string }

const never = (why: string): { no: string } => ({
  no: `It can’t be always allowed: ${why}, so it asks each time.`
})
const NOT_PINNED = never('it runs whatever is in the project at that moment')
const NOT_LISTED = never(
  'only a python, node, ruby or perl script given as a file can be' +
    (ALWAYS_FOR_PROGRAMS ? ', and a few programs Superagent knows well (kubectl, curl, aws)' : '')
)
const NOT_KNOWN = never('Superagent can’t tell what this program really is or what it loads')
const NOT_THIS_FORM = never(
  'Superagent doesn’t know this form of the command. It could start another program, or use a file that is not checked'
)
const WRITES = never(
  'it writes or moves a file on this Mac, and Always allow ends when a file the command names changes'
)
const STARTS_ANOTHER = never(
  'the script is given another program, and what that one loads is not checked'
)

/** The script a plain `python3 x.py` runs, or null when that is not certain. */
function scriptOf(
  quiet: RegExp,
  argv: string[],
  cwd: string | null
): { file: string; at: number } | null {
  const at = argv.findIndex((a, i) => i > 0 && !quiet.test(a))
  if (!cwd || at < 0 || argv[at].startsWith('-')) return null
  try {
    const p = real(resolve(cwd, argv[at]))
    return statSync(p).isFile() ? { file: p, at } : null
  } catch {
    return null
  }
}

/** Code by its name, also in languages the lists above do not know. */
const CODE_FILE =
  /^\.(py|pyc|pyw|pyz|[cm]?[jt]sx?|rb|pl|pm|php|lua|r|jl|exs?|sh|bash|zsh|fish|ps1|bat|cmd|vbs|groovy|kts?|swift|go|java|jar|class|wasm|tcl|scpt|applescript|sb|d)$/i

/** A file that can be started, or is code for something that can. */
function runnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (CODE_FILE.test(extname(path))) return true
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** A script's own arguments name a program for it to start: a file that is one, or an interpreter or runner by name. */
function givenAnother(args: string[], cwd: string, find: Find): boolean {
  const manifests = new Set(namedPaths([''], cwd))
  if (namedPaths(['', ...args], cwd).some((p) => !manifests.has(p) && runnable(p))) return true
  return args
    .flatMap((a) => [a, ...a.split('=')])
    .some((w) => {
      if (!w || w.includes('/')) return false
      if (runsCode(w)) return true
      const p = find(w)
      return !!p && runsCode(basename(real(p)))
    })
}

/** Where a program of that name is, on the PATH the command gets. */
type Find = (name: string) => string | null

/** What an "Always" on this card would be for, or why there is none. `hash`: from `commandHash`. */
export function standingFor(
  hash: string,
  commands: { argv: string[]; path: string }[],
  cwd: string | null,
  agentDirs: string[],
  find: Find,
  given: Given
): Standing {
  const places = new Set<string>()
  const whole = new Set<string>()
  const theirs = agentDirs.filter(Boolean).flatMap(withReal)
  try {
    for (const c of commands) {
      const program = real(c.path)
      // For a script too: /s{key}/x.py is one file here and another when it runs.
      if (!c.argv.every(keyStandsAlone)) return NOT_THIS_FORM
      const names = [c.argv[0], c.path, program].map((n) => basename(n).toLowerCase())
      const own = [c.path, program].filter((p) => under(p, theirs))
      const kind = PLAIN.find(([, name]) => names.every((n) => name.test(n)))
      if (!kind) {
        const it = listed(names, program, c.argv.slice(1), given)
        if (it === 'unlisted' || own.length) return NOT_LISTED
        if (it === 'unknown') return NOT_KNOWN
        if (it === 'writes') return WRITES
        // In the project folder it can find files of its own.
        if (it === 'form' || cwd) return NOT_THIS_FORM
        if (it.folder) whole.add(it.folder)
        continue
      }
      if (!isReally(kind[0], program)) return NOT_KNOWN
      const run = scriptOf(kind[2], c.argv, cwd)
      if (!run) return NOT_PINNED
      if (givenAnother(c.argv.slice(run.at + 1), cwd!, find)) return STARTS_ANOTHER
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
    // Thousands of files of an installed program: which they are and when they changed, not read each time.
    for (const p of whole) h.update(JSON.stringify([p, fileMark(p, { times: true })]))
    return { hash: h.digest('hex'), script: list.length > 0, places: list, whole: [...whole] }
  } catch {
    return never('there is too much code beside it to keep an eye on')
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
  commands: (Asked & { path: string })[],
  cwd: string | null,
  { places, whole }: { places: string[]; whole: string[] }
): Stamp | null {
  try {
    const h = createHash('sha256')
    const used = new Set<string>()
    const mark = (p: string, only?: RegExp): void => {
      const m = fileMark(p, { only, times: true, folders: used })
      h.update(JSON.stringify([p, m]))
      if (m !== 'none') for (const x of withReal(p)) used.add(x)
    }
    for (const c of commands)
      for (const p of [c.path, ...namedPaths(c.here ?? c.argv, cwd)]) mark(p)
    for (const p of places) mark(p, CODE)
    for (const p of whole) mark(p)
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
