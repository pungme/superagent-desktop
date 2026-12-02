/**
 * Notice that this Mac was asleep, including the kind electron's powerMonitor
 * never reports.
 *
 * A Mac that is "asleep" overnight still wakes about every 15 minutes for 20–70
 * seconds (Power Nap / maintenance dark wake). Those are not a `resume`: no
 * powerMonitor event fires, the screen stays off, and the relay socket is
 * long dead. Left to its ping, the app notices only on its next 25 s tick and
 * redials with a few seconds of the window left, so a phone that tries during
 * one finds nobody. Timers, though, are frozen with the machine, so a tick that
 * comes much later than it should is proof the Mac slept: redial at once.
 *
 * It lives in the main process on purpose — nothing here depends on a window
 * being visible or focused.
 */
export const WATCH_TICK_MS = 4_000
/** A tick this late means the Mac was suspended in between. */
export const WATCH_GAP_MS = 15_000

export function watchForSuspend(onSuspended: (gapMs: number) => void): () => void {
  let last = Date.now()
  const timer = setInterval(() => {
    const now = Date.now()
    const gap = now - last
    last = now
    if (gap > WATCH_GAP_MS) onSuspended(gap)
  }, WATCH_TICK_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
