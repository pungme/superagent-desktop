/**
 * Every number that decides when agents wait for the Mac, in one place. Pure (no Electron), read by
 * the heavy-job gate (heavy-jobs.ts, heavy-gate.ts), the Conductor's load rules (conductor-load.ts),
 * the build-slot queue (conductor-watch.ts) and the cleanup jobs (conductor-cleanup.ts).
 *
 * History: #129/#141 (2026-11-29) set "busy" at 1.5 × cores and 2 heavy jobs at once (1 while busy),
 * (2026-12-15: busy lowered again to 1.5 × cores, calm below 1 ×, memory counts: at 2.5 × the gate woke up only at load 45
 * while the Mac already crawled at 35.) after six agents running tsc, vitest, Playwright and an iOS build at once took an 18-core Mac to
 * load 89. That was far too careful: at load 4 on 18 cores two jobs ran while six waited up to 7
 * minutes, and the cards flashed "Waiting for a build slot" all day. Now (2026-11-30):
 *  - no slot count at all unless the Mac is busy: typechecks, tests, lint, installs, app builds and
 *    headless e2e run at once;
 *  - busy at 2.5 × cores, calm again only below 1.5 × (hysteresis); while busy, about cores / 9 run
 *    at once (2 on 18 cores; "Heavy jobs at once" in Settings), 1 when overloaded (4 × cores: load 89 on 18 is 4.9 ×). A typecheck
 *    never waits;
 *  - ONE Xcode build and ONE e2e run that opens a window at a time (they fight for the screen, the
 *    simulator and every core), except on an idle Mac (load under 1 × cores), where nothing waits;
 *  - nothing waits more than 2 minutes (then it runs anyway, and its card says so), and a card says
 *    "Waiting for a build slot" only after 10 seconds, so a short queue never flashes.
 */

import { memoryText, type MacMemory } from './mac-memory'

