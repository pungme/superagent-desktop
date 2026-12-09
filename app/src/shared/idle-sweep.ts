/**
 * Superagent stops idle leftovers by itself (2026-12-09, "i thought we do these automatically?"): the Mac was
 * swapping with three Android emulators (5-6 GB each, one up for a day) and idle dev servers left by other
 * projects' agents, which the Conductor only listed as "unclaimed" with a Stop button.
 *
 * What it stops, with no ask:
 *  - an Android emulator (qemu-system-*, and the `emulator` launcher) whose CPU use stayed under
 *    EMULATOR_QUIET_PCT for 30 minutes (10 when the Mac is short of memory, then only the biggest per sweep);
 *  - a dev server or watcher (node, python http.server, …) that runs from an agent worktree folder
 *    (`.worktrees/…`) and stayed under SERVER_QUIET_PCT for 30 minutes.
 * Only when no agent holds a record of it (the reclaimer's ledger), it is not under Superagent's own process
 * tree, and no live agent session works in that folder.
 * Never: anything with CPU in use, the person's own apps (Android Studio's emulator, servers outside agent
 * worktrees), simulators and Xcode (sim rules), anything an agent owns.
 * Pure: main/agent-reclaim.ts samples `ps`, kills, and writes the log line.
 */

import { classify } from './agent-leftovers'
import { devRuntime, type ProcRow } from './agent-processes'

export const QUIET_FOR_MS = 30 * 60_000
export const QUIET_FOR_PRESSURE_MS = 10 * 60_000
/** % of one core, averaged between two samples ≥ MIN_SAMPLE_MS apart (ps's CPU time has 1 s resolution). */
export const EMULATOR_QUIET_PCT = 5
export const SERVER_QUIET_PCT = 2
const MIN_SAMPLE_MS = 30_000
/** Below this much available memory (MB) the Mac counts as short, whatever the kernel's level says. */
export const LOW_AVAILABLE_MB = 2048

export type IdleKind = 'emulator' | 'devserver'

const key = (r: { pid: number; start: string }): string => `${r.pid}@${r.start}`

/** Remembers since when each process stayed under the CPU thresholds (a rate, not "no CPU at all"). */
export class QuietClock {
  private seen = new Map<string, { cpuSec: number; at: number; emu: number; srv: number }>()
  update(rows: ProcRow[], now: number): void {
    const live = new Set<string>()
    for (const r of rows) {
      const k = key(r)
      live.add(k)
      const p = this.seen.get(k)
      if (!p) {
        this.seen.set(k, { cpuSec: r.cpuSec, at: now, emu: now, srv: now })
        continue
      }
      const dt = now - p.at
      if (dt < MIN_SAMPLE_MS) continue
      const pct = ((r.cpuSec - p.cpuSec) / (dt / 1000)) * 100
      if (pct >= EMULATOR_QUIET_PCT) p.emu = now
      if (pct >= SERVER_QUIET_PCT) p.srv = now
      p.cpuSec = r.cpuSec
      p.at = now
    }
    for (const k of [...this.seen.keys()]) if (!live.has(k)) this.seen.delete(k)
  }
  quietMs(r: { pid: number; start: string }, kind: IdleKind, now: number): number {
    const p = this.seen.get(key(r))
    return p ? now - (kind === 'emulator' ? p.emu : p.srv) : 0
  }
}

/** The Android emulator's QEMU process or its launcher. */
export function isEmulator(args: string): boolean {
  const exe = args.split(/\s+/)[0] ?? ''
  if (/(?:^|\/)qemu-system-[\w-]+$/.test(exe)) return /-avd\b|\/emulator\/|Android|\.android/i.test(args)
  return /(?:^|\/)emulator\/emulator(?:64)?$|(?:^|\/)emulator$/.test(exe) && /\s-avd\b/.test(args)
}

/** Something the person runs themselves: an IDE that owns the emulator. */
const OWN_APP = /Android Studio|IntelliJ|\/studio(?:\.sh)?\b|\bJetBrains\b/i

export interface IdleStop {
  pid: number
  start: string
  kind: IdleKind
  memMb: number
  quietMin: number
  folder?: string
  args: string
}

export function underPressure(mem: { availableMb: number; pressure?: string | null } | null): boolean {
  return !!mem && ((!!mem.pressure && mem.pressure !== 'normal') || mem.availableMb < LOW_AVAILABLE_MB)
}

