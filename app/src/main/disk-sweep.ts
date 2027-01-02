import { execFile } from 'child_process'
import { BrowserWindow, Notification, ipcMain } from 'electron'
import { existsSync, lstatSync, readdirSync, statSync, statfsSync } from 'fs'
import { rm, statfs, truncate } from 'fs/promises'
import os from 'os'
import { basename, dirname, join } from 'path'
import { listSessions } from './agent'
import { kvGet, kvSet, getFullTree, listAllChats, agentFolderOwners } from './store'
import { hasLostRepos, isRepoSet, setMembers } from './repo-set'
import {
  buildOutputIn,
  buildShape,
  leftoverStale,
  LEFTOVER_IDLE_MS,
  recentTouch,
  recentTouchAsync,
  reposIn,
  rescueCopies,
  rescueVerdict,
  safeLeftoverDelete,
  type RescueFacts
} from './disk-sweep-leftovers'
import { broadcastToWindows } from './util'
import { lowDiskNotice } from '../shared/big-items'
import { cleanHome, refreshBiggest } from './disk-biggest'
import {
  cleanerMayRun,
  diskCritical,
  diskLow,
  diskRoomy,
  ddInUse,
  namedByProcess,
  runawayLogs,
  tmpCopyCandidates,
  dataCopyCandidates,
  pkgCacheCandidates,
  REGENERABLE,
  buildRunning,
  derivedDataCandidates,
  pickStale,
  safeToDelete,
  simLogCandidates,
  tmpShotCandidates,
  worktreeBuildCandidates,
  worktreeIdle,
  type Candidate,
  type SweepMode
} from './disk-sweep-rules'

/**
 * Superagent clears the build junk agents leave behind, so nobody is asked
 * "free 150 GB of Xcode cache?" again. On by default (Settings → Advanced).
 *
 * Runs when the disk is low (under 15% or ~40 GB free, checked every 10 minutes) and
 * once a day while the app is open — but only when no iOS build or test is
 * running and the Mac is not busy. "Clean now" skips the busy check, never the
 * running-build one.
 *
 * Under 20 GB free (critical) any DerivedData folder idle 20 minutes goes; on low disk the spare
 * copies go first after 20 minutes idle: one per project is kept, the others (one per worktree)
 * and those whose project is gone are rebuilt on demand. Old leftovers in /tmp go too.
 *
 * Only regenerable things: stale Xcode DerivedData folders, old simulator
 * logs, old screenshots in the temp folder, and node_modules / build folders
 * (git-ignored) of worktrees nobody works in. Never the app's database,
 * anything in a .superagent folder, credentials, or a worktree's tracked files.
 */

const KEY = 'disk.autoClean'
const LAST_KEY = 'disk.lastSweep'
const NOTE_KEY = 'disk.lastNote'
const TOTAL_KEY = 'disk.totalFreed'
const LEFT_KEY = 'disk.lastLeftovers'
const RESCUE_KEY = 'disk.rescueCopies'
const NOTICE_KEY = 'disk.lowNotice'
const CHECK_MS = 10 * 60_000
const DAY = 24 * 3_600_000

export interface SweepNote {
  at: number
  bytes: number
  items: number
  why: 'low-disk' | 'daily' | 'manual' | 'leftovers'
}

/** What `.superagent/from-agents` holds across projects, measured at the last sweep. */
export interface RescueSize {
  bytes: number
  copies: number
  at: number
}

/** Settings → Advanced's switch and app_set_setting alike. */
export function setAutoClean(on: boolean): boolean {
  kvSet(KEY, on ? '1' : '0')
  return on
}

export function autoCleanEnabled(): boolean {
  return kvGet(KEY) !== '0'
}

const inert = (): boolean => !!process.env.COVE_USER_DATA || process.platform !== 'darwin'

function sh(cmd: string, args: string[], cwd?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) =>
    execFile(cmd, args, { cwd, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, out) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: String(out ?? '') })
    )
  )
}

async function diskNow(): Promise<{ free: number; total: number }> {
  try {
    const s = await statfs(os.homedir())
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
  } catch {
    return { free: Infinity, total: 0 }
  }
}

