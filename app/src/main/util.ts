import { BrowserWindow } from 'electron'
import { IncomingMessage } from 'http'

function sendToWindows(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

// `conductor:changed` fires from ~50 places and every open panel re-reads the whole Conductor state on
// it (sessions, git, transcript tails: one read per agent). With 40 agents a burst of events cost
// seconds of main-thread time. One per workspace per window of CHANGED_GAP_MS: the first goes out at
// once, the rest of a burst become one trailing event.
const CHANGED_GAP_MS = 400
// ...and the gap grows with what a read costs (2026-12-16: with 65 agents and 7-10 of them streaming, main
// spent ~44 % of a core re-reading the whole state every 400 ms, and each open panel then parsed and
// re-rendered it): the gap is MAX_LOAD_SHARE⁻¹ times the last read, at least 400 ms, at most 3 s.
let readCostMs = 0
export function noteConductorReadCost(ms: number): void {
  readCostMs = readCostMs ? readCostMs * 0.6 + ms * 0.4 : ms
}
export function changedGapMs(cost: number = readCostMs): number {
  return Math.min(3000, Math.max(CHANGED_GAP_MS, Math.round(cost * 6)))
}
const changedState = new Map<string, { last: number; timer: ReturnType<typeof setTimeout> | null }>()
let changedStamp = 0

/** Counts every conductor:changed asked for (sent or held back): a cache of the state is stale once it moves. */
export function conductorChangedStamp(): number {
  return changedStamp
}

/** Send an IPC message to every open window (skipping destroyed ones). */
export function broadcastToWindows(channel: string, payload?: unknown): void {
  const p = payload as { workspaceId?: string; activate?: unknown } | undefined
  // projects:changed fires with every agent finishing a turn and makes each window read the whole
  // tree again: bursts become one (one that asks to activate a project goes out at once).
  const burst = channel === 'projects:changed' && !p?.activate
  if (channel !== 'conductor:changed' && !burst) return sendToWindows(channel, payload)
  if (channel === 'conductor:changed') changedStamp++
  const key = channel + String(p?.workspaceId ?? '')
  const now = Date.now()
  const st = changedState.get(key) ?? { last: 0, timer: null }
  changedState.set(key, st)
  if (st.timer) return // a trailing event is already due
  const wait = st.last + changedGapMs() - now
  if (wait <= 0) {
    st.last = now
    return sendToWindows(channel, payload)
  }
  st.timer = setTimeout(() => {
    st.timer = null
    st.last = Date.now()
    sendToWindows(channel, payload)
  }, wait)
  st.timer.unref?.()
}

const MAX_BODY_BYTES = 8 * 1024 * 1024 // 8 MB — bodies carry screenshots/images

/**
 * Drain an HTTP request body and JSON-parse it; returns {} on empty/invalid/too
 * large. Never throws — a socket error mid-body or an oversized body resolves to
 * {} rather than rejecting (an unhandled rejection here would crash main).
 */
export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY_BYTES) {
        req.destroy()
        return {}
      }
      chunks.push(chunk as Buffer)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

/** Push into a per-key ring buffer capped at `max` entries. */
export function pushBounded<T>(map: Map<string, T[]>, key: string, entry: T, max = 200): void {
  const buf = map.get(key) ?? []
  buf.push(entry)
  if (buf.length > max) buf.shift()
  map.set(key, buf)
}

/**
 * Normalize a user/agent-entered URL: bare hosts get a scheme —
 * http:// for localhost/loopback, https:// otherwise.
 */
export function normalizeUrl(raw: string): string {
  const url = raw.trim()
  if (/^[a-z]+:\/\//i.test(url)) return url
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url)
    ? `http://${url}`
    : `https://${url}`
}

/**
 * The Electron session partition for a workspace's browser panes (visible +
 * offscreen share it). ONE partition for the whole app: a login you do by hand
 * carries everywhere, the way it does in a real browser, which does not hand you
 * a different cookie jar per folder you have open.
 *
 * Code projects used to get an isolated 'persist:ws-<id>' each, on the reasoning
 * that their panes were only ever localhost previews. They aren't — the pane has
 * an address bar and an agent that can drive it anywhere — and the isolation
 * meant anything earned in one project (a login, or a Cloudflare clearance
 * cookie, which is bound to its jar) had to be earned again in the next.
 *
 * Sessions already on disk under the old per-project names are folded into this
 * one at startup; see mergeLegacyPartitions. Without that, changing the name
 * here would leave every existing login on disk and unreachable — the same way
 * renaming the app in 1.7.2 did (see the IDENTIFIER note in index.ts).
 */
export const SHARED_BROWSER_PARTITION = 'persist:browser'

/** Encode / decode the offscreen routine pane id (packs workspaceId + "routine"). */
export function routinePaneId(workspaceId: string): string {
  return `${workspaceId}::routine`
}
export function workspaceIdFromPane(paneId: string): string {
  return paneId.split('::')[0]
}
