import { AsyncLocalStorage } from 'async_hooks'

/**
 * What one computer-use action costs, in milliseconds, and the wait that
 * replaces a fixed sleep after it.
 *
 * Nothing here touches the Mac or the screen: it counts time, and it compares
 * two small pictures it is handed. The pictures are tiny thumbnails used only
 * to see whether the display has stopped moving; they are never kept or sent.
 */

// --- per-action timing -------------------------------------------------------

export type Phase = 'ring' | 'act' | 'settle' | 'capture' | 'guard' | 'encode'

export interface StepTiming {
  /** Milliseconds per phase (a phase that did not run is absent). */
  ms: Partial<Record<Phase, number>>
  /** The whole action, from the tool being called to its result being ready. */
  total: number
  /** How the wait after the action ended, when it was measured. */
  settled?: 'stable' | 'unchanged' | 'cap' | 'blind'
}

interface Running {
  started: number
  ms: Partial<Record<Phase, number>>
  settled?: StepTiming['settled']
}

const running = new AsyncLocalStorage<Running>()

/** Count the cost of everything `fn` does, and hand back what it cost with its result. */
export async function timedStep<T>(
  fn: () => Promise<T>
): Promise<{ result: T; timing: StepTiming }> {
  const r: Running = { started: Date.now(), ms: {} }
  const result = await running.run(r, fn)
  return {
    result,
    timing: { ms: { ...r.ms }, total: Date.now() - r.started, settled: r.settled }
  }
}

/** Add to a phase of the step being timed; does nothing outside one. */
export function addPhase(phase: Phase, ms: number): void {
  const r = running.getStore()
  if (r) r.ms[phase] = (r.ms[phase] ?? 0) + Math.max(0, Math.round(ms))
}

/** Say how the wait after the action ended, for the step being timed. */
export function noteSettled(how: StepTiming['settled']): void {
  const r = running.getStore()
  if (r) r.settled = how
}

/** Run `fn` and count how long it took against a phase. */
export async function phase<T>(name: Phase, fn: () => Promise<T>): Promise<T> {
  const t = Date.now()
  try {
    return await fn()
  } finally {
    addPhase(name, Date.now() - t)
  }
}

/** The median of some numbers (the lower middle for an even count); 0 for none. */
export function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor((s.length - 1) / 2)]
}

// --- settled-screen detection ------------------------------------------------

/** Pixels of the small picture used to watch the display, as a width and height. */
export const WATCH_SIZE = { width: 480, height: 300 }

/**
 * The share of pixels that differ between two same-size pictures (four bytes a
 * pixel). A pixel counts when its colour moved by more than `tolerance` summed
 * over the three colour channels, so compression noise and a blinking text
 * cursor (a sliver of a thumbnail pixel) are not movement.
 */
export function changedShare(a: Uint8Array, b: Uint8Array, tolerance = 40): number {
  if (a.length !== b.length || a.length < 4) return 1
  const pixels = a.length / 4
  let changed = 0
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
    if (d > tolerance) changed++
  }
  return changed / pixels
}

export interface SettleOptions {
  /** Wait at most this long for the display to go still. */
  capMs: number
  /** How often to look. */
  everyMs: number
  /** When nothing moves at all, give the app this long to start before saying so. */
  unchangedMs: number
  /** Two looks this close (as a share of pixels) count as the same picture. */
  share: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export const SETTLE_DEFAULTS: SettleOptions = {
  capMs: 1500,
  everyMs: 40,
  unchangedMs: 200,
  // About six pixels of a 480x300 picture: a typed letter shows, compression noise does not.
  share: 6 / (480 * 300)
}

export interface Settled {
  /** How long the wait took. */
  ms: number
  how: 'stable' | 'unchanged' | 'cap' | 'blind'
  looks: number
}

/**
 * Wait until what an action did has shown and stopped moving.
 *
 * `before` is the display just before the action; `grab` takes a small picture
 * of it now (null when it cannot be had). The wait ends when
 *  - the display moved off `before` and then two looks in a row were the same
 *    ('stable': the usual case, about 100 to 150 ms for a normal interface),
 *  - nothing moved for `unchangedMs` ('unchanged': an action with no visible
 *    effect, or an app too slow to show one yet; the caller still looks),
 *  - `capMs` passed ('cap': something keeps animating or a video plays),
 *  - or no picture could be taken ('blind': falls back to a short fixed wait).
 */
export async function settleScreen(
  before: Uint8Array | null,
  grab: () => Promise<Uint8Array | null>,
  options: Partial<SettleOptions> = {}
): Promise<Settled> {
  const o = { ...SETTLE_DEFAULTS, ...options }
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const start = now()
  let looks = 0
  if (!before) {
    await sleep(Math.min(o.unchangedMs, o.capMs))
    return { ms: now() - start, how: 'blind', looks }
  }
  let moved = false
  let prev: Uint8Array = before
  for (;;) {
    await sleep(o.everyMs)
    const frame = await grab()
    looks++
    const elapsed = now() - start
    if (!frame) return { ms: elapsed, how: 'blind', looks }
    const stillSincePrev = changedShare(prev, frame) <= o.share
    if (!moved && changedShare(before, frame) > o.share) moved = true
    if (moved && stillSincePrev) return { ms: elapsed, how: 'stable', looks }
    if (!moved && elapsed >= o.unchangedMs) return { ms: elapsed, how: 'unchanged', looks }
    if (elapsed >= o.capMs) return { ms: elapsed, how: 'cap', looks }
    prev = frame
  }
}

// --- the ring before a pointer action ---------------------------------------

/** How long the ring is up before the first pointer action of a run of them. */
export const RING_LEAD_FIRST_MS = 250
/** When a ring was just up for the previous step of the same plan, the eye is already there. */
export const RING_LEAD_FOLLOWING_MS = 120
/** A ring this recent counts as "already up". */
export const RING_FOLLOW_WINDOW_MS = 2500

export function ringLead(lastRingAt: number | undefined, now: number): number {
  return lastRingAt !== undefined && now - lastRingAt <= RING_FOLLOW_WINDOW_MS
    ? RING_LEAD_FOLLOWING_MS
    : RING_LEAD_FIRST_MS
}