/**
 * For the other cleaners' busy gate (temp folder, store copies): true when they may run now, i.e. the
 * Mac is not busy or the disk is low. Sync and cheap (one statfs).
 */
export function cleanerMayRunNow(busy: boolean): boolean {
  if (!busy) return true
  try {
    const s = statfsSync(os.homedir())
    return cleanerMayRun(busy, s.bavail * s.bsize, s.blocks * s.bsize)
  } catch {
    return false
  }
}

async function freeBytes(): Promise<number> {
  return (await diskNow()).free
}

async function busy(): Promise<{ build: boolean; loaded: boolean; ps: string }> {
  const ps = await sh('/bin/ps', ['-axo', 'command='])
  const loaded = os.loadavg()[0] / Math.max(1, os.cpus().length) > 0.7
  return { build: buildRunning(ps.out), loaded, ps: ps.out }
}

let running = false

export async function sweep(why: SweepNote['why'], aggressive: boolean): Promise<SweepNote | null> {
  if (running || inert()) return null
  running = true
  try {
    const state = await busy()
    // The routine daily sweep waits for a build. A low disk does not: agents build all day,
    // so waiting meant it never ran (the Mac sat at 99%). A running build's own folder is
    // protected by its fresh files (`newest`), never by skipping the whole sweep.
    if (state.build && why === 'daily') return null
    if ((why === 'daily' || why === 'leftovers') && state.loaded) return null

    const now = Date.now()
    // What agents left inside projects: build output and old rescue copies. On every run,
    // low disk or not: none of it is anybody's work.
    const left = await sweepLeftovers(now, state.ps)
    let bytes = left.bytes
    let items = left.items
    kvSet(LEFT_KEY, String(now))
    if (why === 'leftovers') return finish(why, now, bytes, items)

    // Whole worktree folders: finished agents' (Done idle a day, or closed) and those no agent uses,
    // only when clean with their commits on main; git's stale records pruned. Freed is read off the
    // disk, like everything else here.
    {
      const before = await freeBytes()
      const { worktreeSweep } = await import('./conductor-cleanup')
      const r = await worktreeSweep(why === 'low-disk').catch(() => null)
      if (r?.folders) {
        const after = await freeBytes()
        if (Number.isFinite(before) && Number.isFinite(after)) bytes += Math.max(0, after - before)
        items += r.folders
        logWorktrees(
          r.folders,
          Number.isFinite(before) && Number.isFinite(after) ? Math.max(0, after - before) : 0,
          why
        )
      }
    }

    // The shared simulators that are free: what iOS makes again inside them (sim-trim.ts). The daily run
    // leaves them to their own timer.
    if (why !== 'daily') {
      const { trimSimulators } = await import('./sim-cleanup')
      const t = await trimSimulators(why === 'manual' ? 'manual' : 'low-disk').catch(() => null)
      if (t?.names.length) {
        bytes += t.freedBytes
        items += t.names.length
      }
    }

    // Under 20 GB free agents are minutes from ENOSPC: any DerivedData idle 20 minutes goes.
    const mode: SweepMode = { aggressive, critical: diskCritical((await diskNow()).free) }
    const home = os.homedir()
    const dd = join(home, 'Library', 'Developer', 'Xcode', 'DerivedData')
    const simLogs = join(home, 'Library', 'Logs', 'CoreSimulator')
    const tmps = ['/tmp', '/private/tmp'].filter((t, i, a) => a.indexOf(t) === i)
    const uid = process.getuid?.() ?? null
    const copies = join(home, 'Library', 'Caches', 'SuperAgent', 'data-copies')
    const roots = [
      dd,
      simLogs,
      copies,
      join(home, '.npm'),
      join(home, '.cache'),
      join(home, 'Library', 'Caches'),
      ...tmps
    ]

    // One look at a time, and main gets its turn between them: all of them in one go (hundreds of files,
    // each looked up in the whole process list) held it 100-250 ms every ten minutes on a low disk. Each
    // look but the simulator logs still reads its own folder in one go, so 8 ms is no bound on the whole.
    const breathe = (): Promise<void> => new Promise((r) => setImmediate(r))
    const jobs: Candidate[] = []
    for (const find of [
      () => derivedDataCandidates(dd),
      () => simLogCandidates(simLogs),
      () => dataCopyCandidates(copies),
      () => pkgCacheCandidates(home),
      ...tmps.flatMap((t) => [() => tmpShotCandidates(t, uid), () => tmpCopyCandidates(t, uid)])
    ]) {
      await breathe()
      const found = await find()
      let since = performance.now()
      for (const c of found) {
        if (performance.now() - since > 8) {
          await breathe()
          since = performance.now()
        }
        // Never what a running process works in: an xcodebuild of that project, a test on that copy.
        if (c.kind === 'deriveddata' && ddInUse(c, state.ps)) continue
        if (c.kind === 'tmp-copy' && namedByProcess(c.path, state.ps)) continue
        jobs.push(c)
      }
    }

    // Worktrees of closed agents: only their git-ignored, rebuildable folders.
    const live = new Set(listSessions().map((s) => s.chatId))
    const chats = listAllChats()
    const folderOwners = agentFolderOwners()
    for (const ws of getFullTree().flatMap((g) => g.workspaces)) {
      const base = join(ws.path, '.worktrees')
      let names: string[] = []
      try {
        names = readdirSync(base)
      } catch {
        continue
      }
      for (const name of names) {
        const wt = join(base, name)
        const owners = chats.filter((c) => c.cwd === wt)
        const hasLive = owners.some((c) => live.has(c.id))
        // A closed agent's folder is handled by sweepLeftovers (3 h, inside repo sets too).
        if (!hasLive && closedWorktree(wt, folderOwners)) continue
        const updated = owners.length ? Math.max(...owners.map((c) => c.updatedAt)) : null
        let mtime = 0
        try {
          mtime = statSync(wt).mtimeMs
        } catch {
          continue
        }
        if (!worktreeIdle(hasLive, updated, mtime, mode, now)) continue
        roots.push(base)
        const ignored = new Set<string>()
        for (const rel of REGENERABLE) {
          if ((await sh('/usr/bin/git', ['check-ignore', '-q', rel], wt)).code === 0)
            ignored.add(rel)
        }
        jobs.push(...worktreeBuildCandidates(wt, (rel) => ignored.has(rel)))
      }
    }

    // Low disk: stop once there is room again. Otherwise take everything stale.
    // What a delete freed is read from the disk's free space, never measured with du:
    // walking node_modules / DerivedData is the slow disk work cleanup-children forbids.
    const stale = pickStale(jobs, mode, now)
    for (const candidate of stale) {
      const before = await freeBytes()
      if (why === 'low-disk' && diskRoomy(before, (await diskNow()).total)) break
      if (!safeToDelete(candidate.path, roots)) continue
      try {
        await rm(candidate.path, { recursive: true, force: true })
        const after = await freeBytes()
        if (Number.isFinite(before) && Number.isFinite(after)) bytes += Math.max(0, after - before)
        items++
      } catch {
        // In use or protected: leave it.
      }
    }
    kvSet(LAST_KEY, String(now))
    return finish(why, now, bytes, items)
  } finally {
    running = false
  }
}

