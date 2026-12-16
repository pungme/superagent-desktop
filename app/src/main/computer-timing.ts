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

// --- settled-screen detection from a live stream (T3) -------------------------

export interface ChangeSettleOptions {
  /** Wait at most this long for the display to go still. */
  capMs: number
  /** How often to look at what the stream said. Costs nothing: no picture is taken. */
  everyMs: number
  /** When nothing moved at all, give the app this long to start before saying so. */
  unchangedMs: number
  /**
   * Still means no change for this long. More than one frame of the stream plus
   * its delivery, or a change still on its way would be missed.
   */
  quietMs: number
  /**
   * Never 'stable' sooner than this after the start: the first thing that moves
   * after a click is often the button's own pressed look or a focus ring, and the
   * window, sheet or page it opens is drawn later.
   */
  minMs: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** At 15 frames a second a frame is 67 ms; ~30 ms more for it to arrive. */
export const CHANGE_SETTLE_DEFAULTS: ChangeSettleOptions = {
  capMs: 1500,
  everyMs: 15,
  unchangedMs: 200,
  quietMs: 110,
  minMs: 0
}

/**
 * The least wait after an action whose change was seen: what can open a window,
 * sheet, menu or page (a click, a press, a menu item, a chord) gets 250 ms, since
 * a Save sheet takes ~260 ms and a pressed button shows first; typing and plain
 * keys show their own change at once.
 */
export function stableFloor(kind: PauseKind): number {
  return pauseAfter(kind, false) >= FULL_PAUSE_MS ? 250 : 0
}

/**
 * Wait until what an action did has shown and stopped moving, told by a live
 * stream of the display instead of by taking pictures (T3: a look at the stream
 * costs nothing, a picture ~280 ms).
 *
 * `armedAt` is when the action was about to be posted (the clock of `now`, the
 * same as the stream's change times). `lastChange` is the capture time of the
 * newest change the stream has reported, or null when the stream is gone. Ends:
 *  - 'stable': it changed after `armedAt` and then nothing for `quietMs`, and
 *    at least `minMs` passed,
 *  - 'unchanged': nothing changed for `unchangedMs`,
 *  - 'cap': still moving at `capMs` (an animation, a video),
 *  - 'blind': the stream went away; the caller falls back to a fixed wait.
 */
export async function settleFromChanges(
  armedAt: number,
  lastChange: () => number | null,
  options: Partial<ChangeSettleOptions> = {}
): Promise<Settled> {
  const o = { ...CHANGE_SETTLE_DEFAULTS, ...options }
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const start = now()
  let looks = 0
  // Bounded by looks as well as time, so a clock that does not move cannot spin it.
  const maxLooks = Math.ceil(o.capMs / Math.max(1, o.everyMs)) + 1
  for (;;) {
    await sleep(o.everyMs)
    looks++
    const t = now()
    const elapsed = t - start
    const last = lastChange()
    if (last === null) return { ms: elapsed, how: 'blind', looks }
    const moved = last > armedAt
    if (moved && t - last >= o.quietMs && elapsed >= o.minMs) return { ms: elapsed, how: 'stable', looks }
    if (!moved && elapsed >= o.unchangedMs) return { ms: elapsed, how: 'unchanged', looks }
    if (elapsed >= o.capMs || looks >= maxLooks) return { ms: elapsed, how: 'cap', looks }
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

// --- how long to let an action show ------------------------------------------

/** What was done, for how long the app is given to answer before the next thing. */
export type PauseKind = 'click' | 'scroll' | 'type' | 'key' | 'chord' | 'press' | 'fill' | 'menu'

/** Before 2026-12-15 every action waited this long, whatever it was. */
export const FULL_PAUSE_MS = 450

/**
 * The wait after an action. Measured on real apps (T1, 2026-12-14): a typed character
 * shows in 30-45 ms, a folder opens in ~140 ms and a Save sheet in ~260 ms. So what only
 * puts text into the field in front needs little; what can open a window, sheet or menu
 * (a click, a press, a menu item, a shortcut with a modifier, Return) keeps the full wait.
 *
 * `quiet` is a step inside a batch (computer_do): no picture follows it, the keys and
 * events of the next step queue behind it in the app's own order, and the batch waits
 * the full time once, before it looks. Only steps that cannot open anything are cut
 * further there.
 */
export function pauseAfter(kind: PauseKind, quiet: boolean): number {
  switch (kind) {
    case 'type':
      return quiet ? 100 : 250
    case 'fill':
      return quiet ? 100 : 250
    case 'scroll':
      return quiet ? 150 : 300
    case 'key':
      // Letters, arrows, Tab, Delete: text and caret moves, no Return, Escape or chords.
      return quiet ? 200 : 300
    default:
      return FULL_PAUSE_MS
  }
}

/** A key or combination that only edits text or moves the caret: no window can come of it. */
export function isPlainKey(keys: string): boolean {
  const parts = keys.trim().toLowerCase().split('+')
  const name = parts[parts.length - 1]
  const mods = parts.slice(0, -1)
  if (mods.some((m) => m !== 'shift')) return false
  return !/^(return|enter|esc|escape|space|f\d{1,2})$/.test(name)
}

export function keyPauseKind(keys: string): PauseKind {
  return isPlainKey(keys) ? 'key' : 'chord'
}

/**
 * Wait until `frontIs` says the app asked for is in front, then a short grace for its
 * window to be drawn. Replaces a fixed 900 ms after "open": an app already running is
 * in front within ~100 ms, a cold start is waited for rather than guessed at.
 * Returns how long it took and whether the app was seen in front.
 */
export const OPEN_GRACE_MS = 350
export const OPEN_POLL_MS = 60
export const OPEN_CAP_MS = 2500

export async function waitForFront(
  frontIs: () => Promise<boolean>,
  sleep: (ms: number) => Promise<void>,
  now: () => number = Date.now
): Promise<{ ms: number; seen: boolean }> {
  const start = now()
  // The loop is bounded by looks as well as by time, so a clock that does not move cannot spin it.
  const maxLooks = Math.ceil(OPEN_CAP_MS / OPEN_POLL_MS)
  for (let i = 0; i < maxLooks; i++) {
    let yes = false
    try {
      yes = await frontIs()
    } catch {
      yes = false
    }
    if (yes) {
      await sleep(OPEN_GRACE_MS)
      return { ms: now() - start, seen: true }
    }
    if (now() - start >= OPEN_CAP_MS) break
    await sleep(OPEN_POLL_MS)
  }
  // Never seen in front (it may be behind a launcher, or lsappinfo failed): the old fixed wait.
  await sleep(900)
  return { ms: now() - start, seen: false }
}
