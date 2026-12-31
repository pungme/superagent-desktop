// The Electron half of computer use inside Superagent's own window (rules: shared/self-guard.ts).
//
// Asked on EVERY action, never cached: the window answers (`window.__agentGuard`, installed by
// renderer/src/lib/agent-guard.ts) with the regions it refuses and where the keyboard is. A window
// that does not answer in time, or answers badly, is a refusal. Only the app's main window counts:
// the dot, the remote-control banner, a native dialog (Allow, the code, quit anyway) or any other
// window of ours is refused whatever it shows.

import type { BrowserWindow, WebContents } from 'electron'
import {
  inContent,
  inRegions,
  OWN_KEY_ECHO_MS,
  parseGuardReport,
  parseRects,
  screenRegions,
  selfKeysRefusal,
  SELF_REFUSED_POINT,
  touchesRegions,
  type GuardReport,
  type ScreenRect,
  type SelfKeyAction
} from '../shared/self-guard'

let getWindow: () => BrowserWindow | null = () => null
/** The app's main window, handed in by index.ts (the dot and the banner are never it). */
export function setSelfWindow(fn: () => BrowserWindow | null): void {
  getWindow = fn
}

/** When the agent's own last key action finished (see personIsTyping). */
let lastOwnKeyEnd = 0
export function noteOwnKeys(): void {
  lastOwnKeyEnd = Date.now()
}
export function ownKeyEnd(): number {
  return lastOwnKeyEnd
}

export interface SelfScene {
  win: BrowserWindow
  report: GuardReport
  /** The window's content area in screen points. */
  content: ScreenRect
  /** The refused regions in screen points. */
  regions: ScreenRect[]
  /** The window's CGWindowID, as the helper reports it. */
  windowId: number | null
}

const ASK_JS =
  '(() => { try { return typeof window.__agentGuard === "function" ? window.__agentGuard() : null } catch { return null } })()'

export function windowIdOf(win: BrowserWindow): number | null {
  const m = /^window:(\d+):/.exec(win.getMediaSourceId())
  return m ? Number(m[1]) : null
}

/** A native view of ours above a page that an agent never clicks, in screen points (login-hand.ts). */
let nativeRegion: () => { x: number; y: number; width: number; height: number } | null = () => null
export function setNativeRefusedRegion(fn: typeof nativeRegion): void {
  nativeRegion = fn
}

/** Ask the main window about itself. Throws (a reason for the agent) when it cannot be asked. */
export async function readScene(): Promise<SelfScene> {
  const win = getWindow()
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized())
    throw new Error("Superagent's main window is not showing, so nothing was done in it.")
  const wc = win.webContents
  let raw: unknown
  try {
    raw = await Promise.race([
      wc.executeJavaScript(ASK_JS, false),
      new Promise((_, no) => setTimeout(() => no(new Error('slow')), 1500))
    ])
  } catch {
    throw new Error(
      "Superagent's window did not say what is on it (it may be busy), so nothing was done in it. Try again."
    )
  }
  const report = parseGuardReport(raw)
  if (!report)
    throw new Error(
      "Superagent's window could not say which parts are off limits, so nothing was done in it."
    )
  const b = win.getContentBounds()
  const content = { x: b.x, y: b.y, w: b.width, h: b.height }
  // The page's zoom is what turns CSS pixels into points; the window reports its own, main checks it.
  const zoom = wc.getZoomFactor()
  const checked: GuardReport = { ...report, zoom: zoom > 0 ? zoom : report.zoom }
  // The close, minimise and zoom buttons sit inside the page's area on a hidden title bar: never.
  const trafficLights = { x: content.x, y: content.y, w: 100, h: 44 }
  const n = nativeRegion()
  const native = n ? [{ x: n.x - 3, y: n.y - 3, w: n.width + 6, h: n.height + 6 }] : []
  return {
    win,
    report: checked,
    content,
    regions: [...screenRegions(checked, { x: content.x, y: content.y }), trafficLights, ...native],
    windowId: windowIdOf(win)
  }
}

// --- lists of what the person visited or kept ----------------------------------------------------
// The window says when one appears and when the last is gone, before that is on the screen. So a window
// that does not answer needs no cover when none was open: it has painted nothing since.

/** null: not known (the page is loading, or gone). */
let listsOpen: boolean | null = null
let listsClosedAt = 0
/** Still on the screen for a moment after the window said it was gone. */
const CLOSED_MS = 500
const heard = new WeakSet<WebContents>()

export function noteLists(wc: WebContents, open: boolean): void {
  if (wc !== getWindow()?.webContents) return
  if (listsOpen !== false && !open) listsClosedAt = Date.now()
  listsOpen = open
  if (heard.has(wc)) return
  heard.add(wc)
  const unknown = (): void => {
    listsOpen = null
  }
  wc.on('render-process-gone', unknown)
  wc.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) unknown()
  })
}

/** Whether one may be on the screen, or was since then. */
export const listsMayShow = (since = Date.now()): boolean =>
  listsOpen !== false || listsClosedAt >= since - CLOSED_MS

export interface OwnLists {
  /** The window could not say where: all of it. */
  whole: boolean
  /** Where they were, in points from the corner of the window's content. */
  rects: ScreenRect[]
  /** Where the window was, first to last. */
  places: { frame: ScreenRect; content: ScreenRect }[]
}

