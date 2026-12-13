import { execFile } from 'child_process'
import { ipcMain } from 'electron'
import { readdirSync, statSync } from 'fs'
import { rm, statfs } from 'fs/promises'
import os from 'os'
import { join } from 'path'
import { listSessions } from './agent'
import { kvGet, kvSet, getTree, listAllChats } from './store'
import { broadcastToWindows } from './util'
import {
  FREE_LOW,
  FREE_TARGET,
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
 * Runs when the disk is low (under ~40 GB free, checked every half hour) and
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
const CHECK_MS = 30 * 60_000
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

async function freeBytes(): Promise<number> {
  try {
    const s = await statfs(os.homedir())
    return s.bavail * s.bsize
  } catch {
    return Infinity
  }
}

async function sizeOf(path: string): Promise<number> {
  const r = await sh('/usr/bin/du', ['-sk', path])
  const kb = parseInt(r.out.split(/\s/)[0], 10)
  return Number.isFinite(kb) ? kb * 1024 : 0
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
    // A build may be reading DerivedData or a simulator log: wait for it.
    if (state.build) return null
    if (why === 'daily' && state.loaded) return null

    const mode: SweepMode = { aggressive }
    const now = Date.now()
    const home = os.homedir()
    const dd = join(home, 'Library', 'Developer', 'Xcode', 'DerivedData')
    const simLogs = join(home, 'Library', 'Logs', 'CoreSimulator')
    const tmps = ['/tmp', '/private/tmp'].filter((t, i, a) => a.indexOf(t) === i)
    const uid = process.getuid?.() ?? null
    const roots = [dd, simLogs, ...tmps]

    const jobs: Candidate[] = [
      ...derivedDataCandidates(dd),
      ...simLogCandidates(simLogs),
      ...tmps.flatMap((t) => tmpShotCandidates(t, uid))
    ]

    // Worktrees of closed agents: only their git-ignored, rebuildable folders.
    const live = new Set(listSessions().map((s) => s.chatId))
    const chats = listAllChats()
    for (const ws of getTree().flatMap((g) => g.workspaces)) {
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
    let need: number | null = null
    if (why === 'low-disk') need = Math.max(0, FREE_TARGET - (await freeBytes()))
    const stale = pickStale(jobs, mode, now)
    // Measure lazily: a low-disk sweep stops early, so do not du what it will not touch.
    const plan: { candidate: Candidate; bytes: number }[] = []
    let planned = 0
    for (const c of stale) {
      if (need !== null && planned >= need) break
      const b = await sizeOf(c.path)
      plan.push({ candidate: c, bytes: b })
      planned += b
    }

    let bytes = 0
    let items = 0
    for (const { candidate, bytes: b } of plan) {
      if (!safeToDelete(candidate.path, roots)) continue
      try {
        await rm(candidate.path, { recursive: true, force: true })
        bytes += b
        items++
      } catch {
        // In use or protected: leave it.
      }
    }
    kvSet(LAST_KEY, String(now))
    if (items === 0) return null
    const note: SweepNote = { at: now, bytes, items, why }
    kvSet(NOTE_KEY, JSON.stringify(note))
    broadcastToWindows('disk:swept', note)
    return note
  } finally {
    running = false
  }
}

async function tick(): Promise<void> {
  if (!autoCleanEnabled()) return
  if ((await freeBytes()) < FREE_LOW) {
    if (await sweep('low-disk', true)) return
  }
  const last = Number(kvGet(LAST_KEY) ?? 0)
  if (Date.now() - last >= DAY) await sweep('daily', false)
}

export function registerDiskSweepIpc(): void {
  ipcMain.handle('disk:auto-clean', () => ({
    enabled: autoCleanEnabled(),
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