/** One line in Superagent's log: how many worktree folders went and what that freed. */
function logWorktrees(folders: number, freed: number, why: SweepNote['why']): void {
  console.log(
    `[disk-sweep] ${why}: removed ${folders} worktree folder${folders === 1 ? '' : 's'}, freed ${(freed / 1024 ** 3).toFixed(1)} GB`
  )
}

function finish(
  why: SweepNote['why'],
  now: number,
  bytes: number,
  items: number
): SweepNote | null {
  if (items === 0) return null
  kvSet(TOTAL_KEY, String(Number(kvGet(TOTAL_KEY) ?? 0) + bytes))
  const note: SweepNote = { at: now, bytes, items, why }
  kvSet(NOTE_KEY, JSON.stringify(note))
  broadcastToWindows('disk:swept', note)
  return note
}

/**
 * After a low-disk sweep: one quiet notice, at most once a day, that says what holds the most room, freed
 * something or not (it used to stay silent below 1 GB, just when the person was needed). A click opens the list.
 */
async function noticeLowDisk(freed: number): Promise<void> {
  const d = await diskNow()
  const stillLow = diskLow(d.free, d.total)
  if (!stillLow && freed < 1024 ** 3) return
  if (Date.now() - Number(kvGet(NOTICE_KEY) ?? 0) < DAY || !Notification.isSupported()) return
  kvSet(NOTICE_KEY, String(Date.now()))
  const items = (await refreshBiggest(true))?.items ?? []
  const words = stillLow
    ? lowDiskNotice(d.free, freed, items)
    : {
        title: 'Superagent cleaned up',
        body: `Freed ${(freed / 1024 ** 3).toFixed(1)} GB of build junk because the disk was low.`
      }
  const n = new Notification({ ...words, silent: true })
  n.on('click', () => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.show()
    broadcastToWindows('app:open-view', { view: 'settings', section: 'advanced' })
  })
  n.show()
}

