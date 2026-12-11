/**
 * The mini browser: a small floating live preview of the page an agent is using, inside its pane
 * in the Conductor, and the "browsing" hint on its card. Pure rules, no DOM and no Electron.
 *
 * Browsing is known from the tools themselves: every browser_* call that acts on a page (built-in
 * pane or the person's own browser) sends `browser:activity` with the pane id (automation.ts
 * `signalActivity`). The renderer keeps the last time per chat; these say what follows from it.
 */

/** "<workspace>::<chat>" or "<workspace>::<chat>::t2" → the chat. Null for a workspace pane or a routine's. */
export function chatOfPane(paneId: string): string | null {
  const parts = paneId.split('::')
  if (parts.length < 2) return null
  const chat = parts[1]
  if (!chat || chat === 'routine') return null
  return chat
}

/** After the agent's last browser call, while its turn still runs: it may be reading or thinking. */
export const BROWSING_WORKING_MS = 60_000
/** After the last call once its turn has ended: a short look, then it goes. */
export const BROWSING_IDLE_MS = 6_000
/** The mini fades out over this long once browsing is over (mini-browser.css matches it). */
export const FADE_MS = 400

/** Whether an agent counts as browsing now: a recent browser call, longer while its turn runs. */
export function isBrowsing(at: number | undefined, now: number, working: boolean): boolean {
  if (!at) return false
  const age = now - at
  return age >= 0 && age < (working ? BROWSING_WORKING_MS : BROWSING_IDLE_MS)
}

/** When `isBrowsing` turns false if nothing new happens (ms from now), for one timer instead of a poll. */
export function browsingEndsIn(at: number, now: number, working: boolean): number {
  return Math.max(0, at + (working ? BROWSING_WORKING_MS : BROWSING_IDLE_MS) - now)
}

/** A fresh picture this often while the agent acts on the page (a call in the last few seconds). */
export const PEEK_ACTIVE_MS = 1_500
/** And this often while it browses but has not touched the page lately (reading, thinking). */
export const PEEK_QUIET_MS = 5_000
/** Calls closer than this count as "acting now". */
export const ACTIVE_WINDOW_MS = 8_000

/**
 * How long until the next picture, or null for none: nothing is taken while the mini is folded,
 * the window is hidden or out of focus, or the agent is not browsing.
 */
export function peekDelay(o: {
  at: number | undefined
  now: number
  working: boolean
  folded: boolean
  windowShown: boolean
}): number | null {
  if (o.folded || !o.windowShown || !isBrowsing(o.at, o.now, o.working)) return null
  return o.now - (o.at ?? 0) < ACTIVE_WINDOW_MS ? PEEK_ACTIVE_MS : PEEK_QUIET_MS
}

/** The page's host for a line: "github.com" (www. dropped), the scheme for anything else. */
export function hostOf(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.host.replace(/^www\./, '')
    if (u.protocol === 'about:') return ''
    return u.protocol.replace(/:$/, '')
  } catch {
    return ''
  }
}

/** The title line: the page's title, else its host, else a plain word. */
export function pageLine(title: string, url: string): string {
  const t = title.replace(/\s+/g, ' ').trim()
  if (t && t !== url) return t
  return hostOf(url) || 'New tab'
}

/** The person's own browsers by id, as the mini names them. */
const BROWSER_NAMES: Record<string, string> = {
  brave: 'Brave',
  chrome: 'Chrome',
  edge: 'Edge',
  chromium: 'Chromium'
}

export function browserLabel(external: string | undefined): string {
  if (!external) return 'Superagent browser'
  return `your ${BROWSER_NAMES[external] ?? external}`
}

/** The card's hint tooltip: "Browsing github.com", or "Browsing" when the page is not known yet. */
export function browsingTitle(url: string | undefined, external?: string): string {
  const host = url ? hostOf(url) : ''
  const where = external ? ` in ${browserLabel(external)}` : ''
  return `Browsing${host ? ` ${host}` : ''}${where}`
}

