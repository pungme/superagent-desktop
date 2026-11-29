import { execFile } from 'child_process'
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { basename, dirname, join, resolve } from 'path'

/**
 * Agents' working copies (<project>/.worktrees/<slug>) and what they cost the Mac besides CPU.
 *
 *  - The holder is excluded from Time Machine (a sticky exclusion, `tmutil addexclusion`) and carries
 *    .metadata_never_index. Spotlight already skips it (a folder whose name starts with a dot is not
 *    indexed: `mdfind -onlyin .worktrees` finds nothing), but a copy holds ~100k files once an agent
 *    installs into it, and every one of them would go to a backup.
 *  - A copy gets the main checkout's node_modules as a link (files.ts createWorktree). An agent that
 *    installs anyway replaced the link with its own ~1 GB node_modules (measured: 5 of 28 copies, 1.05
 *    to 2.8 GB each). Now an install in a copy whose node_modules is that link gets a copy-on-write
 *    clone of the main checkout's (APFS clonefile: 6 s for 1 GB, ~5 MB of disk) and installs into the
 *    clone, which only writes what differs; `npm ci` (which deletes it all and downloads ~1 GB) is
 *    turned into the advice to use `npm install`. A plain install with the same lockfile as the main
 *    checkout is not needed at all and is answered so.
 *  - pruneBuildOutputs empties a kept copy of what can be rebuilt (out/, dist/, test-results/, …).
 */

import { prefixOf, shellParts } from '../shared/shell-parts'

import { sizeCommand } from '../shared/conductor-cleanup'
const DEPENDENCY = 'node_modules'
const LOCKS = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock']
/** Build outputs a kept copy can lose: only removed when git ignores them (never tracked work). */
export const BUILD_OUTPUTS = [
  'out',
  'dist',
  'build',
  '.next',
  '.vite',
  '.turbo',
  'coverage',
  'test-results',
  'playwright-report',
  'DerivedData'
]

const run = (
  cmd: string,
  args: string[],
  cwd?: string,
  timeout = 120_000
): Promise<{ ok: boolean; out: string }> =>
  new Promise((res) =>
    execFile(cmd, args, { cwd, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, out) =>
      res({ ok: !err, out: String(out ?? '') })
    )
  )

const marked = new Set<string>()

/** Keep a folder of agents' copies out of Time Machine and Spotlight. Once per folder per launch. */
export function markAgentHolder(holder: string): void {
  if (marked.has(holder) || process.env.VITEST) return
  marked.add(holder)
  try {
    if (!existsSync(holder)) return
    const flag = join(holder, '.metadata_never_index')
    if (!existsSync(flag)) writeFileSync(flag, '')
  } catch {
    // best-effort
  }
  if (process.platform === 'darwin' && !process.env.COVE_USER_DATA) {
    void run('/usr/bin/tmutil', ['addexclusion', holder], undefined, 15_000).then((r) => {
      if (!r.ok) console.log(`[agent-folders] could not exclude ${holder} from Time Machine`)
    })
  }
}

// ---- installs ------------------------------------------------------------------------------------

export type InstallKind = 'ci' | 'install' | 'change'

const PMS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const WRITES = new Set([
  'ci',
  'install',
  'i',
  'add',
  'remove',
  'rm',
  'uninstall',
  'un',
  'update',
  'up',
  'upgrade',
  'dedupe',
  'prune',
  'link',
  'rebuild',
  'patch'
])

/** One part of a command that writes node_modules (pure; see installJobs). */
function jobOf(
  words: string[],
  dir: string,
  cwd: string
): { kind: InstallKind; dir: string; plain: boolean } | null {
  let w = words
  if (w[0] === 'npx' || w[0] === 'bunx') {
    w = w.slice(1).filter((x) => !x.startsWith('-'))
    // Tools that rebuild or install into node_modules
    if (/^(?:electron-rebuild|@electron\/rebuild|node-gyp|patch-package)$/.test(w[0] ?? '')) {
      return { kind: 'change', dir: resolve(cwd, dir), plain: false }
    }
    if ((w[0] === 'expo' || w[0] === 'react-native') && (w[1] === 'install' || w[1] === 'link')) {
      return { kind: 'change', dir: resolve(cwd, dir), plain: false }
    }
    return null
  }
  const tool = w[0]
  if (!PMS.has(tool)) return null
  const where = prefixOf(w)
  // The words after the tool, without the folder a --prefix / -C / --dir / --cwd names.
  const args: string[] = []
  for (let i = 1; i < w.length; i++) {
    if (['--prefix', '-C', '--dir', '--cwd'].includes(w[i - 1]) && i > 1) continue
    args.push(w[i])
  }
  const verb = args.find((x) => !x.startsWith('-'))
  if (
    args.some(
      (a) => a === '-g' || a === '--global' || a === '--version' || a === '-v' || a === '--help'
    )
  )
    return null
  const bareYarn = tool === 'yarn' && !verb
  if (!bareYarn && !(verb && WRITES.has(verb))) return null
  const kind: InstallKind =
    verb === 'ci' ? 'ci' : bareYarn || verb === 'install' || verb === 'i' ? 'install' : 'change'
  const names = args.filter((x) => !x.startsWith('-') && x !== verb)
  const base = resolve(cwd, dir)
  return {
    kind,
    dir: where ? resolve(base, where) : base,
    plain: kind === 'install' && names.length === 0
  }
}

