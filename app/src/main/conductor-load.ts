import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { availableParallelism, cpus, loadavg } from 'node:os'
import {
  isBusy,
  isWarm,
  nextFromQueue,
  type AgentJob,
  type LoadSample,
  type OutsideJob
} from '../shared/conductor-load'
import { crashReporterCpu, findHeavy, parsePs, type SimOwner } from '../shared/mac-procs'
import { AGENT_LIMITS, agentRoom, createBusyLatch, memoryTight, loadDuringCrashStorm, type Room } from '../shared/load-policy'
import { availableMbFromVmStat, pressureFromLevel, type MacMemory } from '../shared/mac-memory'

/**
 * The Conductor's view of the Mac (shared/conductor-load.ts has the rules): the load, the agents'
 * heavy jobs (from the heavy-job gate, through a probe so this has no Electron), heavy work outside
 * Superagent (one `ps`, in the background, only while the Mac is loaded), and the spawns held until
 * the load drops.
 */

const CORES = availableParallelism?.() ?? cpus().length

/**
 * The load, or a test's stand-in: COVE_E2E_LOAD names a file holding the one-minute load (read each
 * time, so a spec can make the Mac busy and then calm); any other test run (COVE_USER_DATA) reads as
 * calm. Test-only variables are stripped from a packaged build (harden.ts).
 */
const latch = createBusyLatch()
const latched = (s: LoadSample): LoadSample => {
  const byLoad = latch(s)
  return { ...s, busy: byLoad || memoryTight(macMemory()) }
}

export function loadSample(): LoadSample {
  return latched(rawSample())
}

function rawSample(): LoadSample {
  const fake = process.env.COVE_E2E_LOAD
  if (fake) {
    try {
      const [l, c] = readFileSync(fake, 'utf8').trim().split(/\s+/)
      const load1 = parseFloat(l)
      if (Number.isFinite(load1)) return { load1, cores: parseInt(c, 10) || CORES }
    } catch {
      // no file yet: calm
    }
    return { load1: 0, cores: CORES }
  }
  // Any other test run is calm: a spec must not pass or fail with the load of the Mac it runs on.
  if (process.env.COVE_USER_DATA) return { load1: 0, cores: CORES }
  return { ...loadDuringCrashStorm({ load1: loadavg()[0], cores: CORES }, reporterCpu()) }
}

// ---- the crash reporter: a storm of crash reports counts as a busy Mac ----------------------------

const CRASH_EVERY_MS = 15_000
let crashCache = { at: 0, cpu: 0 }
let crashRunning = false

/** CPU the crash reporter uses, from a small `ps` read in the background (never waits for it). */
function reporterCpu(): number {
  if (process.env.VITEST || process.platform !== 'darwin') return 0
  if (!crashRunning && Date.now() - crashCache.at > CRASH_EVERY_MS) {
    crashRunning = true
    execFile('/bin/ps', ['-axo', 'pcpu=,comm='], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 }, (err, out) => {
      crashRunning = false
      crashCache = { at: Date.now(), cpu: err ? 0 : crashReporterCpu(out) }
    })
  }
  return crashCache.cpu
}

/** What the gate knows, handed in by its wiring (governor.ts): who holds or waits for a slot. */
export interface GateView {
  jobs: () => {
    chatId: string
    kind: string
    state: 'running' | 'waiting'
    since: number
    /** It waited the longest a job waits and was let through anyway. */
    late?: boolean
  }[]
  /** "Hold back agents when the Mac is busy" (Settings → Advanced); on when there is no gate. */
  holdBack: () => boolean
  /** "Most agents working at once" (Settings → Advanced): null is no limit. */
  ceiling?: () => number | null
}
let gateView: GateView = { jobs: () => [], holdBack: () => true }
export function setGateView(v: GateView): void {
  gateView = v
}
export function gateJobs(): ReturnType<GateView['jobs']> {
  try {
    return gateView.jobs()
  } catch {
    return []
  }
}
export function holdBackOn(): boolean {
  try {
    return gateView.holdBack()
  } catch {
    return true
  }
}

/** The person's ceiling on working agents (Settings), or the default before the governor is wired. */
export function agentCeiling(): number | null {
  try {
    return gateView.ceiling ? gateView.ceiling() : AGENT_LIMITS.ceilingDefault
  } catch {
    return AGENT_LIMITS.ceilingDefault
  }
}