export const LOAD_POLICY = {
  /** The Mac turns busy when the 1-minute load reaches this many times its cores. */
  busyRatio: 1.5,
  /** …and is calm again only once it falls below this (held spawns start, waiting agents go on). */
  calmRatio: 1,
  /** Over this the Mac is melting down: one heavy job at a time. */
  overloadRatio: 2,
  /** Under this the Mac is idle: nothing waits, not even a second Xcode build. */
  idleRatio: 1,
  /** Past a limit, on an idle Mac, one more job starts at most this often (the load lags). */
  burstGapMs: 5_000,
  /** A job never waits longer than this while the Mac is not busy: then it runs anyway, and its card says so. */
  maxWaitMs: 2 * 60_000,
  /**
   * …and this while it IS busy (2026-12-01: with 2 slots and five agents queued, every job ran "late"
   * after 2 min and the popover read "6 of 2 in use" at load 55). Still fail-open, never a wedge.
   */
  maxWaitBusyMs: 10 * 60_000,
  /**
   * …and this while the Mac is overloaded (2 × cores): 2026-12-16 the load went to 137 on 18 cores (a macOS
   * Contacts sync storm plus agents' lint runs, a du, a script) and jobs that had waited 10 minutes ran
   * "anyway" on top of it. Under overload a job waits much longer; it still never wedges for ever.
   */
  maxWaitOverloadMs: 30 * 60_000,
  /**
   * Between idle and busy, gated jobs start at most this often: the 1-minute load lags a burst, so
   * five agents starting e2e in the same breath at load 30 had the Mac at 70 before the latch knew.
   */
  warmGapMs: 8_000,
  /**
   * Heavy work under an agent that holds no slot (a script running xcodebuild, a video render, a
   * test runner the parser did not recognise) counts against the slots once its tree uses this much
   * CPU (% of one core), so the limit holds for jobs the gate never saw start.
   */
  untrackedCpu: 150,
  /** A waiting job shows on its card (and in the counts) only after this long. */
  showWaitMs: 10_000,
  /** Worth a line in Main's state block (and a look at `ps`) even when not busy. */
  warmRatio: 0.75,
  /** Heavy jobs at once while the Mac is busy (none limited otherwise): one per this many cores… */
  coresPerSlot: 9,
  /** …at least this many… */
  minSlots: 1,
  /** …and never more than this by default. */
  maxSlots: 8,
  /**
   * Capped across the whole Mac whatever the load (except idle): an Xcode build, and an e2e run that
   * opens a window (`e2e-window`), and e2e runs of any kind (`e2e`: each starts an Electron app and a
   * browser; on 2026-12-01 five agents ran headless suites at once, ~400% CPU between them).
   */
  kindCaps: { 'e2e-window': 1, e2e: 2, xcode: 1 } as Readonly<Record<string, number>>,
  /**
   * Simulators booted at once across all agents (each is a whole iOS, some 230 processes; on 2026-11-30
   * iPhone + iPad Pro + Duo with their widget extensions took the Mac to load 430–610). A boot past
   * the cap waits like an iOS build does: an idle agent's simulator is shut down to make room, else it
   * waits up to maxWaitMs and then boots anyway (fail-open). One while the Mac is busy.
   */
  simBootCap: 1,
  simBootCapBusy: 1,
  /**
   * Agents (and everything they start: builds, tests, simulators' tools) run at this nice value, so
   * under contention the window, WindowServer and the person's own apps go first. It costs nothing on a
   * Mac with room: nice only orders who runs when cores are short.
   */
  agentNice: 10,
  /**
   * macOS's crash reporter (ReportCrash / ReportCrashService) using this much CPU (% of one core, summed)
   * means a crash storm: every crashing process costs it a second or more, and a test run that crashes
   * 23 node workers kept it at full CPU for minutes (2026-12-13). While it lasts the Mac counts as busy,
   * so agents and heavy jobs wait for it to drain instead of piling on more work.
   */
  crashReporterCpu: 50,
  /**
   * Memory counts as busy too (2026-12-15, "superagent should be better at managing resources"): the kernel says
   * warn / critical, or less than this much can be handed out at once. Heavy jobs and new agents hold early,
   * before the Mac swaps, not when the load is already 40+.
   */
  tightMemoryMb: 2048,
  /**
   * An agent's test apps (Electron, Playwright / headless Chrome, dev servers, watchers) it started are
   * stopped this long after its turn ends, when it waits on nothing live (no background task, approval or
   * build slot): they sat 5+ minutes (the idle rule) burning 60-140 % CPU each for a finished agent.
   */
  testAppGraceMs: 6_000,
  /** Kinds that never wait for a slot (and do not take one). */
  ungated: ['typecheck'] as readonly string[]
} as const

/**
 * Agents at once (2026-12-02, "why limit to 4 agents?"). The old fixed cap of 4 working agents made a
 * ticket wait on a Mac at load 4 of 18 cores. Now an agent starts freely while the Mac has room and is
 * held only when the Mac is really busy (the same latch as the heavy-job gate: load vs cores) or short
 * of memory (each running `claude` is about agentRamMb). The ceiling is only a safety net, set in
 * Settings → Advanced → "Most agents working at once".
 */
export const AGENT_LIMITS = {
  /** The ceiling by default: past this many working agents in a project a start waits. */
  ceilingDefault: 12,
  ceilingMin: 2,
  ceilingMax: 30,
  /** One running agent's `claude` process, MB (measured ~250 on the person's Mac). */
  agentRamMb: 250,
  /**
   * Available memory (free + cached files + purgeable, as macOS counts it: shared/mac-memory.ts) that
   * must stay after one more agent starts, MB. Never "free" pages alone: macOS keeps those near zero.
   */
  ramHeadroomMb: 1024
} as const

/** What Settings offers (anything stored in between is shown too). */
export const AGENT_CEILING_CHOICES: readonly number[] = [2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 30]

