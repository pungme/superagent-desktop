import { createHash } from 'crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join, resolve } from 'path'

/**
 * What the files a question names hold (security review, 2026-12-27). The agent works on while the card
 * is up, so a yes to "node deploy.js" or to an email with report.pdf is a yes to those files as they were.
 * What a script loads in its turn is not followed: the card says that an agent may have written it.
 */

/** Read whole up to here; bigger ones, and what is over the sum in a folder, go by size and times. */
const READ_MAX = 64 * 1024 * 1024
const ENTRIES_MAX = 20_000
/** Code beside a script (key-always.ts), read before every run it stands for. */
const CODE_MAX = 4_000
/** Written by installs and git all day, and too many to look at. */
const SKIP = new Set(['node_modules', '.git'])

/** Where a project tool finds what to run without being told. */
const MANIFESTS = ['package.json', 'Makefile', 'makefile', 'GNUmakefile', 'justfile', 'Justfile', 'Taskfile.yml', 'Rakefile', 'Dockerfile', 'Containerfile', 'pyproject.toml', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']

/**
 * A file or folder's mark; 'none' when there is nothing. Throws when there is too much to look at.
 * `only`: in a folder, the files of that name, also in node_modules and through links to folders; a
 * folder in it without any such file does not count.
 * `times`: not what the files hold but which files they are and when they last changed. A file swapped
 * and put back holds the same and has another time, which a program cannot set back (ctime).
 * `folders` gets every folder that counted, by its real path.
 */
export function fileMark(
  path: string,
  { only, times, folders }: { only?: RegExp; times?: boolean; folders?: Set<string> } = {}
): string {
  const lines: string[] = []
  const put = (...line: unknown[]): void => void lines.push(JSON.stringify(line))
  let room = times ? -1 : READ_MAX
  const been = new Set<string>()
  let entries = 0
  /** Whether something in it counts. */
  const add = (p: string, name: string): boolean => {
    if (++entries > (only ? CODE_MAX : ENTRIES_MAX)) throw new Error('too many files to check')
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(p)
    } catch {
      put(name, 'none')
      return true
    }
    const start = lines.length
    if (times) {
      const l = lstatSync(p)
      if (l.isSymbolicLink()) put(name, 'link', l.ino, l.ctimeMs)
    }
    if (st!.isDirectory()) {
      const real = realpathSync(p)
      put(name, 'dir', real)
      // With `only` links are followed, so a folder can turn up again, inside itself too.
      if (only && been.has(real)) return true
      been.add(real)
      let counts = !only || !name
      for (const e of readdirSync(p, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (only ? e.name === '.git' : SKIP.has(e.name)) continue
        // A link to a folder is not followed further in: it could lead round in circles.
        if (!only && e.isSymbolicLink() && isDir(join(p, e.name))) put(e.name, 'link', realpathSync(join(p, e.name)))
        else if (!only || only.test(e.name) || isDir(join(p, e.name))) counts = add(join(p, e.name), `${name}/${e.name}`) || counts
      }
      if (counts) folders?.add(real)
      else lines.length = start
      return counts
    }
    if (st!.isFile() && st!.size <= room) {
      room -= st!.size
      put(name, 'file', createHash('sha256').update(readFileSync(p)).digest('hex'))
    } else put(name, 'big', st!.size, st!.mtimeMs, st!.ctimeMs, st!.ino, st!.dev)
    return true
  }
  if (!exists(path)) return 'none'
  add(path, '')
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

const exists = (p: string): boolean => {
  try {
    statSync(p)
    return true
  } catch {
    return false
  }
}
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The paths a command's arguments could name: whole, after `=`, `@`, `:` or `,`, or behind a short flag (`-fdeploy.yaml`). */
export function namedPaths(argv: string[], cwd: string | null): string[] {
  const out = new Set<string>()
  const here = cwd && resolve(cwd)
  const put = (s: string): void => {
    if (!s || s.length > 4096 || s.includes('\0') || s.startsWith('/dev/')) return
    if (!isAbsolute(s) && !cwd) return
    const p = resolve(cwd ?? '/', s)
    if (p !== here) out.add(p)
  }
  for (const a of argv.slice(1)) {
    put(a)
    for (const m of a.matchAll(/[=@<:,]/g)) put(a.slice(m.index + 1))
    for (const part of a.split(/[=@<:,]/)) put(part)
    if (/^-[A-Za-z]./.test(a)) put(a.slice(2).replace(/^@/, ''))
  }
  // Not the folder itself (`put`): a build tool's "." is the whole project, too much to read for one
  // question. What such a tool runs by default is still in it.
  if (cwd) for (const m of MANIFESTS) out.add(join(cwd, m))
  return [...out]
}

/** `here`: the words that can name a file on this Mac, when that is not all of them (`wordsHere` in key-programs.ts). */
export interface Asked {
  argv: string[]
  here?: string[]
}

/** Every named path with what it holds, in order. */
export function filesNamed(commands: Asked[], cwd: string | null): Map<string, string> {
  const out = new Map<string, string>()
  for (const c of commands) for (const p of namedPaths(c.here ?? c.argv, cwd)) if (!out.has(p)) out.set(p, fileMark(p))
  return out
}

/** The first file that was there and is not the same any more. New ones are fine: an earlier step may write them. */
export function changedSince(was: Map<string, string>): string | null {
  for (const [p, mark] of was) {
    if (mark === 'none') continue
    try {
      if (fileMark(p) !== mark) return p
    } catch {
      return p
    }
  }
  return null
}

/** The files an email takes along, by what they hold. */
export function attachmentMarks(args: unknown): string {
  const a = (args ?? {}) as { attachments?: unknown; drafts?: unknown }
  const lists = [a, ...(Array.isArray(a.drafts) ? (a.drafts as { attachments?: unknown }[]) : [])]
  return lists
    .flatMap((l) => (Array.isArray(l?.attachments) ? l.attachments.map(String) : []))
    .map((p) => {
      const abs = p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
      try {
        return `${p}\n${fileMark(abs)}`
      } catch {
        return `${p}\nunreadable`
      }
    })
    .join('\n')
}