/** Folded minis per agent (localStorage `cove.miniBrowser.folded`): the chat ids. Bad JSON reads as none. */
export function readFolded(raw: string | null): Set<string> {
  try {
    const v = JSON.parse(raw ?? '[]')
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

/** The stored list after folding or unfolding one agent; at most 200 kept, newest last. */
export function writeFolded(prev: Set<string>, chatId: string, folded: boolean): string {
  const list = [...prev].filter((id) => id !== chatId)
  if (folded) list.push(chatId)
  return JSON.stringify(list.slice(-200))
}

const BROWSE_ACTIONS: Record<string, string> = {
  navigate: 'Opening a page',
  back: 'Going back',
  forward: 'Going forward',
  reload: 'Reloading',
  click: 'Clicking',
  hover: 'Hovering',
  type: 'Typing',
  press_key: 'Pressing a key',
  select_option: 'Choosing an option',
  scroll: 'Scrolling',
  drag: 'Dragging',
  upload_file: 'Uploading a file',
  read_page: 'Reading the page',
  screenshot: 'Taking a screenshot',
  evaluate: 'Reading the page',
  console: 'Checking the console',
  network: 'Checking the network',
  wait_for: 'Waiting for the page',
  open_tab: 'Opening a tab',
  switch_tab: 'Switching tab',
  close_tab: 'Closing a tab',
  tabs: 'Looking at the tabs',
  set_viewport: 'Resizing the view',
  dialog: 'Answering a dialog'
}

/**
 * What the agent is doing on the page right now, in two or three words, from its latest tool
 * call (`mcp__cove-browser__browser_click` → "Clicking"). Any other tool, or none: "Browsing".
 */
export function browseAction(toolName: string | undefined): string {
  const m = /(?:^|__)browser_([a-z_]+)$/.exec(toolName ?? '')
  return (m && BROWSE_ACTIONS[m[1]]) || 'Browsing'
}

/** Whether the card shows its live signal: the agent's turn runs and it touched the page lately. */
export function isActingNow(at: number | undefined, now: number, working: boolean): boolean {
  return !!at && working && now - at >= 0 && now - at < ACTIVE_WINDOW_MS
}

/** The page's visible part as `Page.getLayoutMetrics` gives it (`cssVisualViewport`), in CSS px. */
export interface PeekViewport {
  pageX: number
  pageY: number
  clientWidth: number
  clientHeight: number
  /** The page's zoom (⌘+/-, or an origin's remembered zoom); 1 when absent. */
  zoom?: number
}

/**
 * The `Page.captureScreenshot` clip for a picture of the visible page `width` device pixels wide.
 * The clip is NOT in CSS px: it is in the view's own points (CSS px × page zoom), and the picture
 * comes out at clip × scale × the screen's scale. Clipping in CSS px drew a zoomed-out page
 * (App Store Connect at 67 %) into the top-left two thirds of a white picture, and cut off a
 * zoomed-in one (2026-12-11, "why mini browser show like this? weird sizing").
 * `deviceWidth`: `visualViewport.clientWidth`, the same width in device pixels.
 */
export function peekClip(
  vp: PeekViewport | undefined,
  deviceWidth: number | undefined,
  width: number
): { x: number; y: number; width: number; height: number; scale: number } | null {
  if (!vp || !(vp.clientWidth >= 1) || !(vp.clientHeight >= 1)) return null
  const zoom = vp.zoom && vp.zoom > 0 ? vp.zoom : 1
  const w = vp.clientWidth * zoom
  const h = vp.clientHeight * zoom
  const dsf = deviceWidth && deviceWidth > 0 ? deviceWidth / w : 1
  return {
    x: vp.pageX * zoom,
    y: vp.pageY * zoom,
    width: w,
    height: h,
    scale: Math.min(1, width / (w * dsf))
  }
}
