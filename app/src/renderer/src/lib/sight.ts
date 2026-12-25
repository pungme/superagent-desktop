/**
 * Whether anyone can see the window, and whether it is the window in front. Main says both
 * (`app:window-visible` on minimize / hide / restore / show, `app:focus` on focus / blur); the page
 * adds its own visibility (covered by other windows reads as hidden).
 *
 *  - asleep: nobody can see it. No animation runs and pollers skip their turn.
 *  - away:   visible but another app is in front. The endless loops pause (the moving lights,
 *            spinners and pulses drew 60 frames a second, 20 % of a core between renderer and GPU,
 *            for a window the person was not looking at). Entrances (a message, a toast or a pane
 *            fading in) still play, so a glance shows what is new; pollers keep going.
 *
 * `:root.app-asleep` pauses every animation (main.css); away, pauseLoops does it for the loops.
 */
let shown = true
let focused = true
const listeners = new Set<() => void>()

export function isAsleep(): boolean {
  return !shown || document.hidden
}
export function isStill(): boolean {
  return isAsleep() || !focused
}

function apply(): void {
  const root = document.documentElement
  root.classList.toggle('app-asleep', isAsleep())
  root.classList.toggle('app-away', !isAsleep() && !focused)
  if (!focused && !isAsleep()) pauseLoops()
  else resumeLoops()
  for (const l of listeners) l()
}

// ---- away: the endless loops pause, nothing else -------------------------------------------------

const pausedByUs = new Set<Animation>()
let watch: MutationObserver | null = null
let pending: number | null = null

/** An animation that never ends on its own (a spinner, a pulse, the Conductor's lights). */
function isLoop(a: Animation): boolean {
  const t = (a.effect as AnimationEffect | null)?.getComputedTiming?.()
  return !!t && t.iterations === Infinity
}

/** The element an animation runs on, if it is still in the page. */
function onPage(a: Animation): boolean {
  const t = (a.effect as KeyframeEffect | null)?.target
  return !!t && t.isConnected
}

function pauseNow(): void {
  pending = null
  // A paused animation holds its element, and the element its whole removed subtree: with the
  // window behind another app for an afternoon, every card and view that came and went stayed
  // alive here until focus came back (46,779 detached nodes after 60 Conductor switches, 2026-12-21).
  for (const a of pausedByUs) if (!onPage(a) || a.playState === 'idle') pausedByUs.delete(a)
  for (const a of document.getAnimations()) {
    if (a.playState === 'running' && isLoop(a)) {
      a.pause()
      pausedByUs.add(a)
    }
  }
}

function pauseLoops(): void {
  pauseNow()
  // A loop that starts while away (a new working card) pauses too, a moment later.
  if (!watch && typeof MutationObserver !== 'undefined') {
    watch = new MutationObserver(() => {
      if (pending === null) pending = window.setTimeout(pauseNow, 250)
    })
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class']
    })
  }
}

function resumeLoops(): void {
  watch?.disconnect()
  watch = null
  if (pending !== null) window.clearTimeout(pending)
  pending = null
  for (const a of pausedByUs) {
    // Ended while we held it: its project was switched away (display: none) or its class went. play()
    // would start it again on an element with no box, and that one keeps the whole window drawing at the
    // screen's rate for good (132 frames a second, 2026-12-25). Shown again, CSS starts it by itself.
    if (a.playState === 'idle') continue
    try {
      a.play()
    } catch {
      // its element is gone
    }
  }
  pausedByUs.clear()
}

export function watchSight(): void {
  document.addEventListener('visibilitychange', apply)
  window.electron?.ipcRenderer?.on?.('app:window-visible', (_e: unknown, v: boolean) => {
    shown = v
    apply()
  })
  window.electron?.ipcRenderer?.on?.('app:focus', (_e: unknown, v: boolean) => {
    focused = v
    apply()
  })
  apply()
}

/** Called when the window goes to sleep, wakes, loses or gets focus. */
export function onSight(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * A poll that does nothing while nobody can see the window, and looks again as soon as it is seen.
 * Use it for "look again now and then" timers; anything main can push should be an event instead.
 */
export function visiblePoll(fn: () => void, everyMs: number): () => void {
  let wasAsleep = isAsleep()
  const t = window.setInterval(() => {
    if (!isAsleep()) fn()
  }, everyMs)
  const off = onSight(() => {
    const now = isAsleep()
    if (wasAsleep && !now) fn()
    wasAsleep = now
  })
  return () => {
    window.clearInterval(t)
    off()
  }
}

/**
 * Development only: warn when the window's live intervals keep piling up (a poll started on every
 * render and never cleared is how a window ends up busy doing nothing).
 */
export function watchIntervals(limit = 60): void {
  const live = new Set<number>()
  const set = window.setInterval.bind(window)
  const clear = window.clearInterval.bind(window)
  let warned = 0
  window.setInterval = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
    const id = set(fn, ms, ...rest)
    live.add(id)
    if (live.size > limit && live.size > warned) {
      warned = live.size + 10
      console.warn(`[perf] ${live.size} live intervals in this window (limit ${limit})`)
    }
    return id
  }) as typeof window.setInterval
  window.clearInterval = ((id?: number) => {
    if (id !== undefined) live.delete(id)
    clear(id)
  }) as typeof window.clearInterval
}