/**
 * Every part of a shell command that writes node_modules (installs, adds, removes, updates, ci,
 * rebuilds), with the folder it runs in: `git pull && cd app && npm ci`, `npm --prefix app ci`,
 * `pnpm -C app i`, `(cd app; npm i)`, `npx electron-rebuild`. Quoted text never counts. Pure.
 */
export function installJobs(
  command: string,
  cwd: string
): { kind: InstallKind; dir: string; plain: boolean }[] {
  const out: { kind: InstallKind; dir: string; plain: boolean }[] = []
  for (const p of shellParts(command)) {
    const j = jobOf(p.words, p.dir, cwd)
    if (j) out.push(j)
  }
  return out
}

/** The first such part, or null (kept for single-command callers and tests). */
export function installIn(
  command: string,
  cwd: string
): { kind: InstallKind; dir: string; plain: boolean } | null {
  return installJobs(command, cwd)[0] ?? null
}

/**
 * Whether two folders would install the same: package.json and the lockfile are the same bytes (and
 * there is a lockfile). A dependency added to package.json by hand differs here even before the lock does.
 */
export function sameInstall(a: string, b: string): boolean {
  try {
    if (!readFileSync(join(a, 'package.json')).equals(readFileSync(join(b, 'package.json'))))
      return false
  } catch {
    return false
  }
  return sameLockfile(a, b)
}

/** Whether two folders' lockfiles are the same bytes (and there is one). */
export function sameLockfile(a: string, b: string): boolean {
  for (const f of LOCKS) {
    const pa = join(a, f)
    const pb = join(b, f)
    if (existsSync(pa) || existsSync(pb)) {
      try {
        return readFileSync(pa).equals(readFileSync(pb))
      } catch {
        return false
      }
    }
  }
  return false
}

/** The linked node_modules of a copy: at its top and one folder down (like files.ts dependencyDirs). */
function linkedDeps(copyRoot: string, also: string): string[] {
  const out = new Set<string>()
  const look = (dir: string): void => {
    const p = join(dir, DEPENDENCY)
    try {
      if (lstatSync(p).isSymbolicLink()) out.add(p)
    } catch {
      // none
    }
  }
  look(also)
  look(copyRoot)
  try {
    for (const e of readdirSync(copyRoot, { withFileTypes: true }))
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== DEPENDENCY)
        look(join(copyRoot, e.name))
  } catch {
    // unreadable
  }
  return [...out]
}

/** The copy an agent works in: <project>/.worktrees/<slug> (or a repo inside a folder-of-repos copy). */
function copyRootOf(dir: string): string | null {
  const i = dir.indexOf('/.worktrees/')
  if (i < 0) return null
  const rest = dir.slice(i + '/.worktrees/'.length).split('/')
  return dir.slice(0, i) + '/.worktrees/' + rest[0]
}

/** One clone at a time per node_modules: two installs in one copy wait for each other. */
const cloning = new Map<string, Promise<void>>()

export type Cloner = (from: string, to: string) => Promise<boolean>
const clonefile: Cloner = async (from, to) =>
  (await run('/bin/cp', ['-cR', from, to], undefined, 300_000)).ok

/**
 * Turn a link to the main checkout's node_modules into this copy's own: a copy-on-write clone, or,
 * if cloning fails, nothing at all (the install then fills a fresh folder, as without sharing). Either
 * way nothing is ever written through the link into the main checkout's tree.
 */
export async function ownDependencies(
  link: string,
  clone: Cloner = clonefile
): Promise<'cloned' | 'emptied' | 'own'> {
  const busy = cloning.get(link)
  if (busy) {
    await busy
    return 'own'
  }
  let done!: () => void
  cloning.set(link, new Promise<void>((r) => (done = r)))
  try {
    let target: string
    try {
      if (!lstatSync(link).isSymbolicLink()) return 'own'
      target = realpathSync(link)
    } catch {
      return 'own'
    }
    const tmp = `${link}.superagent-clone`
    rmSync(tmp, { recursive: true, force: true }) // a clone cut short last time
    const ok = await clone(target, tmp).catch(() => false)
    // The link goes either way: a failed clone must not leave the install writing through it.
    rmSync(link, { force: true })
    if (ok && existsSync(tmp)) {
      try {
        renameSync(tmp, link)
        console.log(`[agent-folders] ${link}: own copy-on-write clone of ${target}`)
        return 'cloned'
      } catch {
        // fall through: a fresh folder
      }
    }
    rmSync(tmp, { recursive: true, force: true })
    console.log(`[agent-folders] ${link}: could not clone ${target}; a normal install fills it`)
    return 'emptied'
  } finally {
    cloning.delete(link)
    done()
  }
}