/**
 * Memory as macOS counts it (shared/mac-memory.ts): free + cached files + purgeable from `vm_stat`, and the
 * kernel's pressure level from sysctl. Electron's `getSystemMemoryInfo().free` and `os.freemem()` count
 * only never-used pages, which macOS keeps near zero on purpose: on 2026-12-03 they held agents with
 * "0.2 GB free" on a 48 GB Mac with 11.5 GB cached and the pressure green.
 *
 * Read in the background at most every MEM_EVERY_MS (vm_stat and sysctl take a few ms); the first call
 * reads once in line so the gate never starts blind. A test names the available MB in COVE_E2E_FREEMEM
 * (and the level in COVE_E2E_MEMPRESSURE: 1, 2 or 4); any other test run reads as plenty. Null when
 * unknown: no memory gate.
 */
const MEM_EVERY_MS = 10_000
let memCache: { at: number; mem: MacMemory | null } | null = null
let memRunning = false

function readMemSync(): MacMemory | null {
  try {
    const vm = execFileSync('/usr/bin/vm_stat', { encoding: 'utf8', timeout: 2000 })
    const lvl = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
      encoding: 'utf8',
      timeout: 2000
    })
    return toMemory(vm, lvl)
  } catch {
    return null
  }
}

function toMemory(vm: string, level: string | null): MacMemory | null {
  const availableMb = availableMbFromVmStat(vm)
  if (availableMb == null) return null
  return { availableMb, pressure: pressureFromLevel(level) }
}

function refreshMem(): void {
  if (memRunning) return
  memRunning = true
  execFile('/usr/bin/vm_stat', { timeout: 3000 }, (err, vm) => {
    if (err) {
      memRunning = false
      memCache = { at: Date.now(), mem: null }
      return
    }
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 3000 }, (e2, lvl) => {
      memRunning = false
      memCache = { at: Date.now(), mem: toMemory(String(vm), e2 ? null : String(lvl)) }
    })
  })
}

export function macMemory(): MacMemory | null {
  const fake = process.env.COVE_E2E_FREEMEM
  if (fake) {
    const n = parseFloat(fake)
    if (Number.isFinite(n))
      return { availableMb: n, pressure: pressureFromLevel(process.env.COVE_E2E_MEMPRESSURE) ?? 'normal' }
  }
  if (process.env.COVE_USER_DATA || process.env.VITEST) return { availableMb: 64 * 1024, pressure: 'normal' }
  if (process.platform !== 'darwin') return null
  if (!memCache) memCache = { at: Date.now(), mem: readMemSync() }
  else if (Date.now() - memCache.at > MEM_EVERY_MS) refreshMem()
  return memCache.mem
}

/** May one more agent start now? `active` = agents of the project working now (see agentRoom). */
export function roomNow(active: number, now?: boolean): Room {
  return agentRoom({
    active,
    ceiling: agentCeiling(),
    sample: loadSample(),
    holdBack: holdBackOn(),
    memory: macMemory(),
    now
  })
}

/** Whose a booted simulator is (by UDID): set by index.ts from simulator.ts (a big graph, kept out). */
let simOwnerProbe: (udid: string) => { chatId: string; name?: string } | null = () => null
export function setSimOwnerProbe(fn: typeof simOwnerProbe): void {
  simOwnerProbe = fn
}

// ---- outside heavy work: one ps, in the background, while the Mac is loaded -----------------------

const PS_EVERY_MS = 20_000
let psCache: { at: number; text: string } | null = null
let psRunning = false

function refreshPs(): void {
  if (psRunning || process.env.VITEST) return
  psRunning = true
  execFile(
    '/bin/ps',
    ['-axo', 'pid=,ppid=,pcpu=,args='],
    { maxBuffer: 8 * 1024 * 1024, timeout: 5000 },
    (err, stdout) => {
      psRunning = false
      if (!err) psCache = { at: Date.now(), text: stdout }
    }
  )
}

/** A test hands in its own listing (COVE_E2E_PS names a file in `ps` format). */
function psText(): string | null {
  const fake = process.env.COVE_E2E_PS
  if (fake) {
    try {
      return readFileSync(fake, 'utf8')
    } catch {
      return null
    }
  }
  return psCache?.text ?? null
}

/**
 * Heavy work outside Superagent and the simulators this project's agents hold, from the last `ps`
 * (never waits for one: this runs in front of a message). Nothing while the Mac is not loaded.
 */