/** What to stop now. Under pressure only the biggest emulator goes this time (the next sweep looks again). */
export function decideIdleStops(input: {
  rows: ProcRow[]
  now: number
  clock: QuietClock
  /** The reclaimer's ledger: an agent holds a record of it. */
  ownerOf: (p: { pid: number; start: string }) => string | null
  /** Superagent's own process tree (its agents' plumbing). */
  ours: ReadonlySet<number>
  listeners: Map<number, number[]>
  /** Working folder, asked for dev runtimes only. */
  cwdOf: (pid: number) => string | null
  /** Folders a live agent session works in. */
  busyFolders: string[]
  pressure: boolean
  selfPid: number
}): IdleStop[] {
  const byPid = new Map(input.rows.map((r) => [r.pid, r]))
  const underOwnApp = (r: ProcRow): boolean => {
    for (let p = byPid.get(r.ppid), n = 0; p && n < 30; p = byPid.get(p.ppid), n++) if (OWN_APP.test(p.args)) return true
    return false
  }
  const inBusy = (cwd: string): boolean =>
    input.busyFolders.some((b) => b && (cwd === b || cwd.startsWith(b + '/') || b.startsWith(cwd + '/')))
  const out: IdleStop[] = []
  for (const r of input.rows) {
    if (r.pid === input.selfPid || r.pid <= 1 || input.ours.has(r.pid) || input.ownerOf(r)) continue
    let kind: IdleKind | null = null
    let folder: string | undefined
    if (isEmulator(r.args)) {
      if (underOwnApp(r) || r.cpu >= EMULATOR_QUIET_PCT) continue
      kind = 'emulator'
    } else if (devRuntime(r.args)) {
      const ports = input.listeners.get(r.pid) ?? []
      const k = classify(r.args)
      if (!ports.length && k !== 'server' && k !== 'watcher') continue
      const cwd = input.cwdOf(r.pid)
      if (!cwd || !/\/\.worktrees\//.test(cwd + '/') || inBusy(cwd) || r.cpu >= SERVER_QUIET_PCT) continue
      kind = 'devserver'
      folder = cwd
    }
    if (!kind) continue
    const limit = kind === 'emulator' && input.pressure ? QUIET_FOR_PRESSURE_MS : QUIET_FOR_MS
    const quiet = input.clock.quietMs(r, kind, input.now)
    if (quiet < limit) continue
    out.push({ pid: r.pid, start: r.start, kind, memMb: Math.round(r.rssKb / 1024), quietMin: Math.floor(quiet / 60_000), folder, args: r.args.slice(0, 160) })
  }
  out.sort((a, b) => b.memMb - a.memMb)
  if (!input.pressure) return out
  // Short of memory: free the one biggest emulator (with its launcher), plus the servers that are due anyway.
  const emus = out.filter((s) => s.kind === 'emulator')
  const first = emus[0]
  const keepEmu = (s: IdleStop): boolean => {
    if (s.kind !== 'emulator') return true
    if (!first) return false
    // The launcher is the QEMU process's parent (or child): same AVD name.
    return s === first || avdOf(s.args) === avdOf(first.args)
  }
  return out.filter(keepEmu)
}

function avdOf(args: string): string {
  return /-avd\s+(\S+)/.exec(args)?.[1] ?? args
}

/** "Stopped 1 idle Android emulator and 2 idle dev servers from agent folders, freed 5.4 GB." */
export function stoppedLine(gone: IdleStop[]): string | null {
  if (!gone.length) return null
  // The launcher and its QEMU are one emulator: count the big one only.
  const emus = gone.filter((s) => s.kind === 'emulator')
  const servers = gone.filter((s) => s.kind === 'devserver')
  const emuCount = new Set(emus.map((s) => avdOf(s.args))).size
  const bits: string[] = []
  if (emuCount) bits.push(`${emuCount} idle Android emulator${emuCount === 1 ? '' : 's'}`)
  if (servers.length) bits.push(`${servers.length} idle dev server${servers.length === 1 ? '' : 's'} from agent folders`)
  const mb = gone.reduce((n, s) => n + s.memMb, 0)
  const freed = mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`
  return `Stopped ${bits.join(' and ')}, freed ${freed}.`
}