/**
 * The step for a package-manager command in an agent's copy. Returns a reason to hold the command
 * back (said to the agent), or null to let it run. Before it runs, every linked node_modules in the
 * copy becomes the copy's own (ownDependencies).
 */
export async function installBeforeShell(
  command: string,
  cwd: string | undefined,
  clone: Cloner = clonefile
): Promise<string | null> {
  if (!cwd) return null
  const root = copyRootOf(cwd)
  if (!root) return null
  const jobs = installJobs(command, cwd)
  if (!jobs.length) return null
  const links = new Set<string>()
  for (const j of jobs) for (const l of linkedDeps(root, j.dir)) links.add(l)
  if (!links.size) return null
  const only = jobs.length === 1 ? jobs[0] : null
  const here = only ? join(only.dir, DEPENDENCY) : ''
  // One plain install, same package.json and lockfile as the main checkout: what is linked is what it
  // would install. Anything else (a second step, a named package, a changed manifest) goes on below.
  if (only?.plain && links.has(here)) {
    try {
      const target = realpathSync(here)
      if (sameInstall(only.dir, dirname(target))) {
        return (
          `Not needed: ${DEPENDENCY} in this copy is the main checkout's (${target}), installed from the same ` +
          'package.json and lockfile. Nothing was run. Go on with what you were doing; install only after you change the dependencies.'
        )
      }
    } catch {
      // a broken link: the step below sorts it out
    }
  }
  // Every linked node_modules in the copy becomes its own before anything writes: nothing goes
  // through a link into the main checkout's tree, whatever folder the command really writes in.
  const results = await Promise.all([...links].map((l) => ownDependencies(l, clone)))
  if (only?.kind === 'ci' && results.some((r) => r === 'cloned')) {
    return (
      `Superagent replaced the link to the main checkout's ${DEPENDENCY} with a copy-on-write clone of it ` +
      `(${here}: this copy's own, almost no disk). Do not run ci: it would delete that and download ` +
      'everything again (~1 GB). Run the same command with `install` instead of `ci`: it only fetches what differs.'
    )
  }
  return null
}

// ---- build outputs and sizes ---------------------------------------------------------------------

/**
 * Remove a kept copy's build outputs (the cleanup calls this for a copy it keeps). Only folders git
 * ignores, and a node_modules that is the copy's own rather than the link. Returns what was removed.
 */
export async function pruneBuildOutputs(copy: string): Promise<string[]> {
  if (!copy.includes('/.worktrees/') || !existsSync(copy)) return []
  const candidates: string[] = []
  const add = (dir: string): void => {
    for (const name of [...BUILD_OUTPUTS, DEPENDENCY]) {
      const p = join(dir, name)
      try {
        const st = lstatSync(p)
        if (st.isDirectory() && !st.isSymbolicLink()) candidates.push(p)
      } catch {
        // not there
      }
    }
  }
  add(copy)
  try {
    for (const e of readdirSync(copy, { withFileTypes: true })) {
      if (
        e.isDirectory() &&
        !e.name.startsWith('.') &&
        e.name !== DEPENDENCY &&
        !BUILD_OUTPUTS.includes(e.name)
      )
        add(join(copy, e.name))
    }
  } catch {
    // unreadable
  }
  const removed: string[] = []
  for (const p of candidates) {
    const rel = p.slice(copy.length + 1)
    const ignored = await run('git', ['check-ignore', '-q', rel], copy, 10_000)
    if (!ignored.ok) continue // tracked, or not a repo: leave it
    try {
      rmSync(p, { recursive: true, force: true })
      removed.push(rel)
    } catch {
      // in use
    }
  }
  return removed
}

let sizeCache: { at: number; bytes: number } | null = null
let sizing: Promise<number> | null = null

/**
 * Disk used by agents' copies under these projects (bytes), their own work: node_modules, .git and
 * build caches are not walked (sizeCommand; walking them is what made sizes slow and woke the disk).
 * Kept for 10 minutes.
 */
export function agentFoldersBytes(projects: string[], fresh = false): Promise<number> {
  if (!fresh && sizeCache && Date.now() - sizeCache.at < 10 * 60_000)
    return Promise.resolve(sizeCache.bytes)
  if (sizing) return sizing
  const holders = [...new Set(projects.map((p) => join(p, '.worktrees')))].filter((h) =>
    existsSync(h)
  )
  for (const h of holders) markAgentHolder(h)
  sizing = (async () => {
    let total = 0
    for (const h of holders) {
      // The cleanup's own size command: lowest priority, never into node_modules, .git or caches.
      const { cmd, args } = sizeCommand(h)
      const r = await run(cmd, args, undefined, 120_000)
      const kb = Number(r.out.trim().split(/\s+/)[0])
      if (Number.isFinite(kb)) total += kb * 1024
    }
    sizeCache = { at: Date.now(), bytes: total }
    return total
  })().finally(() => {
    sizing = null
  })
  return sizing
}

/** "3.4 GB" */
export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`
  return `${Math.max(0, Math.round(n / 1e3))} KB`
}

export const holderOf = (copy: string): string | null =>
  basename(dirname(copy)) === '.worktrees' ? dirname(copy) : null
