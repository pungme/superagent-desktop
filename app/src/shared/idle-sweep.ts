/**
 * Superagent stops idle leftovers by itself (2026-12-09, "i thought we do these automatically?"): the Mac was
 * swapping with three Android emulators (5-6 GB each, one up for a day) and idle dev servers left by other
 * projects' agents, which the Conductor only listed as "unclaimed" with a Stop button.
 *
 * What it stops, with no ask:
 *  - an Android emulator (qemu-system-*, and the `emulator` launcher) whose CPU use stayed under
 *    EMULATOR_QUIET_PCT for 30 minutes (10 when the Mac is short of memory, then only the biggest per sweep);
 *  - a service emulator (Firestore and the like, `isServiceEmulator`) with everything it started, from an agent's
 *    folder (`.worktrees/…`, or a project's `.superagent/…`) or owned by an agent that is not working, when the
 *    whole group stayed under EMULATOR_QUIET_PCT for 30 minutes (10 when short of memory) and nothing outside the
 *    group is connected to it;
 *  - a dev server or watcher (node, python http.server, …) that runs from an agent worktree folder
 *    (`.worktrees/…`) and stayed under SERVER_QUIET_PCT for 30 minutes.
 * Only when no agent holds a record of it (the reclaimer's ledger), it is not under Superagent's own process
 * tree, and no live agent session works in that folder (a service emulator an agent owns goes by that agent's state).
 * Never: anything with CPU in use, the person's own apps (Android Studio's emulator, servers outside agent
 * worktrees), simulators and Xcode (sim rules), anything an agent owns.
 * Pure: main/agent-reclaim.ts samples `ps`, kills, and writes the log line.
 */

import { classify, isServiceEmulator } from './agent-leftovers'
import { devRuntime, type Connection, type ProcRow } from './agent-processes'

export const QUIET_FOR_MS = 30 * 60_000
export const QUIET_FOR_PRESSURE_MS = 10 * 60_000
/** % of one core, averaged between two samples ≥ MIN_SAMPLE_MS apart (ps's CPU time has 1 s resolution). */
export const EMULATOR_QUIET_PCT = 5
export const SERVER_QUIET_PCT = 2
const MIN_SAMPLE_MS = 30_000
/** Below this much available memory (MB) the Mac counts as short, whatever the kernel's level says. */
export const LOW_AVAILABLE_MB = 2048

export type IdleKind = 'emulator' | 'devserver' | 'service'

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
    return p ? now - (kind === 'devserver' ? p.srv : p.emu) : 0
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
  /** The agent that started it (service emulators only). */
  owner?: string
  /** The first of its group (what was started); the others are its children. */
  root?: boolean
}

export function underPressure(mem: { availableMb: number; pressure?: string | null } | null): boolean {
  return !!mem && ((!!mem.pressure && mem.pressure !== 'normal') || mem.availableMb < LOW_AVAILABLE_MB)
}

/**
 * Somebody has a page of this server open: a connection to one of its ports (a dev server's page keeps one for
 * reloads), or a tab in Superagent's browser. `connections` null = nobody could say, which counts as open.
 */