let watchId = 0
const wait = (ms: number): Promise<undefined> => new Promise((r) => setTimeout(r, ms, undefined))

/**
 * Follows the window and its lists while a picture is taken or its controls are read. Call it before, and
 * what it returns after: null when no list was on the screen in between.
 */
export async function watchLists(): Promise<() => Promise<OwnLists | null>> {
  const win = getWindow()
  if (!win || win.isDestroyed()) return async () => null
  const wc = win.webContents
  const since = Date.now()
  const id = ++watchId
  const ask = (js: string): Promise<unknown> =>
    wc.executeJavaScript(`window.__agentLists ? window.__agentLists.${js} : null`, false).catch(() => null)
  const zoomed = wc.getZoomFactor()
  const places: OwnLists['places'] = []
  let shown = false
  const note = (): void => {
    if (win.isDestroyed()) return
    shown ||= win.isVisible() && !win.isMinimized()
    const [b, c] = [win.getBounds(), win.getContentBounds()]
    places.push({
      frame: { x: b.x, y: b.y, w: b.width, h: b.height },
      content: { x: c.x, y: c.y, w: c.width, h: c.height }
    })
  }
  note()
  // Written out: the overloads of `on` take one name each.
  win.on('move', note)
  win.on('resize', note)
  win.on('show', note)
  win.on('restore', note)
  const started = shown && (await Promise.race([ask(`start(${id})`), wait(listsMayShow() ? 300 : 50)])) === true
  return async () => {
    // Asked even when nothing is known to be open: what the window said before this answer has arrived with it.
    const got = shown
      ? parseRects(await Promise.race([ask(`stop(${id})`), wait(started && listsMayShow(since) ? 300 : 100)]))
      : null
    note()
    if (!win.isDestroyed()) {
      win.removeListener('move', note)
      win.removeListener('resize', note)
      win.removeListener('show', note)
      win.removeListener('restore', note)
    }
    if (!shown) return null
    const zoom = wc.isDestroyed() ? 0 : wc.getZoomFactor()
    if (!started || !got || zoom !== zoomed)
      return listsMayShow(since) ? { whole: true, rects: [], places } : null
    if (!got.length) return null
    const rects = got.map((r) => ({
      x: r.x * zoom - 3,
      y: r.y * zoom - 3,
      w: r.w * zoom + 6,
      h: r.h * zoom + 6
    }))
    return { whole: false, rects, places }
  }
}

// --- the agent at the keys -------------------------------------------------------------------------

let acts = 0
let actsEnd = 0
/** An agent begins to type, press, fill or click in this window; call what it returns when it is through. */
export function agentActs(): () => void {
  acts++
  return () => {
    acts--
    actsEnd = Date.now()
  }
}
/** What happens in the window now is an agent's doing, not the person's. */
export const agentActing = (): boolean => acts > 0 || Date.now() - actsEnd < OWN_KEY_ECHO_MS

/** Why a click, drag end or scroll at this screen point must not happen in Superagent, or null. */
export function pointRefusal(
  scene: SelfScene,
  hit: { win: number | null; layer: number },
  x: number,
  y: number
): string | null {
  // Only the main window, in the ordinary layer: a dialog, a panel or the banner is another window.
  if (hit.layer !== 0 || hit.win === null || scene.windowId === null || hit.win !== scene.windowId)
    return "That is a dialog, a panel or another window of Superagent's own (the menu-bar panel, a native question), and computer use does not click those."
  // The title bar and the window's edges (traffic lights: close, minimise) are not the page.
  if (!inContent(scene.content, x, y))
    return "That is the frame of Superagent's window (its title bar and buttons), not its page."
  if (inRegions(scene.regions, x, y)) return SELF_REFUSED_POINT
  return null
}

/** Why a control (by its frame) must not be read, pressed or filled, or null. */
export function frameRefusal(scene: SelfScene, f: ScreenRect): string | null {
  if (touchesRegions(scene.regions, f)) return SELF_REFUSED_POINT
  return null
}

/** Why keys or text must not go to Superagent now, or null. */
export function keysRefusal(scene: SelfScene, a: SelfKeyAction): string | null {
  const win = scene.win
  const appHasKeys = win.isFocused() && win.webContents.isFocused()
  return selfKeysRefusal(a, {
    report: scene.report,
    now: Date.now(),
    lastOwnKeyAt: lastOwnKeyEnd,
    appHasKeys
  })
}

/** The arguments that aim the helper's accessibility actions at Superagent's window only. */
export function axSelfArgs(scene: SelfScene): string[] {
  const b = scene.win.getBounds()
  // The helper takes 64 regions. More than that is one box round all of them: it refuses more, never less.
  let regions = scene.regions
  if (regions.length > 60) {
    const x0 = Math.min(...regions.map((g) => g.x)),
      y0 = Math.min(...regions.map((g) => g.y))
    const x1 = Math.max(...regions.map((g) => g.x + g.w)),
      y1 = Math.max(...regions.map((g) => g.y + g.h))
    regions = [{ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }]
  }
  const deny = regions
    .map((g) => `${Math.round(g.x)},${Math.round(g.y)},${Math.round(g.w)},${Math.round(g.h)}`)
    .join(';')
  return [
    '--pid',
    String(process.pid),
    '--self',
    `${b.x},${b.y},${b.width},${b.height}`,
    ...(deny ? ['--deny', deny] : [])
  ]
}