/** The ceiling as stored: a whole number from ceilingMin to ceilingMax, or 'none'. Anything else: the default. */
export function parseCeiling(raw: unknown): number | 'none' {
  if (raw === 'none') return 'none'
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(n)) return AGENT_LIMITS.ceilingDefault
  return Math.min(AGENT_LIMITS.ceilingMax, Math.max(AGENT_LIMITS.ceilingMin, Math.round(n)))
}

export type RoomKind = 'ceiling' | 'busy' | 'memory'
export type Room = { ok: true } | { ok: false; kind: RoomKind; why: string; short: string }

/**
 * May one more agent start working now? Not while the person's ceiling is reached (always, even with
 * hold-back off: it is a ceiling), nor, with hold-back on, while the Mac is busy or has no memory to
 * spare. `now` (the person said "start it anyway") skips the Mac's checks and the ceiling alike.
 * `why` is what the person and the Conductor are told, with the real numbers.
 */
export function agentRoom(input: {
  /** Agents working now. */
  active: number
  /** null: no limit. */
  ceiling: number | null
  sample: Load & { busy?: boolean }
  holdBack: boolean
  /** Available memory and the kernel's pressure, when known (null: no memory gate). */
  memory?: MacMemory | null
  now?: boolean
}): Room {
  if (input.now) return { ok: true }
  const { ceiling, active, sample } = input
  if (ceiling != null && active >= ceiling)
    return {
      ok: false,
      kind: 'ceiling',
      why: `${active} agents are working, the most at once is ${ceiling} (Settings → Advanced)`,
      short: 'agent limit'
    }
  if (!input.holdBack) return { ok: true }
  const mem = input.memory
  if (mem) {
    // Real pressure only: the kernel says warn or critical, or what can be handed out at once is truly
    // short. A Mac whose memory is mostly cache has room (2026-12-03: 0.2 GB "free", 11.5 GB cached).
    const pressured = mem.pressure === 'warn' || mem.pressure === 'critical'
    const short = mem.availableMb - AGENT_LIMITS.agentRamMb < AGENT_LIMITS.ramHeadroomMb
    if (pressured || short)
      return {
        ok: false,
        kind: 'memory',
        why: pressured
          ? `Mac under memory pressure (${mem.pressure}): ${memoryText({ availableMb: mem.availableMb })}`
          : `Mac low on memory: ${memoryText(mem)}, an agent needs about ${AGENT_LIMITS.agentRamMb} MB`,
        short: pressured ? 'memory pressure' : 'low memory'
      }
  }
  const busy = sample.busy ?? overBusyLine(sample)
  if (busy)
    return {
      ok: false,
      kind: 'busy',
      why: `Mac busy: load ${Math.round(sample.load1)} on ${sample.cores} cores`,
      short: 'Mac busy'
    }
  return { ok: true }
}

/** The Mac is in a crash storm: the crash reporter is eating CPU (see LOAD_POLICY.crashReporterCpu). */
export function crashStorm(reporterCpu: number): boolean {
  return reporterCpu >= LOAD_POLICY.crashReporterCpu
}

/** The load as the gates see it: during a crash storm at least the busy line, so everything backs off. */
export function loadDuringCrashStorm(s: Load, reporterCpu: number): Load {
  if (!crashStorm(reporterCpu) || s.cores <= 0) return s
  return { ...s, load1: Math.max(s.load1, s.cores * LOAD_POLICY.busyRatio) }
}

/** The Mac is short of memory: pressure warn / critical, or little left to hand out. */
export function memoryTight(mem: MacMemory | null | undefined): boolean {
  if (!mem) return false
  return mem.pressure === 'warn' || mem.pressure === 'critical' || mem.availableMb < LOAD_POLICY.tightMemoryMb
}

export interface Load {
  load1: number
  cores: number
}

const ratio = (s: Load): number => (s.cores > 0 ? s.load1 / s.cores : 0)