// --- Left inside projects by agents ------------------------------------------------------------

/** Every chat that worked in this copy is closed, or no chat is left that did. */
function closedWorktree(wt: string, all: ReturnType<typeof agentFolderOwners>): boolean {
  return all.filter((c) => c.cwd === wt).every((c) => c.conductorClosedAt != null)
}

async function rescueBranchesOf(projectPath: string): Promise<string[] | null> {
  const repos = existsSync(join(projectPath, '.git'))
    ? [projectPath]
    : readdirSync(projectPath, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(projectPath, e.name, '.git')))
        .map((e) => join(projectPath, e.name))
  const out: string[] = []
  for (const r of repos) {
    const res = await sh('/usr/bin/git', [
      '-C',
      r,
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads/rescue/'
    ])
    if (res.code !== 0) return null
    out.push(...res.out.split('\n').filter(Boolean))
  }
  return out
}

/** Commits in a repo inside a rescue copy that no remote has. null: git could not say. */
async function unpushedIn(dir: string): Promise<boolean | null> {
  for (const repo of reposIn(dir)) {
    const r = await sh('/usr/bin/git', [
      '-C',
      repo,
      'log',
      '--branches',
      '--not',
      '--remotes',
      '--oneline',
      '-1'
    ])
    if (r.code !== 0) return null
    if (r.out.trim()) return true
  }
  return false
}

/**
 * Build output in each project's `.superagent` and in the worktrees of closed agents, idle 3 h and
 * named by no process; rescue copies of closed agents whose work is on main, after 14 days. The
 * folder is judged again right before it goes. Measures the rescue copies for Settings.
 */
