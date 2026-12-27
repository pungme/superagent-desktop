/**
 * A page's debugger must not be detached while a clipped screenshot of it is being taken.
 *
 * The mini browser's picture (automation.ts `peek`) is a CDP `Page.captureScreenshot` with a
 * `clip` and a `scale`. Chromium draws that by emulating the clip on the page itself for a moment
 * (view size = the thumbnail, desktop layout scaled down) and puts the page back when the frame
 * comes. Detach the debugger in between and the putting back never happens: the live page stays
 * a 248px thumbnail in the top-left corner of its pane, the rest white, until it is reloaded.
 * Resizing does not heal it (the page follows one resize, then stays). Probed on Electron 39
 * (2026-12-19): every detach within the capture's few ms left the page at 248x153; a capture
 * without a clip, a navigation or a view detach in the middle left it whole.
 *
 * That is the "sometimes the big browser shows the page tiny" report (opencrew, Google sign-in):
 * Stop browsing and the Google sign-in hand-off detach the debugger while the agent's mini browser
 * may be taking a picture. So every detach of ours goes through `detachWhenCaptured`, and a new
 * picture is not started while one waits. No Electron here: the debugger is passed in.
 */

interface Debugger {
  isAttached(): boolean
  detach(): void
}

/** Clipped captures under way, by webContents id. */
const inFlight = new Map<number, Set<Promise<unknown>>>()
/** Pages whose debugger is about to be detached: no new clipped capture starts on them. */
const detaching = new Map<number, number>()

/** Longest a detach waits for a capture to finish (a peek gives up on its own after 2.5 s). */
export const DETACH_WAIT_MS = 3000

/** Run a clipped capture (`run`) on page `id`, known to any detach that comes meanwhile. */
export function trackCapture<T>(id: number, run: () => Promise<T>): Promise<T> {
  if (detaching.has(id)) return Promise.reject(new Error('debugger detaching'))
  const p = run()
  let set = inFlight.get(id)
  if (!set) inFlight.set(id, (set = new Set()))
  set.add(p)
  const done = (): void => {
    set.delete(p)
    if (!set.size && inFlight.get(id) === set) inFlight.delete(id)
  }
  p.then(done, done)
  return p
}

export function captureInFlight(id: number): boolean {
  return (inFlight.get(id)?.size ?? 0) > 0
}

/** True while a detach of page `id` is waiting: a picture now would start a new capture. */
export function detachPending(id: number): boolean {
  return detaching.has(id)
}

/**
 * Detach page `id`'s debugger once no clipped capture of it is under way (at most `maxMs`).
 * Resolves true when no capture was cut off, false when one still ran at the deadline.
 */
export async function detachWhenCaptured(
  id: number,
  dbg: Debugger,
  maxMs = DETACH_WAIT_MS
): Promise<boolean> {
  detaching.set(id, (detaching.get(id) ?? 0) + 1)
  try {
    const deadline = Date.now() + maxMs
    while (captureInFlight(id) && Date.now() < deadline) {
      const pending = [...(inFlight.get(id) ?? [])]
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now())))
      ])
    }
    const clean = !captureInFlight(id)
    try {
      if (dbg.isAttached()) dbg.detach()
    } catch {
      // Already gone.
    }
    return clean
  } finally {
    const n = (detaching.get(id) ?? 1) - 1
    if (n > 0) detaching.set(id, n)
    else detaching.delete(id)
  }
}