/** The base for "Heavy jobs at once" on a Mac with this many cores (applied only while busy). */
export function defaultSlots(cores: number): number {
  if (cores < 6) return 1
  const P = LOAD_POLICY
  return Math.min(P.maxSlots, Math.max(P.minSlots, Math.round(cores / P.coresPerSlot)))
}

/** Busy by the load alone, with no memory (≥ busyRatio). */
export function overBusyLine(s: Load): boolean {
  return s.cores > 0 && ratio(s) >= LOAD_POLICY.busyRatio
}

/** Calm: under calmRatio. A Mac that was busy stays busy until this. */
export function isCalm(s: Load): boolean {
  return s.cores > 0 ? ratio(s) < LOAD_POLICY.calmRatio : true
}

export function isOverloaded(s: Load): boolean {
  return s.cores > 0 && ratio(s) >= LOAD_POLICY.overloadRatio
}

/** Idle: under idleRatio and not latched busy. Nothing waits. */
export function isIdle(s: Load & { busy?: boolean }): boolean {
  return !s.busy && s.cores > 0 && ratio(s) < LOAD_POLICY.idleRatio
}

export function isWarmLoad(s: Load): boolean {
  return s.cores > 0 && ratio(s) > LOAD_POLICY.warmRatio
}

/**
 * Busy with hysteresis: turns on at busyRatio, off below calmRatio, and keeps what it was in between.
 * One per process (main/conductor-load.ts), fed every sample.
 */
export function createBusyLatch(): (s: Load) => boolean {
  let busy = false
  return (s) => {
    if (overBusyLine(s)) busy = true
    else if (isCalm(s)) busy = false
    return busy
  }
}

/** Slots while busy: the base, and 1 when overloaded. Not busy: the base (callers that limit nothing then use slotsFor). */
export function slotsUnderLoad(base: number, s: Load, busy: boolean): number {
  if (!busy) return base
  if (isOverloaded(s)) return 1
  return Math.max(1, base)
}

/** Booted simulators allowed at once, across all agents. */
export function simBootCap(busy: boolean): number {
  return busy ? LOAD_POLICY.simBootCapBusy : LOAD_POLICY.simBootCap
}

/** A job of this kind never waits for a slot. */
export function isUngated(kind: string): boolean {
  return LOAD_POLICY.ungated.includes(kind)
}

/** How many of this kind may run at once across the Mac (Infinity: only the slots limit it). */
export function kindCap(kind: string): number {
  return LOAD_POLICY.kindCaps[kind] ?? Infinity
}

/** The caps a job falls under: an Xcode build; an e2e run (and a windowed one also the window cap). */
export function capKeys(job: { kind: string; windowed?: boolean }): string[] {
  if (job.kind === 'xcode') return ['xcode']
  if (job.kind === 'e2e') return job.windowed ? ['e2e', 'e2e-window'] : ['e2e']
  return []
}

/** The tightest cap a job falls under (kept for callers that name one). */
export function capKey(job: { kind: string; windowed?: boolean }): string | null {
  const keys = capKeys(job)
  return keys.length ? keys[keys.length - 1] : null
}

/** How long a job may wait before it runs anyway (fail-open): longer while the Mac is busy. */
export function maxWaitFor(busy: boolean, overloaded = false): number {
  if (overloaded) return LOAD_POLICY.maxWaitOverloadMs
  return busy ? LOAD_POLICY.maxWaitBusyMs : LOAD_POLICY.maxWaitMs
}

/**
 * Slots right now. Not busy (or holding back off): no limit. Busy: the base, 1 when overloaded.
 */
export function slotsFor(base: number, s: Load, busy: boolean): number {
  if (!busy) return Infinity
  return slotsUnderLoad(base, s, true)
}

/** "busy at 45 (2.5 × 18 cores), calm below 27": for prompts and Settings. */
export function thresholdsText(cores: number): string {
  const P = LOAD_POLICY
  return `busy at load ${Math.round(cores * P.busyRatio)} (${P.busyRatio} × ${cores} cores), calm again below ${Math.round(cores * P.calmRatio)}`
}
