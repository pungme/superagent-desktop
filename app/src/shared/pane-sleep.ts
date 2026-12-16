/**
 * Browser pages that sleep (2026-12-16, "why are we using a lot of ram?": 26 renderer processes,
 * one per page an agent ever opened, none freed until its chat was deleted; 3 at the start of the
 * day, 26 nine hours later). A page is a whole Chromium renderer (70-370 MB). One that nobody has
 * looked at or driven for a while is closed, and the address and back/forward history are kept:
 * the next look (the chat shown, an agent's browser tool, the phone) opens it again where it was.
 *
 * Pure: the facts come from main's browser.ts, which does the closing and the waking.
 */

/** A hidden page unused this long is closed. */
export const PANE_IDLE_MS = 15 * 60_000
/** How often main looks. */
export const PANE_SLEEP_TICK_MS = 60_000

export interface PaneLook {
  id: string
  /** On screen in a window now. */
  visible: boolean
  /** Parked unseen for an agent's tool call, the mini browser's picture or the phone. */
  compositing: boolean
  /** When it was last taken off screen (undefined: never shown, a background page). */
  hiddenAt?: number
  /** The last time anything reached for it: an agent's tool, the window, the phone. */
  usedAt: number
  /** Playing sound. */
  audible: boolean
  /** Shown big in the agent modal. */
  big: boolean
  /** A routine's own page: the routine opens and closes it. */
  routine: boolean
  /** Has a page at all (a closed or crashed one is not ours to manage). */
  alive: boolean
}

/** Which pages to close now. */
export function panesToSleep(
  panes: readonly PaneLook[],
  now: number,
  idleMs = PANE_IDLE_MS
): string[] {
  const out: string[] = []
  for (const p of panes) {
    if (!p.alive || p.visible || p.compositing || p.audible || p.big || p.routine) continue
    const last = Math.max(p.hiddenAt ?? 0, p.usedAt)
    if (now - last >= idleMs) out.push(p.id)
  }
  return out
}

/** A routine's page id ends so (routines.ts). */
export function isRoutinePane(id: string): boolean {
  return id.endsWith('::routine')
}
