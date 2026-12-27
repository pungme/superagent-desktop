import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync
} from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, resolve } from 'path'
import { envLine, hasEnv, setEnv, type KeyCheck } from '../shared/keys'

/** A key that goes into a file: where that really is, what the person has to know first, the write. */

export interface Place {
  /** Links resolved: the file that would be written. */
  path: string
  exists: boolean
  checks: KeyCheck[]
  outside: boolean
  notIgnored: boolean
  /** git could not be asked: the card says so instead of staying quiet. */
  gitUnknown: boolean
  newFolder: boolean
  blocked?: string
}

/** The deepest folder of this path that is there, links resolved, and what comes after it. */
function anchor(path: string): { dir: string; rest: string[] } {
  const rest: string[] = []
  let dir = path
  while (!existsSync(dir)) {
    const up = dirname(dir)
    if (up === dir) break
    rest.unshift(basename(dir))
    dir = up
  }
  return { dir: realpathSync.native(dir), rest }
}

export function resolvePlace(raw: string, cwd: string, home = homedir()): string {
  const p = raw.trim()
  const full =
    p === '~' || p.startsWith('~/') ? join(home, p.slice(1)) : isAbsolute(p) ? p : join(cwd, p)
  const { dir, rest } = anchor(resolve(full))
  return join(dir, ...rest)
}

/** git in a folder an agent may have set up: nothing its config names is run. */
function git(dir: string, args: string[]): Promise<{ code: number }> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  return new Promise((done) => {
    execFile(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args],
      { timeout: 5000, env },
      (err) => done({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0 })
    )
  })
}

const SYSTEM = /^\/(System|usr|bin|sbin|etc|dev|Library|private\/etc|private\/var\/(db|root))(\/|$)/

export async function lookAt(
  raw: string,
  variable: string | undefined,
  opts: { cwd: string; home?: string; forbidden: string[] }
): Promise<Place> {
  const path = resolvePlace(raw, opts.cwd, opts.home)
  const { dir, rest } = anchor(path)
  const root = existsSync(opts.cwd) ? realpathSync.native(opts.cwd) : opts.cwd
  const place: Place = {
    path,
    exists: rest.length === 0,
    checks: [],
    outside: path !== root && !path.startsWith(root + '/'),
    notIgnored: false,
    gitUnknown: false,
    newFolder: rest.length > 1
  }
  const inside = (d: string): boolean => {
    const real = existsSync(d) ? realpathSync.native(d) : d
    return path === real || path.startsWith(real + '/')
  }
  if (SYSTEM.test(path)) return { ...place, blocked: 'That is a system folder.' }
  if (opts.forbidden.some(inside))
    return { ...place, blocked: 'That is Superagent’s own data folder.' }
  if (/(^|\/)\.git(\/|$)/.test(path))
    return { ...place, blocked: 'That is inside git’s own folder.' }
  if (place.exists) {
    const st = statSync(path)
    if (st.isDirectory()) return { ...place, blocked: 'That is a folder, not a file.' }
    if (!st.isFile()) return { ...place, blocked: 'That is not an ordinary file.' }
    if (st.nlink > 1)
      return { ...place, blocked: 'That file has a second name elsewhere (a hard link).' }
    if (variable) {
      if (st.size > 1024 * 1024)
        return { ...place, blocked: 'That file is too big for a settings file.' }
      if (hasEnv(readFileSync(path, 'utf8'), variable)) place.checks.push('replace-variable')
    } else place.checks.push('replace-file')
  } else if (!statSync(dir).isDirectory())
    return { ...place, blocked: 'A file is in the way of that folder.' }
  const from = place.exists ? dirname(path) : dir
  const repo = (await git(from, ['rev-parse', '--is-inside-work-tree'])).code
  if (repo !== 0 && repo !== 128) place.gitUnknown = true
  if (repo === 0) {
    // A file taken off disk can still be in git: asked by name, there or not.
    if ((await git(from, ['ls-files', '--error-unmatch', '--', path])).code === 0)
      place.checks.push('git-tracked')
    else place.notIgnored = (await git(from, ['check-ignore', '-q', '--', path])).code === 1
  }
  return place
}

export class PlaceTaken extends Error {}

/**
 * Write it: a new file only this account can read, put in place in one step. Without `replace` a file
 * that appeared meanwhile is left alone (PlaceTaken). The path is already free of links; one put
 * there since is replaced, never followed.
 */
export function writeKeyFile(
  path: string,
  text: string,
  opts: { replace: boolean; mode?: number }
): void {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (realpathSync.native(dir) !== dir)
    throw new Error('That folder changed while the box was open')
  const tmp = join(dir, `.${basename(path)}.${randomBytes(6).toString('hex')}`)
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try {
      writeSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (opts.mode !== undefined) chmodSync(tmp, opts.mode)
    if (opts.replace) renameSync(tmp, path)
    else {
      try {
        linkSync(tmp, path)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new PlaceTaken()
        throw e
      }
      unlinkSync(tmp)
    }
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      // already moved
    }
    throw e
  }
}

/** One NAME=value line in a settings file; everything else in it stays, and so do its permissions. */
export function writeKeyVariable(path: string, name: string, value: string): void {
  const line = envLine(name, value)
  if (!line) throw new Error('A .env file cannot hold a key with both kinds of quotes in it')
  const there = existsSync(path) && lstatSync(path).isFile()
  const old = there ? readFileSync(path, 'utf8') : ''
  writeKeyFile(path, setEnv(old, name, line), {
    replace: there,
    // Never wider than it was, and never open to other accounts from now on.
    mode: there ? statSync(path).mode & 0o700 : 0o600
  })
}