async function sweepLeftovers(now: number, ps: string): Promise<{ bytes: number; items: number }> {
  let bytes = 0
  let items = 0
  const remove = async (path: string, roots: string[], check: () => boolean): Promise<void> => {
    if (!safeLeftoverDelete(path, roots) || !check()) return
    const before = await freeBytes()
    try {
      await rm(path, { recursive: true, force: true })
      const after = await freeBytes()
      if (Number.isFinite(before) && Number.isFinite(after)) bytes += Math.max(0, after - before)
      items++
    } catch {
      // In use or protected: leave it.
    }
  }
  const live = new Set(listSessions().map((s) => s.chatId))
  const owners = agentFolderOwners()
  const sizeOf: string[] = []
  for (const ws of getFullTree().flatMap((g) => g.workspaces)) {
    const project = ws.path
    // 1. The project's own .superagent (a real folder, never a link).
    const sa = join(project, '.superagent')
    if (lstatSync(sa, { throwIfNoEntry: false })?.isDirectory()) {
      for (const b of await buildOutputIn(sa)) {
        if (!leftoverStale(b, ps, now)) continue
        await remove(
          b.path,
          [sa],
          () => buildShape(b.path) !== null && recentTouch(b.path) <= now - LEFTOVER_IDLE_MS
        )
      }
    }
    // 2. Worktrees of closed agents: their build output and git-ignored rebuildable folders.
    const base = join(project, '.worktrees')
    let names: string[] = []
    try {
      names = readdirSync(base)
    } catch {
      names = []
    }
    for (const name of names) {
      const wt = join(base, name)
      if (!lstatSync(wt, { throwIfNoEntry: false })?.isDirectory()) continue
      const mine = owners.filter((c) => c.cwd === wt)
      if (mine.some((c) => live.has(c.id) || c.conductorClosedAt == null)) continue
      if (usedInProcess(wt, ps)) continue
      // Nobody can read it, so nobody can say what is only build output there.
      if (isRepoSet(wt) && hasLostRepos(wt)) continue
      for (const b of await buildOutputIn(wt, 5)) {
        if (!leftoverStale(b, ps, now)) continue
        await remove(b.path, [wt], () => buildShape(b.path) !== null)
      }
      const repos = isRepoSet(wt) ? setMembers(wt).map((m) => m.path) : [wt]
      for (const repo of repos) {
        const dirs: string[] = []
        for (const rel of REGENERABLE) dirs.push(rel)
        let subs: import('fs').Dirent[] = []
        try {
          subs = readdirSync(repo, { withFileTypes: true })
        } catch {
          continue
        }
        for (const e of subs) {
          if (
            !e.isDirectory() ||
            e.isSymbolicLink() ||
            e.name.startsWith('.') ||
            e.name === 'node_modules'
          )
            continue
          for (const rel of REGENERABLE) dirs.push(join(e.name, rel))
        }
        for (const rel of dirs) {
          const path = join(repo, rel)
          const st = lstatSync(path, { throwIfNoEntry: false })
          if (!st?.isDirectory() || st.isSymbolicLink()) continue
          if (now - (await recentTouchAsync(path, 2)) < LEFTOVER_IDLE_MS) continue
          // Git must say it is ignored: then it is not work.
          if ((await sh('/usr/bin/git', ['check-ignore', '-q', rel], repo)).code !== 0) continue
          await remove(path, [wt], () => true)
        }
      }
    }
    // 3. Rescue copies.
    const copies = await rescueCopies(project)
    if (!copies.length) continue
    sizeOf.push(join(project, '.superagent', 'from-agents'))
    let branches: string[] | null | undefined
    for (const copy of copies) {
      if (now - copy.mtimeMs < 14 * DAY) continue
      if (branches === undefined) branches = await rescueBranchesOf(project)
      if (branches === null) break
      const owner = owners.find((c) => c.cwd === join(base, copy.base)) ?? null
      const facts: RescueFacts = {
        owner: owner && {
          closed: owner.conductorClosedAt != null,
          live: live.has(owner.id),
          ticket: owner.ticketNumber,
          title: owner.title ?? ''
        },
        worktreeExists: existsSync(join(base, copy.base)),
        rescueBranches: branches,
        unpushed: null
      }
      // git only for copies that pass everything else.
      if (!rescueVerdict(copy, { ...facts, unpushed: false }, now).remove) continue
      facts.unpushed = await unpushedIn(copy.path)
      if (!rescueVerdict(copy, facts, now).remove) continue
      await remove(copy.path, [join(project, '.superagent', 'from-agents')], () => true)
    }
  }
  await measureRescue(sizeOf, now)
  return { bytes, items }
}

function usedInProcess(dir: string, ps: string): boolean {
  return ps.includes(dir + '/') || ps.includes(dir + ' ') || ps.endsWith(dir)
}

/** `du` of every project's from-agents, niced; one figure for Settings → Advanced. */
async function measureRescue(dirs: string[], now: number): Promise<void> {
  let kb = 0
  let copies = 0
  for (const d of dirs) {
    const r = await sh('/usr/bin/nice', ['-n', '19', '/usr/bin/du', '-sk', d])
    kb += Number(r.out.split(/\s/)[0]) || 0
    try {
      copies += readdirSync(d).filter((n) => !n.startsWith('.')).length
    } catch {
      // gone
    }
  }
  const size: RescueSize = { bytes: kb * 1024, copies, at: now }
  kvSet(RESCUE_KEY, JSON.stringify(size))
  broadcastToWindows('disk:rescue-size', size)
}

function rescueSize(): RescueSize | null {
  try {
    return JSON.parse(kvGet(RESCUE_KEY) ?? 'null')
  } catch {
    return null
  }
}

let measuring = false

