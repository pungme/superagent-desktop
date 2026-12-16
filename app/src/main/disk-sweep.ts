import { execFile } from 'child_process'
import { Notification, ipcMain } from 'electron'
import { readdirSync, statSync } from 'fs'
import { rm, statfs } from 'fs/promises'
import os from 'os'
import { join } from 'path'
import { listSessions } from './agent'
import { kvGet, kvSet, getFullTree, listAllChats } from './store'
import { broadcastToWindows } from './util'
import {
  diskLow,
  diskRoomy,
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
 * Only regenerable things: stale Xcode DerivedData folders, old simulator
 * logs, old screenshots in the temp folder, and node_modules / build folders
 * (git-ignored) of worktrees nobody works in. Never the app's database,
 * anything in a .superagent folder, credentials, or a worktree's tracked files.
 */

const KEY = 'disk.autoClean'
const LAST_KEY = 'disk.lastSweep'
const NOTE_KEY = 'disk.lastNote'
const TOTAL_KEY = 'disk.totalFreed'
const CHECK_MS = 10 * 60_000
const DAY = 24 * 3_600_000

export interface SweepNote {
  at: number
  bytes: number
  items: number
  why: 'low-disk' | 'daily' | 'manual'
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

async function freeBytes(): Promise<number> {
  return (await diskNow()).free
}

async function busy(): Promise<{ build: boolean; loaded: boolean }> {
  const ps = await sh('/bin/ps', ['-axo', 'command='])
  const loaded = os.loadavg()[0] / Math.max(1, os.cpus().length) > 0.7
  return { build: buildRunning(ps.out), loaded }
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
    if (why === 'daily' && state.loaded) return null

    const mode: SweepMode = { aggressive }
    const now = Date.now()
    const home = os.homedir()
    const dd = join(home, 'Library', 'Developer', 'Xcode', 'DerivedData')
    const simLogs = join(home, 'Library', 'Logs', 'CoreSimulator')
    const tmps = ['/tmp', '/private/tmp'].filter((t, i, a) => a.indexOf(t) === i)
    const uid = process.getuid?.() ?? null
    const copies = join(home, 'Library', 'Caches', 'SuperAgent', 'data-copies')
    const roots = [dd, simLogs, copies, join(home, '.npm'), join(home, '.cache'), join(home, 'Library', 'Caches'), ...tmps]

    const jobs: Candidate[] = [
      ...derivedDataCandidates(dd),
      ...simLogCandidates(simLogs),
      ...dataCopyCandidates(copies),
      ...pkgCacheCandidates(home),
      ...tmps.flatMap((t) => tmpShotCandidates(t, uid))
    ]

    // Worktrees of closed agents: only their git-ignored, rebuildable folders.
    const live = new Set(listSessions().map((s) => s.chatId))
    const chats = listAllChats()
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
    let bytes = 0
    let items = 0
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
    if (items === 0) return null
    kvSet(TOTAL_KEY, String(Number(kvGet(TOTAL_KEY) ?? 0) + bytes))
    const note: SweepNote = { at: now, bytes, items, why }
    kvSet(NOTE_KEY, JSON.stringify(note))
    broadcastToWindows('disk:swept', note)
    // One quiet line when the disk was low, so nobody wonders where the space came from.
    if (why === 'low-disk' && bytes > 1024 ** 3 && Notification.isSupported())
      new Notification({
        title: 'Superagent cleaned up',
        body: `Freed ${(bytes / 1024 ** 3).toFixed(1)} GB of build junk because the disk was low.`,
        silent: true
      }).show()
    return note
  } finally {
    running = false
  }
}

async function tick(): Promise<void> {
  if (!autoCleanEnabled()) return
  const d = await diskNow()
  if (diskLow(d.free, d.total)) {
    if (await sweep('low-disk', true)) return
  }
  const last = Number(kvGet(LAST_KEY) ?? 0)
  if (Date.now() - last >= DAY) await sweep('daily', false)
}

export function registerDiskSweepIpc(): void {
  ipcMain.handle('disk:auto-clean', async () => ({
    enabled: autoCleanEnabled(),
    ...(await diskNow()),
    totalFreed: Number(kvGet(TOTAL_KEY) ?? 0),
    last: ((): SweepNote | null => {
      try {
        return JSON.parse(kvGet(NOTE_KEY) ?? 'null')
      } catch {
        return null
      }
    })()
  }))
  ipcMain.handle('disk:set-auto-clean', (_e, on: boolean) => {
    kvSet(KEY, on ? '1' : '0')
    return !!on
  })
  ipcMain.handle('disk:clean-now', async () => {
    const note = await sweep('manual', true)
    return { note, skipped: note === null }
  })
  if (inert()) return
  // Let startup settle before the first look.
  setTimeout(() => void tick(), 5 * 60_000).unref()
  setInterval(() => void tick(), CHECK_MS).unref()
}
