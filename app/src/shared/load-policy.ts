/**
 * Every number that decides when agents wait for the Mac, in one place. Pure (no Electron), read by
 * the heavy-job gate (heavy-jobs.ts, heavy-gate.ts), the Conductor's load rules (conductor-load.ts),
 * the build-slot queue (conductor-watch.ts) and the cleanup jobs (conductor-cleanup.ts).
 *
 * History: #129/#141 (2026-11-29) set "busy" at 1.5 × cores and 2 heavy jobs at once (1 while busy),
 * after six agents running tsc, vitest, Playwright and an iOS build at once took an 18-core Mac to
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

export const LOAD_POLICY = {
  /** The Mac turns busy when the 1-minute load reaches this many times its cores. */
  busyRatio: 2.5,
  /** …and is calm again only once it falls below this (held spawns start, waiting agents go on). */
  calmRatio: 1.5,
  /** Over this the Mac is melting down: one heavy job at a time. */
  overloadRatio: 4,
  /** Under this the Mac is idle: nothing waits, not even a second Xcode build. */
  idleRatio: 1,
  /** Past a limit, on an idle Mac, one more job starts at most this often (the load lags). */
  burstGapMs: 5_000,
  /** A job never waits longer than this: then it runs anyway, and its card says so. */
  maxWaitMs: 2 * 60_000,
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
   * opens a window (`e2e-window`; headless e2e, the default here, is an ordinary job).
   */
  kindCaps: { 'e2e-window': 1, xcode: 1 } as Readonly<Record<string, number>>,
  /**
   * Simulators booted at once across all agents (each is a whole iOS, some 230 processes; on 2026-11-30
   * iPhone + iPad Pro + Duo with their widget extensions took the Mac to load 430–610). A boot past
   * the cap waits like an iOS build does: an idle agent's simulator is shut down to make room, else it
   * waits up to maxWaitMs and then boots anyway (fail-open). One while the Mac is busy.
   */
  simBootCap: 1,
  simBootCapBusy: 1,
  /** Kinds that never wait for a slot (and do not take one). */
  ungated: ['typecheck'] as readonly string[]
} as const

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

/** The cap a job falls under: an Xcode build, a windowed e2e run, or none. */
export function capKey(job: { kind: string; windowed?: boolean }): string | null {
  if (job.kind === 'xcode') return 'xcode'
  if (job.kind === 'e2e' && job.windowed) return 'e2e-window'
  return null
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
