import { createHash } from 'crypto'
import { realpathSync, statSync } from 'fs'
import { basename, dirname, resolve } from 'path'
import { fileMark } from './asked-files'
import { runsScript } from '../shared/keys'

/**
 * "Always allow" on a key's card (2026-12-29, "lets please add always allow please", on a python script).
 * A standing yes is for one command to the letter: `commandHash` (program, arguments, folder, how the key
 * is given, the files it names), and for a script also the code beside it, which it can load. Any of it
 * changed: asked again. What cannot be pinned like that (npm run, make, terraform, a command in the project
 * folder) gets no "Always", and the card says why.
 */

/** Interpreters that run the one file they are given; `bun run x`, `go run` and the like pick by other rules. */
const PLAIN = /^(python|python\d[\d.]*|pypy\d*|node|nodejs|ruby|perl|php|lua|rscript)$/
/** Switches before the script that load nothing themselves. */
const QUIET = /^(-[IBEsSuOP]+|--no-warnings|--experimental-strip-types)$/
/** What a script can load as code. Data it writes beside itself is not, or it would ask after every run. */
const CODE =
  /(^|\/)[^./]+$|(^|\/)package\.json$|\.(py|pyc|pyw|pyd|pth|so|dylib|node|wasm|[cm]?[jt]sx?|rb|pl|pm|php|lua|r|sh|bash|zsh)$/i

const real = (p: string): string => realpathSync(p)
const under = (p: string, dirs: string[]): boolean =>
  dirs.some((d) => d && (p === d || p.startsWith(d.replace(/\/+$/, '') + '/')))

export type Standing = { hash: string; script: boolean } | { no: string }

const NOT_PINNED =
  'It can’t be always allowed: it runs whatever is in the project at that moment, so it asks each time.'

/** The script a plain `python3 x.py` runs, or null when that is not certain. */
function scriptOf(argv: string[], cwd: string): string | null {
  const at = argv.findIndex((a, i) => i > 0 && !QUIET.test(a))
  if (at < 0 || argv[at].startsWith('-')) return null
  try {
    const p = real(resolve(cwd, argv[at]))
    return statSync(p).isFile() ? p : null
  } catch {
    return null
  }
}

/** What an "Always" on this card would be for, or why there is none. `hash`: from `commandHash`. */
export function standingFor(
  hash: string,
  commands: { argv: string[]; path: string }[],
  cwd: string | null,
  agentDirs: string[]
): Standing {
  const dirs = new Set<string>()
  try {
    for (const c of commands) {
      const program = real(c.path)
      const names = [basename(c.argv[0]), basename(program)]
      const own = under(c.path, agentDirs) || under(program, agentDirs)
      const script =
        own || names.some((n) => runsScript([n, ...c.argv.slice(1)], c.path, agentDirs))
      if (!script) {
        if (cwd) return { no: NOT_PINNED }
        continue
      }
      if (own) dirs.add(dirname(program))
      else {
        const file = cwd && names.every((n) => PLAIN.test(n.toLowerCase())) && scriptOf(c.argv, cwd)
        if (!file) return { no: NOT_PINNED }
        dirs.add(dirname(file))
      }
    }
    const h = createHash('sha256').update(hash)
    for (const d of [...dirs].sort()) h.update(JSON.stringify([d, fileMark(d, CODE)]))
    return { hash: h.digest('hex'), script: dirs.size > 0 }
  } catch {
    return { no: 'It can’t be always allowed: there is too much code beside it to keep an eye on.' }
  }
}
