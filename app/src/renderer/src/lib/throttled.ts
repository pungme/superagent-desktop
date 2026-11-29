/**
 * A refresh that runs at once when it has not run lately, and otherwise once at the end of the gap,
 * however often it is asked for meanwhile. `now` is for a change the person just made (no wait);
 * `soon` is for news from elsewhere, which can come in bursts.
 *
 * Every `projects:changed` (agents cutting copies, turns ending) made every project row in the
 * sidebar read its worktrees, copies and chats again: 32 projects × 3 calls per event, 127 a second
 * at 4 events a second, main at 58 % (e2e/perf/stream-perf.spec.ts, 2026-11-29).
 */
export function throttled(
  run: () => void,
  gapMs: number,
  clock: () => number = Date.now
): { now: () => void; soon: () => void; cancel: () => void } {
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const now = (): void => {
    cancel()
    last = clock()
    run()
  }
  const soon = (): void => {
    if (timer) return
    const wait = last + gapMs - clock()
    if (wait <= 0) now()
    else timer = setTimeout(now, wait)
  }
  return { now, soon, cancel }
}