export function heavyProcs(
  sample: LoadSample,
  agentOf: (chatId: string) => string | null
): { outside: OutsideJob[]; agentSims: { who: string; cpu: number }[] } {
  if (!isWarm(sample)) return { outside: [], agentSims: [] }
  if (!process.env.COVE_E2E_PS && (!psCache || Date.now() - psCache.at > PS_EVERY_MS)) refreshPs()
  const text = psText()
  if (!text) return { outside: [], agentSims: [] }
  const owner = (udid: string): SimOwner | null => {
    const o = simOwnerProbe(udid)
    if (!o) return null
    const who = agentOf(o.chatId)
    return who ? { agent: who, name: o.name } : { otherProject: true, name: o.name }
  }
  return findHeavy(parsePs(text), process.pid, owner)
}

/** The agents' jobs as the state block names them (only this project's agents). */
export function agentJobs(agentOf: (chatId: string) => string | null): AgentJob[] {
  const out: AgentJob[] = []
  for (const j of gateJobs()) {
    const who = agentOf(j.chatId)
    if (who) out.push({ who, kind: j.kind, state: j.state, since: j.since })
  }
  return out
}

// ---- spawns held until the load drops -------------------------------------------------------------

export interface HeldSpawn {
  chatId: string
  workspaceId: string
  since: number
}

/**
 * The held spawns. The brief itself is kept by the caller (in the store, so a restart does not lose
 * it); this only decides when each one starts. One check every CHECK_MS while anything is held.
 */
export function createSpawnQueue(deps: {
  sample: () => LoadSample
  holdBack: () => boolean
  /** Send the held brief. Resolves when it was handed to the agent (or failed: it is dropped). */
  start: (s: HeldSpawn) => Promise<unknown>
  changed?: (workspaceId: string) => void
  now?: () => number
  checkMs?: number
  /** Fewer agents work than the Conductor allows in this project (conductor-capacity.ts). */
  room?: (workspaceId: string) => boolean
}): {
  hold: (s: Omit<HeldSpawn, 'since'> & { since?: number }) => number
  drop: (chatId: string) => boolean
  /** Start this one now (the person asked, or Main passed now: true). */
  release: (chatId: string) => Promise<boolean>
  held: (workspaceId?: string) => HeldSpawn[]
  isHeld: (chatId: string) => boolean
  check: () => Promise<void>
  stop: () => void
} {
  const now = deps.now ?? Date.now
  const queue: HeldSpawn[] = []
  let lastStartAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const arm = (): void => {
    if (timer || !queue.length) return
    timer = setTimeout(() => {
      timer = null
      void api.check().finally(arm)
    }, deps.checkMs ?? 10_000)
    timer.unref?.()
  }
  const take = (chatId: string): HeldSpawn | null => {
    const i = queue.findIndex((q) => q.chatId === chatId)
    return i < 0 ? null : queue.splice(i, 1)[0]
  }
  const api = {
    hold(s: Omit<HeldSpawn, 'since'> & { since?: number }): number {
      if (!queue.some((q) => q.chatId === s.chatId))
        queue.push({ chatId: s.chatId, workspaceId: s.workspaceId, since: s.since ?? now() })
      deps.changed?.(s.workspaceId)
      arm()
      return queue.filter((q) => q.workspaceId === s.workspaceId).length
    },
    drop(chatId: string): boolean {
      const q = take(chatId)
      if (q) deps.changed?.(q.workspaceId)
      return !!q
    },
    async release(chatId: string): Promise<boolean> {
      const q = take(chatId)
      if (!q) return false
      lastStartAt = now()
      deps.changed?.(q.workspaceId)
      await deps.start(q)
      return true
    },
    held: (workspaceId?: string): HeldSpawn[] =>
      queue.filter((q) => !workspaceId || q.workspaceId === workspaceId).map((q) => ({ ...q })),
    isHeld: (chatId: string): boolean => queue.some((q) => q.chatId === chatId),
    async check(): Promise<void> {
      if (!queue.length) return // the last one was started or dropped since this look was planned
      const next = nextFromQueue({
        queue,
        sample: deps.sample(),
        holdBack: deps.holdBack(),
        lastStartAt,
        now: now(),
        room: deps.room ? deps.room(queue.reduce((a, b) => (b.since < a.since ? b : a)).workspaceId) : true
      })
      if (next) await api.release(next.chatId)
    },
    stop(): void {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
  return api
}

export { isBusy }
