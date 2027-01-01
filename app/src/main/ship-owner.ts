/**
 * Whose program answers on a port of this Mac: one that was started from the checked project, or another.
 * Asked before a check takes an address for the project's app, before it asks the person, and before the
 * app reads from another port. Never by a name or a title: those are the program's own words.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { inside } from './ship-shell'

export type Owner = 'project' | 'other' | 'nobody' | 'unknown'
interface Proc {
  pid: number
  cwd: string
  name: string
}
const run = (cmd: string, args: string[]): Promise<string | null> =>
  new Promise((done) => execFile(cmd, args, { timeout: 5000, maxBuffer: 4 << 20, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }, (e, out) => done(e && typeof (e as { code?: unknown }).code !== 'number' ? null : String(out ?? ''))))

/** `lsof -Fpcn`: each process with its first name line. */
export function procsIn(out: string): Proc[] {
  const all: Proc[] = []
  for (const l of out.split('\n')) {
    if (l[0] === 'p') all.push({ pid: Number(l.slice(1)), cwd: '', name: '' })
    else if (l[0] === 'c' && all.length) all.at(-1)!.name = l.slice(1)
    else if (l[0] === 'n' && all.length && !all.at(-1)!.cwd) all.at(-1)!.cwd = l.slice(1)
  }
  return all
}

const LSOF = '/usr/sbin/lsof'
/** Everything that listens on the port: the same port can be two programs, on 127.0.0.1 and ::1. */
async function listeners(port: number): Promise<Proc[] | null> {
  if (process.platform === 'win32' || !existsSync(LSOF)) return null
  const heard = await run(LSOF, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn'])
  if (heard === null) return null
  const who = procsIn(heard)
  if (!who.length) return []
  const at = await run(LSOF, ['-a', '-p', [...new Set(who.map((p) => p.pid))].join(','), '-d', 'cwd', '-Fpcn'])
  const found = at === null ? [] : procsIn(at)
  return who.map((p) => found.find((x) => x.pid === p.pid) ?? { ...p, cwd: '' })
}
/** The folders of the processes above it: a server that moved away was started from there all the same. */
async function above(pid: number): Promise<string[]> {
  const table = await run('/bin/ps', ['-axo', 'pid=,ppid='])
  const up = new Map((table ?? '').split('\n').map((l) => l.trim().split(/\s+/).map(Number) as [number, number]))
  const pids: number[] = []
  for (let p = up.get(pid); p && p > 1 && pids.length < 5 && p !== process.pid; p = up.get(p)) pids.push(p)
  if (!pids.length) return []
  return procsIn((await run(LSOF, ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpcn'])) ?? '').map((p) => p.cwd).filter(Boolean)
}

/** Containers: the port is held by the program that runs them, and nobody can tell whose it is. */
const BOX = /^(com\.docke|docker|OrbStack|colima|limactl|podman|gvproxy|vpnkit)/i

const portOf = (address: string): number => {
  const u = new URL(address)
  return Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
}
/**
 * In the project's folder, and not in another checkout of it that lies below (a worktree: another branch's
 * program). `at`: the checked app's own folder, which may itself be in one.
 */
function belongs(cwd: string, folder: string, at?: string): boolean {
  if (!inside(cwd, folder)) return false
  for (let d = cwd; d !== dirname(d) && !same(d, folder); d = dirname(d)) {
    if (at && inside(at, d)) continue
    // Where agents get their own copies of a project.
    if (basename(dirname(d)) === '.worktrees') return false
    const git = join(d, '.git')
    try {
      // A submodule has such a file too, and is part of the project.
      if (statSync(git).isFile() && /[\\/]worktrees[\\/]/.test(readFileSync(git, 'utf8'))) return false
    } catch {
      // None here.
    }
  }
  return true
}
const same = (a: string, b: string): boolean => inside(a, b) && inside(b, a)

export async function ownerOf(address: string, folder: string | undefined, at?: string): Promise<Owner> {
  const all = await listeners(portOf(address)).catch(() => null)
  if (!all) return 'unknown'
  if (!all.length) return 'nobody'
  if (!folder || all.some((p) => !p.cwd || BOX.test(p.name))) return 'unknown'
  for (const p of all) {
    if (belongs(p.cwd, folder, at)) continue
    // Started from another checkout, it is that one's, whoever stands above it.
    if (inside(p.cwd, folder) || !(await above(p.pid)).some((d) => belongs(d, folder, at))) return 'other'
  }
  return 'project'
}

/** The project a folder belongs to: its git folder, for an app that is one of several in it. */
export function homeOf(folder: string): string {
  for (let d = folder; d !== dirname(d) && d !== homedir(); d = dirname(d)) if (existsSync(join(d, '.git'))) return d
  return folder
}

/** Of an address the person gave themselves: the project its program was started from, for what else belongs to it. */
export async function folderBehind(address: string): Promise<string | undefined> {
  const at = (await listeners(portOf(address)).catch(() => null))?.[0]?.cwd
  if (!at || at === '/' || inside(homedir(), at)) return undefined
  return homeOf(at)
}

export type May = 'yes' | 'no' | 'unsure'
const read = new Map<string, { at: number; may: Promise<May> }>()
/** May the checked app read from this other port? Its own servers yes, another program on this Mac no; where nobody can tell it goes, and is named. */
export function mayRead(address: string, folder: string | undefined, at?: string): Promise<May> {
  const port = portOf(address)
  const key = `${port} ${folder} ${at ?? ''}`
  const have = read.get(key)
  if (have && Date.now() - have.at < 10_000) return have.may
  const may = (async (): Promise<May> => {
    const all = await listeners(port).catch(() => null)
    // Not to be told (Windows), or nobody to be seen there (another user's program is not shown).
    if (!all || !all.length || !folder) return 'unsure'
    const is = await ownerOf(address, folder, at)
    return is === 'other' ? 'no' : is === 'project' ? 'yes' : 'unsure'
  })()
  read.set(key, { at: Date.now(), may })
  return may
}