export function pageOpen(pid: number, ports: number[], c: { connections?: Connection[] | null; openPorts?: ReadonlySet<number> }): boolean {
  if (!ports.length) return false
  if (c.connections === null) return true
  const at = (a: string): number => Number(a.slice(a.lastIndexOf(':') + 1))
  return (
    ports.some((p) => c.openPorts?.has(p)) ||
    !!c.connections?.some((x) => x.pid === pid && ports.includes(at(x.local)))
  )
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
  /** Those of them whose agent is working right now; left out = all of them. */
  workingFolders?: string[]
  pressure: boolean
  selfPid: number
  /** The owner's turn runs, or it waits on an approval or a build slot. Unknown counts as working. */
  ownerWorking?: (chatId: string) => boolean
  /** Open TCP connections; null when they could not be read (then no service emulator goes). */
  connections?: Connection[] | null
  /** Local ports of pages open in Superagent's own browser. */
  openPorts?: ReadonlySet<number>
  /** Real memory in MB per pid, where known (`ps` leaves out what was swapped away). */
  realMb?: ReadonlyMap<number, number>
  /** Another quiet time than the sweep's own (the clean-up agent's 10 minutes, only while memory is short). */
  limitMs?: number
}): IdleStop[] {
  const byPid = new Map(input.rows.map((r) => [r.pid, r]))
  const underOwnApp = (r: ProcRow): boolean => {
    for (let p = byPid.get(r.ppid), n = 0; p && n < 30; p = byPid.get(p.ppid), n++) if (OWN_APP.test(p.args)) return true
    return false
  }
  const inBusy = (cwd: string): boolean =>
    input.busyFolders.some((b) => b && (cwd === b || cwd.startsWith(b + '/') || b.startsWith(cwd + '/')))
  const out: IdleStop[] = serviceStops(input, byPid, inBusy)
  for (const r of input.rows) {
    if (isServiceEmulator(r.args)) continue // judged above, with its whole group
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
      if (pageOpen(r.pid, ports, input)) continue
      kind = 'devserver'
      folder = cwd
    }
    if (!kind) continue
    const limit =
      input.limitMs ?? (kind === 'emulator' && input.pressure ? QUIET_FOR_PRESSURE_MS : QUIET_FOR_MS)
    const quiet = input.clock.quietMs(r, kind, input.now)
    if (quiet < limit) continue
    out.push({ pid: r.pid, start: r.start, kind, memMb: Math.round(r.rssKb / 1024), quietMin: Math.floor(quiet / 60_000), folder, args: r.args.slice(0, 600) })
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

/**
 * Service emulators that are due, each with everything it started: `firebase emulators:start` runs java, and
 * stopping the parent stops the child, so one busy or connected member keeps them all.
 */
const AGENT_PLACE = /\/\.(?:worktrees|superagent)\//

function serviceStops(
  input: Parameters<typeof decideIdleStops>[0],
  byPid: Map<number, ProcRow>,
  inBusy: (cwd: string) => boolean
): IdleStop[] {
  const conns = input.connections
  if (!conns) return []
  const kids = new Map<number, ProcRow[]>()
  for (const r of input.rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r])
  const underAnother = (r: ProcRow): boolean => {
    for (let p = byPid.get(r.ppid), n = 0; p && n < 30; p = byPid.get(p.ppid), n++)
      if (isServiceEmulator(p.args)) return true
    return false
  }
  // A Conductor's Main lives in the project folder for good, so its open session would keep everything under it
  // for ever (an emulator sat 10 hours that way): from the project folder only a working agent counts.
  const working = input.workingFolders
  const agentAt = (cwd: string): boolean =>
    working === undefined
      ? inBusy(cwd)
      : input.busyFolders.some(
          (b) =>
            b &&
            (cwd === b || b.startsWith(cwd + '/') || (cwd.startsWith(b + '/') && (AGENT_PLACE.test(b + '/') || working.includes(b))))
        )
  const pidAt = new Map(conns.map((c) => [`${c.local}|${c.remote}`, c.pid]))
  const limit = input.limitMs ?? (input.pressure ? QUIET_FOR_PRESSURE_MS : QUIET_FOR_MS)
  const out: IdleStop[] = []
  for (const root of input.rows) {
    if (!isServiceEmulator(root.args) || underAnother(root)) continue
    const group: ProcRow[] = []
    for (const stack = [root]; stack.length; ) {
      const r = stack.pop()!
      group.push(r)
      stack.push(...(kids.get(r.pid) ?? []))
    }
    const pids = new Set(group.map((r) => r.pid))
    if (pids.has(input.selfPid) || root.pid <= 1) continue
    const owners = [...new Set(group.map((r) => input.ownerOf(r)).filter((o): o is string => !!o))]
    const cwd = input.cwdOf(root.pid)
    if (owners.length) {
      if (owners.length > 1 || (input.ownerWorking?.(owners[0]) ?? true)) continue
    } else {
      // Nobody's on record: only from a folder that is an agent's by its place, with no agent in it.
      if (input.ours.has(root.pid)) continue
      if (!cwd || !AGENT_PLACE.test(cwd + '/') || agentAt(cwd)) continue
    }
    const quiet = Math.min(...group.map((r) => input.clock.quietMs(r, 'service', input.now)))
    if (quiet < limit || group.some((r) => r.cpu >= EMULATOR_QUIET_PCT)) continue
    // Somebody else is connected (a page, an app under test): it is in use, however quiet.
    const used = conns.some((c) => {
      if (!pids.has(c.pid)) return false
      const peer = pidAt.get(`${c.remote}|${c.local}`)
      return peer === undefined || !pids.has(peer)
    })
    if (used) continue
    for (const r of group)
      out.push({
        pid: r.pid,
        start: r.start,
        kind: 'service',
        memMb: input.realMb?.get(r.pid) ?? Math.round(r.rssKb / 1024),
        quietMin: Math.floor(quiet / 60_000),
        folder: cwd ?? undefined,
        args: r.args.slice(0, 600),
        ...(owners[0] ? { owner: owners[0] } : {}),
        ...(r === root ? { root: true } : {})
      })
  }
  return out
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
  const services = gone.filter((s) => s.kind === 'service' && s.root).length
  if (services) bits.push(`${services} idle test emulator${services === 1 ? '' : 's'}`)
  if (servers.length) bits.push(`${servers.length} idle dev server${servers.length === 1 ? '' : 's'} from agent folders`)
  const mb = gone.reduce((n, s) => n + s.memMb, 0)
  const freed = mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`
  return `Stopped ${bits.length > 2 ? `${bits.slice(0, -1).join(', ')} and ${bits.at(-1)}` : bits.join(' and ')}, freed ${freed}.`
}
