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
 * `only`: in a folder, the files of that name, also in node_modules and through links to folders.
 * `times`: not what the files hold but which files they are and when they last changed. A file swapped
 * and put back holds the same and has another time, which a program cannot set back (ctime).
 */
export function fileMark(path: string, { only, times }: { only?: RegExp; times?: boolean } = {}): string {
  const h = createHash('sha256')
  let room = times ? -1 : READ_MAX
  const been = new Set<string>()
  let entries = 0
  const add = (p: string, name: string): void => {
    if (++entries > (only ? CODE_MAX : ENTRIES_MAX)) throw new Error('too many files to check')
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(p)
    } catch {
      h.update(JSON.stringify([name, 'none']))
      return
    }
    if (times) {
      const l = lstatSync(p)
      if (l.isSymbolicLink()) h.update(JSON.stringify([name, 'link', l.ino, l.ctimeMs]))
    }
    if (st!.isDirectory()) {
      if (only) {
        // Links are followed, so a folder can turn up again, inside itself too.
        const real = realpathSync(p)
        h.update(JSON.stringify([name, 'folder', real]))
        if (been.has(real)) return
        been.add(real)
      }
      h.update(JSON.stringify([name, 'dir', realpathSync(p)]))
      for (const e of readdirSync(p, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (only ? e.name === '.git' : SKIP.has(e.name)) continue
        // A link to a folder is not followed further in: it could lead round in circles.
        if (!only && e.isSymbolicLink() && isDir(join(p, e.name))) h.update(JSON.stringify([e.name, 'link', realpathSync(join(p, e.name))]))
        else if (!only || only.test(e.name) || isDir(join(p, e.name))) add(join(p, e.name), `${name}/${e.name}`)
      }
      return
    }
    if (st!.isFile() && st!.size <= room) {
      room -= st!.size
      h.update(JSON.stringify([name, 'file', createHash('sha256').update(readFileSync(p)).digest('hex')]))
      return
    }
    h.update(JSON.stringify([name, 'big', st!.size, st!.mtimeMs, st!.ctimeMs, st!.ino, st!.dev]))
  }
  if (!exists(path)) return 'none'
  add(path, '')
  return h.digest('hex')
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

/** Every named path with what it holds, in order. */
export function filesNamed(commands: { argv: string[] }[], cwd: string | null): Map<string, string> {
  const out = new Map<string, string>()
  for (const c of commands) for (const p of namedPaths(c.argv, cwd)) if (!out.has(p)) out.set(p, fileMark(p))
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