/** Settings asks: measure in the background when the figure is missing or 6 h old (read-only). */
function refreshRescueSize(): void {
  const known = rescueSize()
  if (measuring || (known && Date.now() - known.at < 6 * 3_600_000)) return
  measuring = true
  const dirs = getFullTree()
    .flatMap((g) => g.workspaces)
    .map((ws) => join(ws.path, '.superagent', 'from-agents'))
    .filter((d) => lstatSync(d, { throwIfNoEntry: false })?.isDirectory())
  void measureRescue(dirs, Date.now()).finally(() => (measuring = false))
}

async function keptList(): Promise<import('./conductor-cleanup').KeptWorktree[]> {
  try {
    return (await import('./conductor-cleanup')).keptWorktrees()
  } catch {
    return []
  }
}

/**
 * Empties git-ignored `.log` files of 1 GB or more in every project and agent folder (two levels
 * down, so a repo set's members too). Every tick, busy Mac or not: a looping emulator writes GBs a
 * minute. Truncated, never deleted, so a process still writing keeps working.
 */
async function emptyRunawayLogs(): Promise<number> {
  let freed = 0
  const dirs: string[] = []
  for (const ws of getFullTree().flatMap((g) => g.workspaces)) {
    dirs.push(ws.path)
    const base = join(ws.path, '.worktrees')
    try {
      for (const n of readdirSync(base)) dirs.push(join(base, n))
    } catch {
      // no worktrees
    }
  }
  for (const dir of new Set(dirs)) {
    for (const log of await runawayLogs(dir)) {
      // Only what git ignores: never a tracked file, never a folder outside git.
      if (
        (await sh('/usr/bin/git', ['check-ignore', '-q', basename(log)], dirname(log))).code !== 0
      )
        continue
      try {
        const size = statSync(log).blocks * 512
        await truncate(log, 0)
        freed += size
        console.log(`[disk-sweep] emptied runaway log ${log} (${(size / 1024 ** 3).toFixed(1)} GB)`)
      } catch {
        // gone or not ours
      }
    }
  }
  return freed
}

async function tick(): Promise<void> {
  if (!autoCleanEnabled()) return
  await emptyRunawayLogs().catch(() => 0)
  const d = await diskNow()
  if (diskLow(d.free, d.total)) {
    const note = await sweep('low-disk', true)
    await noticeLowDisk(note?.bytes ?? 0).catch(() => undefined)
    if (note) return
  }
  const last = Number(kvGet(LAST_KEY) ?? 0)
  if (Date.now() - last >= DAY) {
    await sweep('daily', false)
    return
  }
  // Agents' leftovers (build output idle 3 h, old rescue copies): every 3 hours.
  const lastLeft = Number(kvGet(LEFT_KEY) ?? 0)
  if (Date.now() - lastLeft >= 3 * 3_600_000) await sweep('leftovers', false)
}

export function registerDiskSweepIpc(): void {
  ipcMain.handle('disk:auto-clean', async () => {
    refreshRescueSize()
    return {
      enabled: autoCleanEnabled(),
      ...(await diskNow()),
      totalFreed: Number(kvGet(TOTAL_KEY) ?? 0),
      rescue: rescueSize(),
      kept: await keptList(),
      last: ((): SweepNote | null => {
        try {
          return JSON.parse(kvGet(NOTE_KEY) ?? 'null')
        } catch {
          return null
        }
      })()
    }
  })
  ipcMain.handle('disk:set-auto-clean', (_e, on: boolean) => setAutoClean(!!on))
  ipcMain.handle('disk:clean-now', async () => {
    const note = await sweep('manual', true)
    // What is left is measured behind the answer (sizes take a while) and sent as `disk:biggest`.
    const measuring = cleanHome() !== null
    void refreshBiggest(true)
    return { note, skipped: note === null, measuring }
  })
  if (inert()) return
  // Let startup settle before the first look.
  // The rules first, then a look at whether the clean-up agent has a reason to run (cleanup-agent.ts).
  const round = (): void =>
    void tick()
      .then(async () => (await import('./cleanup-agent')).considerCleanupAgent())
      .catch(() => undefined)
  setTimeout(round, 5 * 60_000).unref()
  setInterval(round, CHECK_MS).unref()
}
