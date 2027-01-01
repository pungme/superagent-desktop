import { isHeld, refuseDownload } from './own-page'
import {
  authHeld,
  closeAddress,
  closedBy,
  isClosedSite,
  originOf,
  publicAddress,
  publicText,
  scrubHttpSecrets
} from './http-auth-guard'
import {
  dropPage,
  askedBy,
  focusPage,
  focusPopup,
  popupPlace,
  shutAddress,
  shutsAgentsOut,
  leavesClosedPage,
  signInsForgotten,
  pageClosedBy,
  personRetriesHttpAuth,
  refreshHttpAuth,
  watchHttpAuth
} from './browser-http-auth'
import { recoveringFetch } from './recovering-fetch'
import { raiseOverlays } from './overlay-stack'
import { APP_PLACE } from './pane-key-guard'
import {
  giveKeyboard,
  hasKeyboard,
  keyboardKept,
  logKeyboardWith,
  personActedIn,
  personGesture,
  restoreKeyboard,
  waitForPersonToPause,
  watchPlace
} from './keyboard-owner'
import { detachWhenCaptured } from './capture-guard'
import { clampToContent, paneIsStale, parkedBounds } from './pane-guard'
import {
  isGoogleSignIn,
  isGoogleSignInRejected,
  isHandsOff,
  setHandsOff,
  signInRetryUrl
} from './google-signin'
import { unseenPaneSize } from '../shared/mirror-shot'
import { popupDecision, popupSize } from '../shared/popup-login'
import { applySignInIdentity } from './sign-in-identity'
import {
  BrowserWindow,
  screen,
  WebContentsView,
  Notification,
  ipcMain,
  shell,
  app,
  Menu,
  clipboard,
  dialog,
  session
} from 'electron'
import { connect as tcpConnect } from 'net'
import { fileURLToPath } from 'url'
import { basename, join } from 'path'
import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { execFile } from 'child_process'
import { listeningPids } from './platform-shell'
import { normalizeUrl, broadcastToWindows, SHARED_BROWSER_PARTITION } from './util'
import { kvGet, kvSet } from './store'
import { incognitoProfile, namesEndedIncognito, namesIncognito, onIncognitoEnd, profileFor } from './incognito-ids'
import { parseZooms, withZoom, zoomIn, zoomSite, type Zooms } from '../shared/page-zoom'
import { isPdfPage, pdfZoom, pdfZoomReady } from './pdf-zoom'
import { panesToSleep, isRoutinePane, PANE_IDLE_MS, PANE_SLEEP_TICK_MS } from '../shared/pane-sleep'
import { openInSystemBrowser } from './links'
import { chatTabs } from './chat-browser-tabs'
import {
  guardSession,
  registerSitePermissionsIpc,
  setSiteGrant,
  siteGrants
} from './site-permissions'
import { loadAddress } from './typed-login'
import { addressKey, bareAddress, bareLog, bareText, bareTitle, loggedAddress } from '../shared/bare-address'
import { closeBrowserDownloads, closePaneDownloads, registerPageDownloadsIpc, saveTo, wireDownloads } from './page-downloads'
import { createTabOpeners } from './tab-openers'
import { isFindText, isId, pointOf, speaksFor, type Caller } from './pane-caller'
import { openPopupWindow, popupPagePreferences } from './popup-window'
import { connectionOf } from '../shared/site-address'
import { KIND_LABEL, canRemember, siteName, siteOf, type SiteKind } from '../shared/site-permissions'

// Lightweight pane-lifecycle trail for the "agent-opened pane is blank" reports —
// the bug has never reproduced on demand, so leave breadcrumbs where it happens.
// One line per event in userData/pane-debug.log, rotated once at ~512 KB.
let paneLogWrites = 0

/** Lines from before names and passwords were kept out of the log (2026-12-31). */
export function cleanPaneLogs(file: string): void {
  for (const f of [file, file + '.old']) {
    try {
      const was = readFileSync(f, 'utf8')
      const now = bareLog(was)
      if (now === was) continue
      writeFileSync(f + '.new', now)
      renameSync(f + '.new', f)
    } catch {
      /* not there, or tried again at the next start */
    }
  }
}
export function paneLog(event: string, id: string, detail = ''): void {
  // That something happened, not where: the details are mostly addresses.
  if (namesIncognito(id) || namesIncognito(detail)) {
    id = 'incognito'
    detail = ''
  }
  try {
    const file = join(app.getPath('userData'), 'pane-debug.log')
    if (paneLogWrites === 0) cleanPaneLogs(file)
    // Looked at on the first line and every 500 lines after, not once per run: a run of days
    // that logs heavily (an error loop) grew the file without limit.
    if (paneLogWrites++ % 500 === 0) {
      try {
        if (statSync(file).size > 512 * 1024) renameSync(file, file + '.old')
      } catch {
        /* first run — no log yet */
      }
    }
    // A page signed in to with the browser's own window can have the password in its address.
    const said = authHeld(id) ? '(closed page)' : bareText(publicText(id, detail))
    appendFileSync(file, `${new Date().toISOString()} ${event} ${id} ${said}\n`)
  } catch {
    /* logging must never break browsing */
  }
}
logKeyboardWith(paneLog)

// A browser must tell one story about who it is. Its identity shows up in three
// places — the UA string, the Sec-CH-UA request headers, and
// navigator.userAgentData in JavaScript — and a challenge (Cloudflare Turnstile)
// cross-checks them; any disagreement reads as a browser lying about itself, and
// it refuses to issue the pass, so the "verify you are human" checkbox loops
// forever even under a real human click.
//
// We used to rewrite the Sec-CH-UA header to claim "Google Chrome" — but the
// JavaScript, which we cannot change without a debugger attached, still said
// plain "Chromium". Header said Chrome, JS said Chromium: exactly the
// contradiction the check is built to catch. Measured out-of-band on a
// hand-browsed pane, that mismatch was real.
//
// So we no longer touch any of it beyond stripping "Electron" from the UA
// string. Electron IS Chromium, and left alone it says so honestly and
// consistently in all three places — a real Chromium browser, which challenges
// pass. It presents the same whether the agent is driving or you are, so its
// story never changes mid-session.
//
// This note used to end by saying a consistent Chrome was out of reach, because
// Electron's handshake lacked post-quantum algorithms Chrome had compiled in.
// Measured on Electron 39.8.10 (Chromium 142) against tls.browserleaks.com,
// that is no longer true — and the claim was the wrong shape anyway: what
// Chrome offers is post-quantum KEY AGREEMENT, not signature algorithms. What a
// pane actually sends:
//
//   UA      Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ...
//           Chrome/142.0.7444.265 Safari/537.36   (no Electron, no app token)
//   JA4     t13d1516h2_8daaf6152771_d8a2da3f94cd
//   groups  4588, 29, 23, 24   — 4588 is 0x11EC, X25519MLKEM768
//   exts    ...fe0d...         — encrypted client hello
//
// So the post-quantum key share IS offered, ECH is on, and the cipher list
// hashes to Chrome's own 8daaf6152771. Do not go hunting for a feature flag to
// turn it on: there is no PostQuantumKeyAgreement string in the binary, because
// the flag was deleted when the feature graduated to always-on.
//
// Re-measure before believing this again. It is a fact about one Electron
// version, and the previous version of this paragraph rotted silently into an
// argument for building Chromium from source.

/**
 * Pane states as they change, for anything outside the window that needs to
 * know what a conversation currently has open — the phone shows the page above
 * its chat, the way the desktop shows it beside one.
 */
export const browserBus = new EventEmitter()
const lastState = new Map<string, BrowserPaneState>()

export interface BrowserPaneState {
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  /**
   * Agents are shut out of this page (http-auth-guard.ts), and `url` is only the site signed in to: 'site', the
   * page is that site's; 'page', it came from there, and can be opened again by leaving.
   */
  closed?: 'site' | 'page'
}

/** The page that is there. `getURL` already names one on its way, and one Chromium shows its own error for. */
const arrivedAt = new WeakMap<Electron.WebContents, string>()

/** The name of a page agents are shut out of when its site has none: its own title can have the password in it. */
const CLOSED_TITLE = 'Closed page'

/**
 * Publish what a pane is showing: to anything outside the window (the phone),
 * and — for a pane the window owns — to its omnibar. Every pane reports,
 * including the hidden ones a phone drives, or its page would never appear.
 */
function emitPaneState(id: string, wc: Electron.WebContents, window?: BrowserWindow): void {
  if (wc.isDestroyed()) return
  const empty = emptyPanes.has(id)
  const errUrl = errorUrlByPane.get(id)
  // The address and title go to the address history, the saved tabs and the new-tab page, which agents can
  // read later: of a page the person signed in to with the browser's own window, only that site leaves here.
  // Our own new-tab page is no address: it is still there while the site typed over it asks for a sign-in.
  const at = errUrl ?? (wc.getURL().startsWith(OUR_PAGE) ? '' : wc.getURL())
  const by = empty ? null : (pageClosedBy(wc) ?? closedBy(id, at))
  const url = empty ? '' : by === null ? bareAddress(scrubHttpSecrets(at, id)) : publicAddress(id, at, by)
  const state: BrowserPaneState = {
    // Never the name and password an address was typed with: this goes to the window, which saves it,
    // to the phone and to the agents' tab list.
    url,
    title: empty || (!at && by === null)
      ? 'New tab'
      : errUrl && by === null
        ? `Couldn't load ${hostOf(url) || 'the page'}`
        : by === null
          ? bareText(wc.getTitle())
          : hostOf(url) || CLOSED_TITLE,
    canGoBack: !empty && wc.navigationHistory.canGoBack(),
    canGoForward: !empty && wc.navigationHistory.canGoForward(),
    // isLoading() also stays true while one subresource (a long-poll, a stalled
    // request) never finishes, which left the reload button spinning on a page
    // that had long since loaded. The document's load event ends the spinner.
    loading: !empty && wc.isLoading() && !docLoaded.has(id),
    ...(by === null ? {} : { closed: isClosedSite(id, at) ? 'site' : 'page' })
  }
  lastState.set(id, state)
  browserBus.emit('state', { paneId: id, state })
  if (window && !window.isDestroyed()) {
    const going = empty ? '' : shutAddress(wc)
    const site = at ? null : originOf(publicAddress(id, going, by))
    const asked = empty ? null : askedBy(wc)
    // `bar` and `tabName` are for the person's eyes only, so they say where the page really is; nothing keeps them, and
    // no agent is told. While a sign-in is asked for that is the site of the question on screen and nothing else: not
    // the page still there, where it is going or its title, which would vouch for another one just when the password
    // is typed (J1, K1).
    const here = asked ? asked.site : by !== null ? (originOf(at) ?? originOf(going)) : null
    const typed = !at && by === null && (!asked || originOf(going) === asked.site)
    const bar = typed ? bareAddress(scrubHttpSecrets(going, id)) : here ? `${here}/` : ''
    const tabName = asked ? hostOf(here ?? '') || 'Sign in' : here && here !== (originOf(url) ?? site) ? hostOf(here) : ''
    window.webContents.send(`browser:state:${id}`, {
      ...state,
      // A proxy asks and the page has no site: no name at all, rather than the page's own.
      ...(bar || asked ? { bar } : {}),
      ...(tabName ? { tabName } : {}),
      ...(site ? { asksAt: `${site}/` } : {}),
      asks: shutsAgentsOut(wc),
      ...(asked ? { asking: asked.n } : {}),
      favicon: empty ? undefined : faviconByPane.get(id),
      empty,
      failed: !empty && !!errUrl,
      // By the page's own address: `url` has no login in it. A page agents are shut out of is not written down.
      arrived: !empty && !errUrl && by === null && arrivedAt.get(wc) === at,
      pdf: pdfPages.get(id)
    })
  }
}

/** Panes whose current document has fired its load event (or failed). */
const docLoaded = new Set<string>()

/** How long after the document is ready a page may keep loading before the toolbar calls it loaded. */
const READY_GRACE_MS = 2500

function trackDocLoaded(id: string, wc: Electron.WebContents, emit: () => void): void {
  const here = (url: string): void => {
    arrivedAt.set(wc, url)
    emit()
  }
  wc.on('did-navigate', (_e, url) => here(url))
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => isMainFrame && here(url))
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
    docLoaded.add(id)
    emit()
  }
  wc.on('did-finish-load', done)
  wc.on('did-fail-load', (_e, _c, _d, _u, isMainFrame) => {
    if (isMainFrame) done()
  })
  // A stalled image, stylesheet or frame blocks the load event for good; the
  // page is usable once its document is ready, so give the rest a short grace.
  wc.on('dom-ready', () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      if (!wc.isDestroyed() && wc.isLoading()) done()
    }, READY_GRACE_MS)
  })
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      docLoaded.delete(id)
      if (timer) clearTimeout(timer)
      timer = undefined
    }
  })
  wc.once('destroyed', () => {
    if (timer) clearTimeout(timer)
    // Another page may have the pane by now (freshPage).
    if (!livePage(panes.get(id)) || livePage(panes.get(id)) === wc) docLoaded.delete(id)
  })
}

/** The live panes and what they are showing (a page, not the empty state). */
export function openPanes(): { paneId: string; state: BrowserPaneState }[] {
  const out: { paneId: string; state: BrowserPaneState }[] = []
  for (const [id, state] of lastState) {
    if (panes.has(id) && /^https?:/i.test(state.url)) out.push({ paneId: id, state })
  }
  return out
}

// Latest favicon per pane, inlined as a data: URI (the app CSP allows data: but
// not remote https: images, so we fetch the bytes here rather than in the renderer).
const faviconByPane = new Map<string, string>()

async function fetchFavicon(id: string, url: string, onReady: () => void): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return
  try {
    // Main's own fetch announces itself as Electron. A site that has just
    // served a page to "Chrome" then sees a favicon request from Electron on
    // the same connection — which is worse than either alone, and is the kind
    // of contradiction bot detection is built to spot.
    const options = { headers: { 'User-Agent': chromeUserAgent(app.userAgentFallback) } }
    // The app's own session keeps a cache on disk, with the address of every icon.
    const res = await (namesIncognito(id)
      ? session.fromPartition(profileFor(id, 'incognito')).fetch(url, options)
      : recoveringFetch(url, options))
    if (!res.ok) return
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0 || buf.length > 200_000) return // skip empty/absurd
    const type = res.headers.get('content-type') || 'image/png'
    faviconByPane.set(id, `data:${type};base64,${buf.toString('base64')}`)
    onReady()
  } catch {
    // A favicon that won't load just leaves the fallback icon — never a problem.
  }
}

// Present as plain Chrome. The default Electron UA carries "Electron/x" and the
// app-name token, which bot-detection (Cloudflare et al.) flags as automated and
// then challenges on every visit. Stripping those tokens leaves a normal Chrome UA.
function chromeUserAgent(defaultUA: string): string {
  return defaultUA
    .replace(new RegExp(` ${app.getName()}/[^ ]+`, 'i'), '')
    .replace(/ Electron\/[^ ]+/i, '')
}

/**
 * The pane's only identity change: strip "Electron" from the UA string.
 *
 * Everything else is left exactly as Chromium reports it, so the UA, the
 * Sec-CH-UA headers and navigator.userAgentData all agree on their own (see the
 * note above). No debugger is attached for identity — attaching one flips
 * navigator.webdriver true and is a bot tell in itself, and a permanent one
 * also blocked the automation tools from attaching their own.
 */
export function applyBrowserIdentity(wc: Electron.WebContents): void {
  const chromeUA = chromeUserAgent(wc.getUserAgent())
  wc.setUserAgent(chromeUA)
  // …and a Firefox on Google's sign-in pages, which refuse a bare Chromium.
  applySignInIdentity(wc, chromeUA)
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

interface BrowserPane {
  id: string
  view: WebContentsView
  window: BrowserWindow
  visible: boolean
  /**
   * The pane's size the last time it was on screen, for laying it out the same
   * shape while it composites unseen for the phone (see ensureCompositing).
   */
  shown?: { width: number; height: number }
  /** Session partition, kept so the mobile twin can share logins. */
  partition: string
  /**
   * The corner radius this pane should have.
   *
   * Kept here rather than set once and forgotten: the radius is a property of
   * the native layer, and the layer is rebuilt when the view is detached and
   * re-attached (which happens whenever the pane is hidden and shown, or the
   * user leaves the app and comes back). Setting it and walking away left
   * square corners inside a rounded window.
   */
  radius: number
  /** Made hidden for an agent or the phone (ensureOffscreenPane), not by the window. */
  offscreen?: boolean
}

const panes = new Map<string, BrowserPane>()

/**
 * Pages that sleep (shared/pane-sleep.ts): a hidden page nobody reached for in PANE_IDLE_MS is
 * closed, its renderer process with it, and woken where it was on the next reach (the window
 * showing it, an agent's tool, the phone). Every page an agent ever opened used to keep its
 * renderer until its chat was deleted: 26 processes after a day of agents.
 */
const paneUsedAt = new Map<string, number>()
const paneHiddenAt = new Map<string, number>()
interface Sleeper {
  window: BrowserWindow
  partition: string
  url: string
  history?: { entries: Electron.NavigationEntry[]; index: number }
  empty: boolean
  offscreen: boolean
  /** Agents were shut out of it, by a sign-in to this site: they still are when it wakes. */
  closed: string | null
}
const sleeping = new Map<string, Sleeper>()
/** Pages closed on purpose: their renderer's exit is not a crash to report. */
const closingOnPurpose = new WeakSet<Electron.WebContents>()
/** Woken pages restoring their history: a failed step there gets no error page (wakePane retries). */
const restoring = new Set<string>()
function touchPane(id: string): void {
  paneUsedAt.set(id, Date.now())
}

// The "both" viewport's second engine: one shared mobile twin (only one pane is
// on screen at a time), same partition as its primary so logins carry over,
// URL-synced one way — the desktop side drives.
let twin: { view: WebContentsView; forPane: string; offNav: () => void } | null = null

/** The phone-sized copy of a pane's page, beside it. A pane that gets a new page gets a new copy. */
function makeTwin(pane: BrowserPane, bounds: Electron.Rectangle, zoom: number): void {
  const view = new WebContentsView({
    webPreferences: {
      partition: pane.partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  view.setBackgroundColor('#ffffff')
  view.setBorderRadius?.(10)
  wireContextMenu(view, pane.window)
  // Closed when the page it copies is: not because of a copy or a pop-up of the page before, still closing.
  watchHttpAuth(view.webContents, pane.id, pane.window, 'twin', undefined, undefined, pageClosedBy(pane.view.webContents))
  const wc = pane.view.webContents
  const sync = (): void => {
    const url = wc.getURL()
    if (url && twin && twin.view.webContents.getURL() !== url)
      twin.view.webContents.loadURL(url).catch(() => {})
  }
  wc.on('did-navigate', sync)
  twin = { view, forPane: pane.id, offNav: () => wc.removeListener('did-navigate', sync) }
  sync()
  placeTwin(pane, bounds, zoom)
}
function placeTwin(pane: BrowserPane, bounds: Electron.Rectangle, zoom: number): void {
  if (!twin) return
  pane.window.contentView.addChildView(twin.view)
  raiseOverlays(pane.window)
  twin.view.setBounds(bounds)
  twin.view.webContents.setZoomFactor(Math.max(0.2, zoom))
}

function destroyTwin(window: BrowserWindow): void {
  if (!twin) return
  twin.offNav()
  // Its views and closing words can come back to us here.
  const { view } = twin
  twin = null
  if (!window.isDestroyed()) window.contentView.removeChildView(view)
  // Now, not when it is gone: a copy that takes its place would find a closed page.
  dropPage(view.webContents)
  view.webContents.close()
}

/** Set by index.ts: no agent has used this pane or the screen for a while (login-hand.ts). */
let noAgentNear: (paneId: string) => boolean = () => false
export function setNoAgentNear(fn: typeof noAgentNear): void {
  noAgentNear = fn
}

const wiredSessions = new WeakSet<Electron.Session>()

/** Everything a page's session needs before it loads anything: PDFs, permissions, downloads. */
function wireSession(ses: Electron.Session): void {
  if (wiredSessions.has(ses)) return
  wiredSessions.add(ses)
  // Before the downloads: a local PDF's own save is settled first.
  wirePdfSaveBack(ses)
  const paneOf = (wc: Electron.WebContents): BrowserPane | null => {
    const id = paneIdOfWebContents(wc)
    return (id && panes.get(id)) || null
  }
  guardSession(ses, paneOf, (pane) => leaveFull(pane.id))
  wireDownloads(ses, {
    gestureOf: (pane, wc) => {
      if (!noAgentNear(pane.id)) return null
      // Their click opened the tab this file came in: the same click, also for the page they clicked in.
      const opened = wc.getURL() ? undefined : tabOpener.gestureOf(paneIdOfWebContents(wc) ?? '')
      const at =
        opened !== undefined ? opened : pane.visible ? personGesture(pane.window, pane.id) : null
      return at === null ? null : `${pane.window.id} ${at}`
    },
    paneOf: (wc) => {
      const pane = paneOf(wc) ?? panes.get(popupOpener.get(wc) ?? '') ?? null
      // A link that opened a tab only to be a file: the row goes where the person clicked, the empty tab away.
      const from = pane && !wc.getURL() ? tabOpener.of(pane.id) : undefined
      const opener = from && panes.get(from.id)
      if (!pane || !opener) return pane
      setImmediate(() => tabsCommand(pane.window, pane.id, 'close'))
      return opener
    }
  })
}

// Sessions that already route PDF saves back to the source file.
const pdfSaveWired = new WeakSet<Electron.Session>()

/**
 * Chromium's PDF viewer can fill forms and annotate, but its edits live only in
 * the viewer — the download button is the sole way out, and by default it asks
 * where to put a COPY. When the pane is showing a local PDF, point that download
 * back at the original file instead: the viewer's ⬇ becomes a real Save.
 * Downloads from actual web pages keep the normal save dialog.
 */
function wirePdfSaveBack(ses: Electron.Session): void {
  if (pdfSaveWired.has(ses)) return
  pdfSaveWired.add(ses)
  ses.on('will-download', (e, item, wc) => {
    // Pushed by a page "Get my invoices" only looks at: refused, and no row for it (own-page.ts).
    if (refuseDownload(e, wc)) return
    try {
      const pageUrl = wc.getURL()
      if (!pageUrl.startsWith('file://') || !/\.pdf$/i.test(pageUrl.split('?')[0])) return
      if (item.getMimeType() !== 'application/pdf') return
      const target = fileURLToPath(pageUrl.split('?')[0])
      item.setSavePath(target)
      item.once('done', (_ev, state) => {
        // macOS keeps notifications: an incognito chat's file is not named in one.
        if (!Notification.isSupported() || namesIncognito(paneIdOfWebContents(wc) ?? popupOpener.get(wc))) return
        new Notification(
          state === 'completed'
            ? { title: 'PDF saved', body: basename(target) }
            : { title: 'PDF save failed', body: `${basename(target)} — ${state}` }
        ).show()
      })
    } catch {
      // fall through to the default save dialog
    }
  })
}

/**
 * Where a right-clicked image should be written, and under what name. Electron
 * hands us `suggestedFilename` for a real URL; a data: URI (an inlined icon, a
 * canvas export) has no path to take a name from, so one is built from its MIME
 * type instead.
 */
function suggestedImageName(url: string, suggested?: string): string {
  if (suggested) return suggested
  const dataMatch = /^data:image\/([a-zA-Z0-9.+-]+)/.exec(url)
  if (dataMatch) return `image.${dataMatch[1].split('+')[0]}`
  try {
    return basename(new URL(url).pathname) || 'image.png'
  } catch {
    return 'image.png'
  }
}

/**
 * "Save Image As…" for a context menu: ask where, then let the session's own
 * download machinery fetch it (cookies and referrer intact, so this also works
 * on images gated behind a login) straight to that path.
 */
async function saveImageAs(
  window: BrowserWindow,
  wc: Electron.WebContents,
  url: string,
  suggested?: string
): Promise<void> {
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: suggestedImageName(url, suggested)
  })
  if (canceled || !filePath) return
  saveTo(wc, url, filePath)
}

/**
 * The app's own window has no right-click menu either (Electron gives a
 * window none), so an image in a conversation or the picture viewer could be
 * neither copied nor saved: "why can't I right-click the image in the modal".
 * The same items as the page's, for what applies in the app: an image, a
 * link, a text field, a selection. Nothing when none applies, rather than a
 * menu of greyed-out page things. The template is built apart from the popup
 * so a test can see it without a native menu appearing.
 */
export function appContextTemplate(
  wc: Pick<Electron.WebContents, 'copyImageAt' | 'cut' | 'copy' | 'paste' | 'selectAll'>,
  params: Pick<
    Electron.ContextMenuParams,
    'linkURL' | 'mediaType' | 'srcURL' | 'x' | 'y' | 'isEditable' | 'editFlags' | 'selectionText'
  >,
  saveImage: (url: string) => void,
  /** A web link in the app: open it in the pane beside the chat, or in the Mac's browser (links.ts). */
  openLink?: { pane: (url: string) => void; system: (url: string) => void }
): Electron.MenuItemConstructorOptions[] {
  const template: Electron.MenuItemConstructorOptions[] = []
  const sep = (): void => {
    if (template.length) template.push({ type: 'separator' })
  }
  if (params.linkURL && /^https?:/i.test(params.linkURL)) {
    const url = params.linkURL
    if (openLink)
      template.push(
        { label: 'Open in Superagent Browser', click: () => openLink.pane(url) },
        { label: 'Open in Default Browser', click: () => openLink.system(url) },
        { type: 'separator' }
      )
    template.push({ label: 'Copy Link', click: () => clipboard.writeText(url) })
  }
  if (params.mediaType === 'image' && params.srcURL) {
    sep()
    template.push(
      { label: 'Save Image As…', click: () => saveImage(params.srcURL) },
      { label: 'Copy Image', click: () => wc.copyImageAt(params.x, params.y) }
    )
    // A picture pasted into a chat is its bytes, not an address worth copying.
    if (/^https?:/i.test(params.srcURL))
      template.push({
        label: 'Copy Image Address',
        click: () => clipboard.writeText(params.srcURL)
      })
  }
  if (params.isEditable) {
    sep()
    const { editFlags } = params
    template.push(
      { label: 'Cut', enabled: editFlags.canCut, click: () => wc.cut() },
      { label: 'Copy', enabled: editFlags.canCopy, click: () => wc.copy() },
      { label: 'Paste', enabled: editFlags.canPaste, click: () => wc.paste() },
      { type: 'separator' },
      { label: 'Select All', enabled: editFlags.canSelectAll, click: () => wc.selectAll() }
    )
  } else if (params.selectionText) {
    sep()
    template.push({ label: 'Copy', click: () => wc.copy() })
  }
  return template
}

export function wireAppContextMenu(window: BrowserWindow): void {
  const wc = window.webContents
  wc.on('context-menu', (_e, params) => {
    const template = appContextTemplate(
      wc,
      params,
      (url) => {
        void saveImageAs(window, wc, url, params.suggestedFilename)
      },
      {
        pane: (url) => wc.send('link:open-pane', url),
        system: (url) => openInSystemBrowser(url)
      }
    )
    if (template.length) Menu.buildFromTemplate(template).popup({ window })
  })
}

/**
 * The page's own right-click menu. A WebContentsView gets none of Chromium's
 * built-in one — that belongs to a top-level browser window, which this isn't —
 * so without this, right-clicking the pane did nothing at all. Built from the
 * event's params rather than one fixed list, so a link, an image, a text field
 * and a plain page each offer only what actually applies; several can combine
 * (an image inside a link gets both).
 */
function wireContextMenu(view: WebContentsView, window: BrowserWindow): void {
  const wc = view.webContents
  wc.on('context-menu', (_e, params) => {
    // A right-click from the phone: the page gets its contextmenu event, but
    // no native menu opens on a Mac nobody may be sitting at.
    if ((phoneMenuUntil.get(wc) ?? 0) > Date.now()) return
    const template: Electron.MenuItemConstructorOptions[] = []
    const sep = (): void => {
      if (template.length) template.push({ type: 'separator' })
    }

    const id = paneIdOfWebContents(wc)
    // The word first, as everywhere on the Mac.
    if (params.misspelledWord) {
      for (const word of params.dictionarySuggestions.slice(0, 5))
        template.push({ label: word, click: () => wc.replaceMisspelling(word) })
      if (!params.dictionarySuggestions.length)
        template.push({ label: 'No Suggestions', enabled: false })
      template.push({
        label: `Learn “${params.misspelledWord}”`,
        click: () => void wc.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      })
      sep()
    }
    if (params.linkURL) {
      const link = params.linkURL
      if (id && isNavigable(link) && hasTabs(id))
        template.push({ label: 'Open Link in New Tab', click: () => void openInTab(id, link, true) })
      template.push({ label: 'Copy Link', click: () => clipboard.writeText(link) })
    }

    if (params.mediaType === 'image' && params.srcURL) {
      sep()
      template.push(
        {
          label: 'Save Image As…',
          click: () => void saveImageAs(window, wc, params.srcURL, params.suggestedFilename)
        },
        ...(id && /^https?:/i.test(params.srcURL) && hasTabs(id)
          ? [
              {
                label: 'Open Image in New Tab',
                click: () => void openInTab(id, params.srcURL, true)
              }
            ]
          : []),
        // The rendered pixels, not a re-fetch — works even behind a login the
        // agent's own network fetch wouldn't carry, and never fights hotlink
        // protection.
        { label: 'Copy Image', click: () => wc.copyImageAt(params.x, params.y) },
        { label: 'Copy Image Address', click: () => clipboard.writeText(params.srcURL) }
      )
    }

    if (params.isEditable) {
      sep()
      const { editFlags } = params
      template.push(
        { label: 'Cut', enabled: editFlags.canCut, click: () => wc.cut() },
        { label: 'Copy', enabled: editFlags.canCopy, click: () => wc.copy() },
        { label: 'Paste', enabled: editFlags.canPaste, click: () => wc.paste() },
        { type: 'separator' },
        { label: 'Select All', enabled: editFlags.canSelectAll, click: () => wc.selectAll() }
      )
    } else if (params.selectionText) {
      sep()
      const query = bareTitle(params.selectionText.trim()).trim().slice(0, 60)
      template.push({ label: 'Copy', click: () => wc.copy() })
      if (query)
        template.push({
          label: `Search Google for “${query}”`,
          click: () => wc.loadURL(`https://www.google.com/search?q=${encodeURIComponent(query)}`)
        })
    }

    if (!template.length) {
      // Nothing more specific applied: the handful of things a right-click
      // offers on a plain browser page.
      template.push(
        {
          label: 'Back',
          enabled: wc.navigationHistory.canGoBack(),
          click: () => wc.navigationHistory.goBack()
        },
        {
          label: 'Forward',
          enabled: wc.navigationHistory.canGoForward(),
          click: () => wc.navigationHistory.goForward()
        },
        {
          label: 'Reload',
          click: () => {
            if (wc.isLoading()) wc.stop()
            wc.reloadIgnoringCache()
          }
        },
        { type: 'separator' },
        { label: 'Copy Page URL', click: () => clipboard.writeText(bareAddress(wc.getURL())) },
        { type: 'separator' },
        ...(id ? libraryItems(/^https?:/i.test(wc.getURL()), askLibrary(window, id)) : []),
        { type: 'separator' },
        { label: 'Find in Page…', click: () => id && sendKey(window, id, 'find') },
        { label: 'Print…', click: () => wc.print({ printBackground: true }) },
        { label: 'Save Page as PDF…', click: () => void savePageAsPdf(window, wc) }
      )
    }

    Menu.buildFromTemplate(template).popup({ window })
  })
}

/** The chat's browser a tab belongs to: "<base>::t…" is one of its later tabs. */
const tabBase = (id: string): string => id.replace(/::t[^:]*$/, '')
/** Its tab strip is up, so a new tab has somewhere to go. */
const hasTabs = (id: string): boolean => chatTabs(tabBase(id)).some((t) => t.id === id)

/** The page a pop-up window came from. */
const popupOpener = new WeakMap<Electron.WebContents, string>()
const tabOpener = createTabOpeners()

function tabsCommand(window: BrowserWindow, id: string, op: string): void {
  if (!window.isDestroyed())
    window.webContents.send('browser:tabs-command', { basePaneId: tabBase(id), op, tabId: id })
}

/** A tab from a closed page: the address it really opens on, kept out of the window, and what closed it. */
const opensOn = new Map<string, { url: string; by: string }>()

/** Ask the strip for a tab beside this one. False: this pane has no tabs. */
function openInTab(id: string, url: string, background: boolean): boolean {
  const pane = panes.get(id)
  if (!pane || pane.window.isDestroyed() || !hasTabs(id)) return false
  // The tab's name is ours, so what it downloads can be told to belong here.
  const tabId = `${tabBase(id)}::t${Date.now()}-${randomUUID().slice(0, 4)}`
  tabOpener.opened(tabId, id, personGesture(pane.window, id))
  // A closed page picked this address, however the tab is asked for (a click, the page's menu): the tab is
  // closed too, and the strip, which saves its tabs, hears only the site.
  const by = pageClosedBy(pane.view.webContents)
  if (by !== null) {
    closeAddress(id, url, by)
    opensOn.set(tabId, { url, by })
    // Something to open, also when there is no site to name: the tab then goes to `opensOn`.
    url = publicAddress(id, url) || 'about:blank'
  }
  if (!background && hasKeyboard(pane.window, id))
    keyboardMoves.set(tabBase(id), { from: id, at: Date.now() })
  pane.window.webContents.send('browser:tabs-command', {
    basePaneId: tabBase(id),
    op: 'open',
    url,
    tabId,
    background,
    after: id
  })
  return true
}

/** A browser key pressed in the page, answered by the pane's own window. */
type PaneKey = 'find' | 'find-next' | 'find-prev'
function sendKey(window: BrowserWindow, id: string, key: PaneKey): void {
  if (!window.isDestroyed()) window.webContents.send(`browser:key:${id}`, key)
}

/** The page as a PDF, where the person says. */
async function savePageAsPdf(window: BrowserWindow, wc: Electron.WebContents): Promise<void> {
  const title = wc.getTitle().replace(/[/\\:]/g, '-').slice(0, 120) || 'Page'
  const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: `${title}.pdf` })
  if (canceled || !filePath || wc.isDestroyed()) return
  try {
    writeFileSync(filePath, await wc.printToPDF({ printBackground: true, preferCSSPageSize: true }))
  } catch (e) {
    dialog.showErrorBox('The PDF could not be saved', String((e as Error).message ?? e))
  }
}

/**
 * The lock in the address bar: whether what is typed here is private on its way, what the site may use, and
 * clearing what it keeps. A native menu: only the person's pointer or keys reach it.
 */
export type LibraryAsk = 'history' | 'bookmarks' | 'add'
/** The person's own list of pages, from a page's menus. */
const libraryItems = (page: boolean, open: (what: LibraryAsk) => void): Electron.MenuItemConstructorOptions[] => [
  ...(page ? [{ label: 'Bookmark This Page…', click: () => open('add') }] : []),
  { label: 'Bookmarks', click: () => open('bookmarks') },
  { label: 'History', click: () => open('history') }
]
const askLibrary =
  (window: BrowserWindow, paneId: string) =>
  (what: LibraryAsk): void => {
    if (!window.isDestroyed()) window.webContents.send('browser-library:open', { what, paneId })
  }

export function siteMenuTemplate(
  url: string,
  kept: Partial<Record<SiteKind, 'allow' | 'block'>>,
  act: {
    set: (site: string, kind: SiteKind, value: 'allow' | 'block' | null) => void
    clear: (site: string) => void
    library: (what: LibraryAsk) => void
  },
  loaded = true
): Electron.MenuItemConstructorOptions[] {
  const site = siteOf(url)
  if (!site) return [{ label: 'Not a website', enabled: false }]
  const connection = connectionOf(url)
  return [
    { label: siteName(site), enabled: false },
    {
      label: !loaded
        ? 'This page did not load'
        : connection === 'secure'
          ? 'The connection is secure'
          : connection === 'local'
            ? 'A page on this Mac'
            : 'Not secure: others can read what you type here',
      enabled: false
    },
    { type: 'separator' },
    ...(Object.keys(KIND_LABEL) as SiteKind[]).filter(canRemember).map((kind) => ({
      label: KIND_LABEL[kind],
      submenu: (
        [
          ['Ask', null],
          ['Allow', 'allow'],
          ['Don’t Allow', 'block']
        ] as const
      ).map(([label, value]) => ({
        label,
        type: 'radio' as const,
        checked: (kept[kind] ?? null) === value,
        click: () => act.set(site, kind, value)
      }))
    })),
    { type: 'separator' },
    ...libraryItems(true, act.library),
    { type: 'separator' },
    { label: 'Clear What This Site Keeps…', click: () => act.clear(site) }
  ]
}

async function clearSite(window: BrowserWindow, id: string, site: string): Promise<void> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    message: `Clear what ${siteName(site)} keeps?`,
    detail: 'Its cookies and saved data go, for you and your agents. You will be signed out there.',
    buttons: ['Clear', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  })
  const wc = getPaneWebContents(id)
  if (response !== 0 || !wc) return
  await clearSiteData(wc.session, site)
  forgetZoom(id, zoomSite(site))
  if (siteOf(wc.getURL()) === site) wc.reloadIgnoringCache()
}

export async function clearSiteData(ses: Electron.Session, site: string): Promise<void> {
  // By address: a site's cookies are often its whole domain's, which clearing by origin leaves.
  for (const c of await ses.cookies.get({ url: site })) {
    const host = (c.domain ?? new URL(site).hostname).replace(/^\./, '')
    await ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`, c.name)
  }
  await ses.clearStorageData({ origin: site })
}

/**
 * file:// is reachable only through `browser:navigate`, which our own UI calls
 * (clicking a file in the tree). It stays out of isNavigable so a remote page
 * can't reach local files via target=_blank.
 */
function isLocalFile(url: string): boolean {
  try {
    return new URL(url).protocol === 'file:'
  } catch {
    return false
  }
}

function isNavigable(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return u
  }
}
const OUR_PAGE = 'data:text/html;charset=utf-8,'
// A themed "new tab" page loaded into a blank browser project, theme-aware via prefers-color-scheme. An agent can read
// it like any page, so the person's most visited pages are not in it: the window draws those over it (NewTabPage.tsx).
// Panes showing it are tracked so the URL bar/title report blank, not the data: URL.
const EMPTY_PAGE =
  OUR_PAGE +
  encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8"><style>
:root{--bg:#fff;--fg:rgba(0,0,0,.85);--muted:#8a8a8e;--card:#f4f4f6;--line:#e6e6e9;--hover:#f2f2f4}
@media(prefers-color-scheme:dark){:root{--bg:#1e1f24;--fg:rgba(255,255,255,.86);--muted:#83848a;--card:#26272e;--line:rgba(255,255,255,.09);--hover:rgba(255,255,255,.05)}}
*{margin:0;box-sizing:border-box}html,body{height:100%}
body{background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;-webkit-font-smoothing:antialiased}
.wrap{text-align:center;width:min(420px,100% - 32px)}
.mark{width:64px;height:64px;border-radius:18px;background:var(--card);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;margin:0 auto 18px}
.mark svg{width:29px;height:29px;stroke:var(--muted);fill:none;stroke-width:1.5;stroke-linecap:round}
h1{font-size:17px;font-weight:600;letter-spacing:-.01em}
.sub{margin-top:6px;font-size:13px;color:var(--muted);line-height:1.5}
</style></head><body><div class="wrap">
<div class="mark"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 2.6 15.3 0 18M12 3c-2.6 2.7-2.6 15.3 0 18"/></svg></div>
<h1>New tab</h1><div class="sub">Type a URL in the bar above — or ask the agent to open a page for you.</div>
</div></body></html>`)
const emptyPanes = new Set<string>()

// A failed main-frame load used to leave the pane silently blank (the
// empty-pane reports). Show a themed error page instead; the pane keeps
// reporting the *intended* URL so the omnibox never goes blank, and the page
// links back to it for a one-click retry.
const errorUrlByPane = new Map<string, string>()
function errorStateUrl(target: string, desc: string): string {
  const host = hostOf(target)
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{--bg:#fff;--fg:rgba(0,0,0,.85);--muted:#8a8a8e;--card:#f4f4f6;--line:#e6e6e9}
@media(prefers-color-scheme:dark){:root{--bg:#1e1f24;--fg:rgba(255,255,255,.86);--muted:#83848a;--card:#26272e;--line:rgba(255,255,255,.09)}}
*{margin:0;box-sizing:border-box}html,body{height:100%}
body{background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;-webkit-font-smoothing:antialiased}
.wrap{text-align:center;width:min(420px,80%)}
.mark{width:64px;height:64px;border-radius:18px;background:var(--card);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;margin:0 auto 18px}
.mark svg{width:29px;height:29px;stroke:var(--muted);fill:none;stroke-width:1.5;stroke-linecap:round}
h1{font-size:17px;font-weight:600;letter-spacing:-.01em}
.sub{margin-top:6px;font-size:13px;color:var(--muted);line-height:1.5;word-break:break-all}
.err{margin-top:4px;font-size:11px;color:var(--muted);font-family:ui-monospace,Menlo,monospace}
.retry{display:inline-block;margin-top:18px;padding:8px 18px;border-radius:8px;background:var(--card);border:1px solid var(--line);color:var(--fg);text-decoration:none;font-size:13px;font-weight:600}
</style></head><body><div class="wrap">
<div class="mark"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 8l8 8M16 8l-8 8"/></svg></div>
<h1>Couldn&rsquo;t load ${esc(host)}</h1>
<div class="sub">${esc(target)}</div>
<div class="err">${esc(desc)}</div>
<a class="retry" href="${esc(target)}">Try again</a>
</div></body></html>`
  return OUR_PAGE + encodeURIComponent(html)
}

/**
 * Run agent-driven browser work without letting the app steal the user's focus.
 *
 * A page can ask to be activated (window.focus(), and Chromium raises the
 * window when content it just loaded takes focus). Nothing in our code calls
 * focus() — the request comes from the web contents — so the only reliable
 * defence is to make the window unable to accept activation while an agent
 * drives it. A non-focusable window cannot be raised by anyone.
 *
 * Only engages when the app is already in the background: if the user is
 * sitting in Superagent, nothing changes for them. Ref-counted so overlapping
 * tool calls can't restore it early, with a hard timeout so a hung load can
 * never leave the window permanently unclickable.
 */
let guardDepth = 0
// Bumped on every hard release (e.g. the user clicking the app), so the finally
// blocks of withoutStealingFocus calls that were in flight BEFORE that release
// don't decrement the fresh count a later call has since built up.
let guardGen = 0
let guardTimer: ReturnType<typeof setTimeout> | null = null
let focusGuardActive = false

/**
 * Nothing here flips the activation policy any more.
 *
 * It used to: 'prohibited' is the only thing that stops a finished page load
 * raising the window, so the guard set it while an agent worked. It is also
 * what removes the app from the Dock and makes it unclickable — the protection
 * and the disappearance were the same act, and on a real log the app spent
 * thirty minutes delisted, once for fifty-two seconds in a row.
 *
 * So the guard keeps the half that costs nothing: it remembers which app you
 * were in and hands focus straight back if Superagent ends up in front
 * (`rememberFrontApp` and the focus-return path below). That is weaker — the
 * window can surface for a moment before it bounces — but a flicker you can
 * click through beats an app that is not in the Dock at all.
 *
 * If the bounce turns out not to catch some activation, the answer is to make
 * the bounce faster, not to bring back a policy that hides the app.
 */

/**
 * Keep the app from jumping in front of the user while an agent drives the
 * browser.
 *
 * Measured, not guessed: an attached WebContentsView takes focus when its page
 * finishes loading (and again when it is attached), and macOS activates the
 * whole app to deliver that focus. Neither detaching the view nor
 * win.setFocusable(false) stops it — the window still receives focus and the
 * app still comes forward. The only thing that does is the app's activation
 * policy: 'prohibited' makes NSApp refuse activation outright.
 *
 * So the guard flips the policy for the duration of the agent's action plus a
 * short tail, and only when the user is already in another app. It is
 * ref-counted (agents chain calls), has a 30s backstop, and is dropped the
 * moment the user focuses the window themselves.
 */

/**
 * Belt and braces. The activation policy stops most activations, but a request
 * created by a page load can survive it and land later. So we also remember who
 * the user was actually working in, and hand focus straight back if we ever end
 * up in front. Worst case that is a flicker; without it the app steals the
 * session. Bundle ids come from lsappinfo (no permissions needed, unlike
 * System Events).
 */
let lastAppUserWasIn: string | null = null
let frontAppBeforeGuard: string | null = null
let focusReturnedThisCycle = false
let guardEndedAt = 0

/**
 * Kept warm: when our window loses focus we note which app the user moved to,
 * so the guard has a target ready the instant it needs one (looking it up at
 * engage time was too late — the shell call hadn't returned before the stolen
 * focus arrived).
 */
export function noteUserLeftApp(): void {
  if (process.platform !== 'darwin') return
  execFile('/bin/sh', ['-c', 'lsappinfo info -only bundleid $(lsappinfo front)'], (err, out) => {
    if (err) return
    const id = /"(?:CFBundleIdentifier|LSBundleID)"="([^"]+)"/.exec(out)?.[1]
    // Never target ourselves — that would turn the guard into the hijack.
    if (id && !/superagent|electron/i.test(id)) {
      lastAppUserWasIn = id
      if (focusGuardActive && !frontAppBeforeGuard) frontAppBeforeGuard = id
      paneLog('user-left-to', 'window', id)
    }
  })
}

function rememberFrontApp(): void {
  frontAppBeforeGuard = lastAppUserWasIn
  focusReturnedThisCycle = false
  // Refresh in the background too: the window may never have been focused this
  // run (so no blur ever fired), and the lookup returns long before a stolen
  // activation lands ~500ms later.
  noteUserLeftApp()
}

/**
 * Called when our window takes focus during (or just after) agent work: give it
 * back. The tail matters — a page's activation request can be queued while the
 * policy forbids it and only land once the policy is restored.
 */
export function isFocusGuardActive(): boolean {
  return focusGuardActive
}

export function allowUserFocus(): void {
  frontAppBeforeGuard = null
}

export function returnFocusToUser(): void {
  const justAfter = Date.now() - guardEndedAt < 2500
  if ((!focusGuardActive && !justAfter) || focusReturnedThisCycle || !frontAppBeforeGuard) return
  focusReturnedThisCycle = true
  const target = frontAppBeforeGuard
  paneLog('focus-return', 'window', target)
  execFile('open', ['-b', target], () => {})
}

/**
 * Panes detached while the user is elsewhere. They stay out of the window —
 * and therefore unable to ask for focus — until the user actually looks at the
 * app, at which point attaching is harmless because we are already frontmost.
 */
const detachedWhileAway = new Set<string>()

function detachPanesWhileAway(): void {
  for (const pane of panes.values()) {
    if (pane.visible && !pane.window.isDestroyed()) {
      pane.window.contentView.removeChildView(pane.view)
      pane.visible = false
      detachedWhileAway.add(pane.id)
      paneLog('pane-detached-while-away', pane.id)
    }
  }
}

/**
 * The user is back. Do NOT attach from here: main doesn't know which panes the
 * UI still wants on screen, and blindly re-adding one produced a view floating
 * over the chat with no toolbar (the component that owns it had unmounted).
 * Ask the renderer to re-sync instead — whichever panes are still mounted will
 * push fresh bounds, and browser:set-bounds attaches them.
 */
/**
 * Anything that moves every pane at once. The reconciler in the renderer would
 * catch these within a quarter second anyway; telling it directly means the
 * page does not visibly sit in the wrong place first.
 */
export function watchWindowGeometry(win: BrowserWindow): void {
  const resync = (): void => {
    if (!win.isDestroyed()) win.webContents.send('browser:resync')
  }
  win.on('resize', resync)
  win.on('move', resync)
  win.on('enter-full-screen', resync)
  win.on('leave-full-screen', resync)
  win.on('maximize', resync)
  win.on('unmaximize', resync)
  win.on('restore', resync)
  // A different display, or the same one rescaled, changes what a window pixel
  // is worth.
  screen.on('display-metrics-changed', resync)
  screen.on('display-added', resync)
  screen.on('display-removed', resync)
  // Pinch-zoom and ⌘-scroll zoom go through here rather than the menu.
  win.webContents.on('zoom-changed', resync)
  win.on('closed', () => {
    screen.removeListener('display-metrics-changed', resync)
    screen.removeListener('display-added', resync)
    screen.removeListener('display-removed', resync)
  })
}

export function attachPanesOnReturn(): void {
  if (detachedWhileAway.size === 0) return
  detachedWhileAway.clear()
  paneLog('pane-resync-requested', 'window')
  broadcastToWindows('browser:resync')
}

/**
 * The renderer measures the pane in CSS pixels; a WebContentsView is placed in
 * the window's own pixels. Those are the same number only while the window is
 * at 100%.
 *
 * The View menu has Zoom In and Zoom Out on ⌘+ and ⌘−, which are easy to hit by
 * accident and which nothing here accounted for. Zoomed to 125%, an element the
 * renderer measures at (100, 100) actually sits at (125, 125) in the window — so
 * the page was drawn up and to the left of its pane, and smaller than it, by
 * exactly the zoom factor. That is the misaligned page people keep sending
 * screenshots of, and it never healed on its own because every later resize
 * recomputed the same wrong number.
 */
export function scaleToWindowPixels(b: BrowserBounds, zoom: number): BrowserBounds {
  const z = zoom || 1
  if (z === 1) return b
  return {
    x: Math.round(b.x * z),
    y: Math.round(b.y * z),
    width: Math.round(b.width * z),
    height: Math.round(b.height * z)
  }
}

export function toWindowPixels(win: BrowserWindow, b: BrowserBounds): BrowserBounds {
  return scaleToWindowPixels(b, win.webContents.getZoomFactor())
}

export function releaseFocusGuard(): void {
  if (!focusGuardActive) return
  focusGuardActive = false
  guardDepth = 0
  // Any in-flight call's finally now belongs to a bygone guard — invalidate them
  // so they can't decrement a count a later engage rebuilt.
  guardGen += 1
  if (guardTimer) {
    clearTimeout(guardTimer)
    guardTimer = null
  }
  // Never `webContents.focus()` here. It used to focus the app's own page to swallow a queued
  // activation, but on a Mac that also brings the window forward over the app the person is typing
  // in (2.5 s after every burst of an agent's browser work), and took the keyboard from a page
  // field they had just clicked. restoreKeyboard only acts in a window that already has focus.
  for (const w of paneWindows()) restoreKeyboard(w)
  guardEndedAt = Date.now()
  paneLog('focus-guard', 'window', 'released')
  // A release triggered by the guarded work finishing — not by the user
  // clicking back in — used to leave every detached pane waiting for a real
  // focus event that might never come (the user can easily stay in another
  // app for the rest of an agent's session). attachPanesOnReturn() only
  // broadcasts if something is actually still marked away, and the renderer's
  // own bounds sync still won't act while it genuinely believes the window is
  // unfocused — so asking here, unconditionally, is safe; it just stops
  // reattachment from depending on which of the two release paths fired.
  attachPanesOnReturn()
}

/** The windows that show browser pages: never the dot, whichever window was made first. */
function paneWindows(): BrowserWindow[] {
  return [...new Set([...panes.values()].map((p) => p.window))].filter((w) => !w.isDestroyed())
}

export async function withoutStealingFocus<T>(fn: () => Promise<T>, paneId?: string): Promise<T> {
  if (paneId) await waitForPersonToPause(paneId)
  const win = paneWindows()[0] ?? BrowserWindow.getAllWindows()[0]
  // The user is looking right at the app — let it behave normally.
  const engage = !!win && !win.isDestroyed() && !win.isFocused()
  // The generation this call belongs to. If a hard release bumps it before our
  // finally runs, our decrement would corrupt a count a later call rebuilt — so
  // skip it in that case.
  const myGen = guardGen
  if (engage) {
    // `focusGuardActive` distinguishes a new burst from a continuation: depth
    // returns to 0 during the 2.5s tail, and re-entering here then would restart
    // the ceiling on a period that is already running.
    if (guardDepth === 0 && !focusGuardActive) {
      focusGuardActive = true
      rememberFrontApp()
      detachPanesWhileAway()
      paneLog('focus-guard', 'window', 'engaged')
    }
    guardDepth += 1
    if (guardTimer) clearTimeout(guardTimer)
    // Backstop: a hung tool call must never leave the app unable to activate.
    guardTimer = setTimeout(releaseFocusGuard, 30_000)
  }
  try {
    return await fn()
  } finally {
    if (engage && myGen === guardGen) {
      guardDepth = Math.max(0, guardDepth - 1)
      if (guardDepth === 0) {
        // Measured against a real session: consecutive guarded calls from an
        // active agent are commonly 600ms-2s apart (the model thinking between
        // tool calls), well past the 500ms this tail used to give them. Each
        // gap that missed it tore the app out of the Dock and Mission Control
        // and back in — a real capture showed 70+ of these cycles in under two
        // minutes, which reads as "the app keeps disappearing" and "I have to
        // fight to open it." Long enough to coalesce a realistic burst into one
        // engaged period; still short enough that the guard's actual job —
        // keeping a load from raising the window — lets go promptly once the
        // agent is genuinely idle.
        setTimeout(() => {
          if (guardDepth === 0 && myGen === guardGen) releaseFocusGuard()
        }, 2500)
      }
    }
  }
}

/**
 * A note on where the focus guard belongs.
 *
 * It works by flipping the app's activation policy to 'prohibited', which is
 * the only thing that actually stops a page load from raising the window — but
 * a prohibited app is also delisted from the Dock and cannot be activated at
 * all until the policy comes back. That is fine for the second or two an agent
 * takes to drive something. It is not fine as an ambient condition.
 *
 * It was briefly applied to every pane touch — navigate, reload, attach, back,
 * forward — to cover "the app must never come forward". That made it fire
 * hundreds of times a day, and each firing is a window in which the app
 * disappears from the Dock. So it stays where the agent is: the automation
 * tools and open_file wrap themselves in it, and a renderer-driven load only
 * happens when the user is in the app, where the guard declines to engage
 * anyway.
 */

/** Sign-in windows opened by a page nobody saw; they show once its chat does. */
const unseenPopups = new Map<BrowserWindow, string>()
/**
 * When the agent opens a pane that was closed, the renderer mounts it and
 * restores the URL it had last time — and that restore can land AFTER the
 * agent's own load, silently replacing the page the agent just opened. Record
 * agent loads so the restore can be ignored while one is fresh.
 */
const lastAgentLoadAt = new Map<string, number>()
export function markAgentLoad(paneId: string): void {
  lastAgentLoadAt.set(paneId, Date.now())
}
/**
 * The person's own key or click in a page is about to put another tab in front: the keyboard goes along.
 * Left with the old page, the next ⌘W closed that one, out of sight.
 */
const keyboardMoves = new Map<string, { from: string; at: number }>()
const KEYBOARD_MOVES_MS = 3000
function agentLoadedRecently(paneId: string): boolean {
  const at = lastAgentLoadAt.get(paneId)
  return !!at && Date.now() - at < 3000
}

function attachPaneView(pane: BrowserPane): void {
  if (pane.window.isDestroyed()) return
  pane.window.contentView.addChildView(pane.view)
  // A page attached on top must not cover the floating chat (float-chat.ts).
  raiseOverlays(pane.window)
  compositingHidden.delete(pane.id)
  pane.visible = true
  paneHiddenAt.delete(pane.id)
  touchPane(pane.id)
  holdZoom(pane.id)
  for (const [w, of] of unseenPopups) {
    if (of !== pane.id) continue
    unseenPopups.delete(w)
    if (!w.isDestroyed()) w.showInactive()
  }
  const moves = keyboardMoves.get(tabBase(pane.id))
  if (moves && moves.from !== pane.id) {
    keyboardMoves.delete(tabBase(pane.id))
    if (Date.now() - moves.at < KEYBOARD_MOVES_MS && !keyboardKept(pane.window)) giveKeyboard(pane.window, pane.id)
  }
  // The person was typing in this page when it was taken off screen.
  if (hasKeyboard(pane.window, pane.id)) restoreKeyboard(pane.window)
  // A sign-in question of this page lies over it again, and what is typed is for that.
  refreshHttpAuth(pane.id)
}

/**
 * Panes with a session and limits of their own, whoever makes or wakes them: never the person's signed-in
 * browser, and nothing is loaded before `made` has set the limits (Ship check, main/ship-session.ts).
 */
const ownPanes = new Map<string, { partition: string; made: (wc: Electron.WebContents) => void }>()
export function setOwnPane(id: string, own: { partition: string; made: (wc: Electron.WebContents) => void } | null): void {
  if (own) ownPanes.set(id, own)
  else ownPanes.delete(id)
}

export function createBrowserPane(
  window: BrowserWindow,
  id: string,
  partition: string,
  closed: string | null = null
): void {
  if (panes.has(id)) return
  if (ownPanes.has(id)) return ensureOffscreenPane(window, id, partition)
  paneLog('create', id, partition)
  makePane(window, id, partition, false, closed ?? opensOn.get(id)?.by ?? null)
}

/**
 * One way to make a page, whoever it is for. A page made hidden for an agent is the one the window shows
 * when the person opens that chat; it had no right-click menu, error page, icon, zoom keys or pop-up rule
 * (a page's window.open made a bare window on the person's screen).
 */
function makePane(
  window: BrowserWindow,
  id: string,
  partition: string,
  offscreen: boolean,
  /** Starts shut to agents (browser-http-auth.ts). */
  closed: string | null = null
): void {
  // Asked for just before its chat was deleted: nothing would ever close it.
  if (namesEndedIncognito(id)) return
  const own = ownPanes.get(id)
  // Own panes keep their limits; incognito identity still forces an in-memory profile.
  partition = profileFor(id, own?.partition ?? partition)
  // Identity is left honest (see the note by applyBrowserIdentity) — no header rewrite.
  const view = new WebContentsView({
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      // The pane's preload in frames too (sign-in forms in a frame, preload/pane.ts); it
      // gives the page nothing, and no Node: nodeIntegration stays off.
      nodeIntegrationInSubFrames: true,
      sandbox: true,
      // Full screen is ours to do (goFull): the window grew and the page stayed as small as it was.
      disableHtmlFullscreenWindowResize: true
    }
  })
  // Its own limits are the only ones there: ours would answer its downloads, permissions and pop-ups first.
  if (!own) wireSession(view.webContents.session)
  view.setBackgroundColor('#ffffff')
  if (offscreen) view.setBounds({ x: -20000, y: -20000, width: 1280, height: 800 })
  // A native view isn't clipped by the card's CSS radius, so its corners are its
  // own problem. Electron's radius is uniform — all four or none — which is why
  // the renderer picks it per viewport mode: a phone stays rounded, while the
  // desktop card sits flush under the docked omnibar (square) and gets its
  // rounded bottom from the card showing beneath it. Default square; the
  // renderer sets the real value on the first bounds sync.
  view.setBorderRadius?.(0)
  if (!own) wireContextMenu(view, window)

  const pane: BrowserPane = { id, view, window, visible: false, partition, radius: 0 }
  if (offscreen) pane.offscreen = true
  panes.set(id, pane)
  touchPane(id)

  const wc = view.webContents
  applyBrowserIdentity(wc)
  // Nobody signs in on a page of its own: a server's password question is refused there, never shown to the person.
  if (!own) watchHttpAuth(wc, id, window, 'pane', undefined, () => sendState(), closed)
  const sendState = (): void => {
    // A page that was thrown away (freshPage) says nothing more for this pane.
    if (window.isDestroyed() || panes.get(id)?.view !== view) return
    emitPaneState(id, wc, window)
  }
  watchPlace(window, id, wc)
  if (own) {
    // Only what the window shows of it. All below is for a page the person browses with: it opens pop-ups and tabs, fetches
    // icons outside the page's session, lets the agent go for a Google sign-in, puts an error page in and brings a dead page back.
    for (const e of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) wc.on(e as 'did-stop-loading', sendState)
    trackDocLoaded(id, wc, sendState)
    wireBigEsc(id, wc)
    return own.made(wc)
  }
  watchPdf(id, wc, sendState)
  wc.on('did-navigate', sendState)
  wc.on('did-navigate', () => holdZoom(id))
  wc.on('did-navigate-in-page', sendState)
  // Google turned the sign-in away because the agent's debugger is attached:
  // take the agent's hands off and try once more; give them back when the
  // user is through (see google-signin.ts). Refused again with the agent off
  // means it's the embedded browser itself — say so rather than loop.
  const onGoogleSignIn = (url: string): void => {
    if (isGoogleSignInRejected(url)) {
      // Nobody is looking at an agent's hidden page: there is no one to sign in.
      if (!pane.visible && pane.offscreen) return
      // Refused again with the agent already off: this pane cannot get past
      // it (the Firefox identity in sign-in-identity.ts normally does). Say
      // so and offer the user's own browser rather than loop.
      if (isHandsOff(id)) {
        setHandsOff(id, true, true)
        return
      }
      // First refusal: Google also turns away a browser being driven. Take
      // the agent's hands off and try the sign-in once more.
      setHandsOff(id, true)
      // Let a mini-browser picture under way finish first: a detach in the middle of one leaves
      // the page a thumbnail in the pane's corner (capture-guard.ts).
      void detachWhenCaptured(wc.id, wc.debugger).then((clean) => {
        if (!clean) paneLog('detach-cut-capture', id, 'google-sign-in')
        if (!wc.isDestroyed()) void wc.loadURL(signInRetryUrl(url)).catch(() => {})
      })
    } else if (isHandsOff(id) && !isGoogleSignIn(url)) {
      setHandsOff(id, false)
    }
  }
  wc.on('did-navigate', (_e, url) => onGoogleSignIn(url))
  // Google's sign-in moves between its pages without loading one, so the
  // refusal usually arrives as an in-page navigation.
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame) onGoogleSignIn(url)
  })
  wc.on('page-title-updated', sendState)
  wc.on('did-start-loading', sendState)
  wc.on('did-stop-loading', sendState)
  trackDocLoaded(id, wc, sendState)
  // Hide the page's scrollbars for a clean preview — scrolling still works with the
  // wheel/trackpad; only the bar is gone. Re-applied per navigation (dom-ready).
  wc.on('dom-ready', () => {
    wc.insertCSS(
      '::-webkit-scrollbar{width:0!important;height:0!important;background:transparent!important}'
    ).catch(() => {})
  })
  // A page can drop its old favicon before the new one loads; clear on navigation
  // so a stale icon doesn't linger, then inline the new one when it arrives.
  wc.on('did-start-navigation', (_e, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) faviconByPane.delete(id)
    // Any real navigation (not the empty/error data: pages) leaves them behind.
    if (isMainFrame && !url.startsWith('data:text/html')) {
      emptyPanes.delete(id)
      errorUrlByPane.delete(id)
      detachedWhileAway.delete(id)
    }
  })
  wc.on('page-favicon-updated', (_e, favicons) => {
    const url = favicons?.[0]
    if (url) fetchFavicon(id, url, sendState)
  })
  // A sign-in popup (window.open with a size, or a known provider's sign-in page) is
  // a small window of its own that keeps its link to the page, so the login can be
  // handed back (see shared/popup-login.ts). Anything else a page opens
  // (target=_blank, links) navigates the same pane: one browser per workspace.
  const popups = new Set<Electron.BrowserWindow>()
  wc.setWindowOpenHandler(({ url, disposition, features }) => {
    if (isHeld(wc)) return { action: 'deny' }
    const how = popupDecision({ url, disposition, features })
    if (how === 'popup' && !window.isDestroyed()) {
      // From a page nobody sees (an agent's, in the background) no window comes up over what they do.
      const unseen = !pane.visible
      const { width, height } = popupSize(features)
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: popupPagePreferences
        },
        // Not Electron's bare window: ours, with a bar that says whose page this is (popup-window.ts).
        createWindow: (options) => {
          const site = siteOf(wc.getURL())
          return openPopupWindow({
            parent: window,
            width,
            height,
            // A quiet test run (see quiet.ts) shows no windows; read here, not imported,
            // because quiet.ts touches Electron the moment it is loaded.
            // Opened by an agent's click, it appears without taking the keyboard (below).
            show: process.env.COVE_E2E_QUIET !== '1' && !unseen && personActedIn(window, id),
            openedBy: site ? siteName(site) : '',
            url,
            partition,
            contents: (options as { webContents?: Electron.WebContents }).webContents,
            wire: (child, page, changed) => wirePopup(child, page, url, changed),
            asks: (page) => askedBy(page)?.site ?? null,
            focus: focusPopup
          })
        }
      }
    }
    if (how === 'pane' && isNavigable(url)) {
      // The person's click gets a tab, as in any browser: loaded here, it took the page they were on.
      // An agent's click still loads here: its tools stay on the tab it works in.
      const background = disposition === 'background-tab'
      if (!(personActedIn(window, id) && openInTab(id, url, background))) void wc.loadURL(url).catch(() => {})
    }
    return { action: 'deny' }
  })
  const wirePopup = (child: BrowserWindow, page: Electron.WebContents, url: string, changed: () => void): void => {
    // The same browser the pane is, or Google turns the popup away.
    applyBrowserIdentity(page)
    watchPlace(child, popupPlace(page), page)
    watchHttpAuth(page, id, child, 'popup', url, changed)
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    popups.add(child)
    popupOpener.set(page, id)
    if (!child.isVisible() && process.env.COVE_E2E_QUIET !== '1') {
      if (pane.visible) child.showInactive()
      else unseenPopups.set(child, id)
    }
    child.once('closed', () => {
      popups.delete(child)
      unseenPopups.delete(child)
    })
  }
  // Every pop-up is made above, with its bar. One Electron made by itself would name no site: it does not stay.
  wc.on('did-create-window', (bare) => {
    paneLog('popup-without-bar', id)
    bare.destroy()
  })
  wc.once('did-navigate', () => tabOpener.forget(id))
  wc.once('destroyed', () => {
    tabOpener.forget(id)
    for (const w of popups) if (!w.isDestroyed()) w.close()
    popups.clear()
  })
  wc.on('render-process-gone', (_e, details) => {
    paneLog('render-process-gone', id, details.reason)
    if (closingOnPurpose.has(wc)) return
    if (!window.isDestroyed()) window.webContents.send(`browser:crashed:${id}`)
    // Bring the page back. A crashed renderer used to leave the pane dead until
    // the user toggled the preview or restarted the app — "cannot go to any
    // website anymore", because every navigation targeted the corpse. Electron
    // can reload a crashed WebContents in place; a moment's delay lets the
    // crash settle first. 'clean-exit' and 'killed' are deliberate teardowns,
    // not crashes, and reloading those would fight whatever killed them.
    if (details.reason !== 'clean-exit' && details.reason !== 'killed') {
      setTimeout(() => {
        if (!wc.isDestroyed()) {
          paneLog('pane-recovered', id, details.reason)
          wc.reload()
        }
      }, 400)
    }
  })
  // A failed main-frame load used to leave the pane blank with no other trace —
  // the prime suspect for "agent opened a page and it's empty". Log it, then
  // show the error page in its place (keeping the intended URL in the omnibox).
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* ERR_ABORTED: superseded navigation, normal */) return
    paneLog('did-fail-load', id, `${code} ${desc} ${loggedAddress(url, 200)}`)
    // The error page itself failing (a data: page) must not get an error page of its own: each one
    // wraps the last, and the address grew until main threw "Invalid string length" and quit.
    if (url.startsWith('data:') || restoring.has(id)) return
    errorUrlByPane.set(id, url)
    wc.loadURL(errorStateUrl(bareAddress(url), desc || `error ${code}`)).catch(() => {})
    sendState()
  })
  // ⌘/Ctrl +/-/0 zoom while the native pane has focus (the renderer never sees
  // these keys then). Mirrors the toolbar buttons and reports back the new level.
  wireBigEsc(id, wc)
  wc.on('enter-html-full-screen', () => goFull(id))
  wc.on('leave-html-full-screen', () => leaveFull(id))
  wc.on('found-in-page', (_e, r) => {
    if (r.finalUpdate && !window.isDestroyed())
      window.webContents.send(`browser:found:${id}`, { at: r.activeMatchOrdinal, of: r.matches })
  })
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || event.defaultPrevented) return
    if (input.key === 'Escape' && fullPane?.id === id) {
      // Always out, whatever the page does with the key.
      event.preventDefault()
      leaveFull(id)
      return
    }
    if (!(input.meta || input.control)) return
    const key = input.key
    if (browserKey(window, id, input)) return event.preventDefault()
    if (key === '=' || key === '+') {
      applyZoom(id, 'in')
      event.preventDefault()
    } else if (key === '-' || key === '_') {
      applyZoom(id, 'out')
      event.preventDefault()
    } else if (key === '0') {
      applyZoom(id, 'reset')
      event.preventDefault()
    }
  })
}

/** The keys every browser has, pressed by the person in the page. True: taken. */
function browserKey(window: BrowserWindow, id: string, input: Electron.Input): boolean {
  if (input.alt || !personActedIn(window, id)) return false
  const key = input.key.toLowerCase()
  const mac = process.platform === 'darwin'
  const cmd = mac ? input.meta && !input.control : input.control
  if (cmd && key === 'f' && !input.shift) return (sendKey(window, id, 'find'), true)
  if (cmd && key === 'g') return (sendKey(window, id, input.shift ? 'find-prev' : 'find-next'), true)
  if (!hasTabs(id)) return false
  const tabs = (op: string): true => {
    keyboardMoves.set(tabBase(id), { from: id, at: Date.now() })
    tabsCommand(window, id, op)
    return true
  }
  if (cmd && key === 't' && input.shift) return tabs('reopen')
  // With one tab these stay the app's own (in a split, ⌘W puts the window away).
  if (chatTabs(tabBase(id)).length < 2) return false
  if (cmd && key === 'w' && !input.shift) return tabs('close')
  if (input.control && !input.meta && key === 'tab') return tabs(input.shift ? 'prev' : 'next')
  return false
}

/**
 * A page in full screen (a video): it fills Superagent's window, and the window fills the screen. Only for
 * the person: an agent's page stays in its pane, whatever it asks for.
 */
let fullPane: { id: string; grew: boolean; hint?: WebContentsView; onResize: () => void } | null = null

function fillWindow(pane: BrowserPane): void {
  const { width, height } = pane.window.getContentBounds()
  pane.view.setBounds({ x: 0, y: 0, width, height })
  pane.view.setBorderRadius?.(0)
}

function goFull(id: string): void {
  const pane = panes.get(id)
  if (!pane?.visible || fullPane || pane.window.isDestroyed()) return
  if (!personActedIn(pane.window, id)) return
  const { window } = pane
  const onResize = (): void => fillWindow(pane)
  fullPane = { id, grew: false, onResize }
  window.on('resize', onResize)
  // On top of everything, the floating chat included.
  window.contentView.addChildView(pane.view)
  fillWindow(pane)
  if (!window.isFullScreen() && process.env.COVE_E2E_QUIET !== '1') {
    fullPane.grew = true
    window.setFullScreen(true)
  }
  // A page this big could draw Superagent itself: say whose it is, above it, where it cannot reach.
  const site = siteOf(pane.view.webContents.getURL())
  const hint = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } })
  hint.setBackgroundColor('#00000000')
  const place = (): void => {
    const w = 420
    if (!window.isDestroyed())
      hint.setBounds({ x: Math.round((window.getContentBounds().width - w) / 2), y: 24, width: w, height: 44 })
  }
  void hint.webContents
    .loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          `<!doctype html><meta charset="utf-8"><body style="margin:0;display:flex;justify-content:center"><div style="font:500 13px -apple-system,sans-serif;color:#fff;background:rgba(20,21,25,.92);padding:10px 18px;border-radius:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:380px">${esc(site ? siteName(site) : 'This page')} is full screen. Esc leaves.</div>`
        )
    )
    .catch(() => {})
  place()
  window.on('resize', place)
  window.contentView.addChildView(hint)
  fullPane.hint = hint
  const drop = (): void => {
    window.removeListener('resize', place)
    if (hint.webContents.isDestroyed()) return
    if (!window.isDestroyed()) window.contentView.removeChildView(hint)
    hint.webContents.close()
  }
  const t = setTimeout(drop, 4000)
  hint.webContents.once('destroyed', () => {
    clearTimeout(t)
    window.removeListener('resize', place)
  })
}

/** Back to its pane, however it ends: Esc, the page, the tab hidden or closed, a question for the person. */
function leaveFull(id: string): void {
  if (fullPane?.id !== id) return
  const { grew, hint, onResize } = fullPane
  fullPane = null
  const pane = panes.get(id)
  const win = pane?.window
  if (win && !win.isDestroyed()) {
    win.removeListener('resize', onResize)
    if (hint && !hint.webContents.isDestroyed()) {
      win.contentView.removeChildView(hint)
      hint.webContents.close()
    }
    if (grew) win.setFullScreen(false)
    if (pane.visible) raiseOverlays(win)
    pane.view.setBorderRadius?.(pane.radius)
    // The window knows where the pane is.
    win.webContents.send('browser:resync')
  }
  livePage(pane)
    ?.executeJavaScript('document.fullscreenElement && document.exitFullscreen()')
    .catch(() => {})
}

/**
 * Esc while this page shows big over the Conductor (a click on the agent's mini browser): the
 * page has the keyboard, so the app never sees the key; close the modal instead. On every pane,
 * whichever way it was made: an agent that browses while docked gets an offscreen pane
 * (`ensureOffscreenPane`), and that is the one the modal then shows.
 */
function wireBigEsc(id: string, wc: Electron.WebContents): void {
  wc.on('before-input-event', (event, input) => {
    if (
      input.type !== 'keyDown' ||
      input.key !== 'Escape' ||
      input.meta ||
      input.control ||
      input.alt ||
      input.shift ||
      !bigPaneOf(id)
    )
      return
    event.preventDefault()
    const pane = panes.get(id)
    if (pane && !pane.window.isDestroyed()) pane.window.webContents.send('browser:big-esc', id)
  })
}

/** The chat pane (base id) whose page shows big in the Conductor's modal, if any. */
let bigPane: string | null = null
/** This pane (or one of its tabs, "<base>::t…") is the big modal's page. */
function bigPaneOf(id: string): boolean {
  return !!bigPane && (id === bigPane || id.startsWith(`${bigPane}::`))
}

// The zoom each page is meant to have: its screen frame's scale, else the person's for that site (shared/page-zoom.ts).
// Kept here and never read back from Chromium, which has one zoom per SITE, shared by every page on it, frames
// included, and kept on disk: what a page really has may be another chat's. holdZoom puts the meant one on it.
/** Panes in a screen frame (desktop, phone, mini) and its scale. Not the person's zoom; the window forgets it when the pane is unmounted. */
const frameScale = new Map<string, number>()
/** The person's zoom of a page with no site to keep it by (zoomSiteOf): in memory, as long as the tab. */
const unkeptZoom = new Map<string, number>()
const ZOOMS_KEY = 'browser:zooms'
let zooms: Zooms | undefined
/** What an incognito chat zoomed, by its base pane: never written down, gone with the chat. It reads the saved ones. */
const incognitoZooms = new Map<string, Zooms>()
const zoomUrlOf = (id: string): string =>
  errorUrlByPane.get(id) ?? livePage(panes.get(id))?.getURL() ?? sleepingUrl(id)
/**
 * The site a pane's zoom belongs to; also for a sleeping page, which the window asks about before it wakes. Null: a
 * closed page with no site to name (signed in to a proxy), whose zoom is not kept.
 */
function zoomSiteOf(id: string): string | null {
  const wc = livePage(panes.get(id))
  const url = zoomUrlOf(id)
  // The list is written down: of a page agents are shut out of, only the site signed in to is in it.
  const at = publicAddress(id, url, (wc ? pageClosedBy(wc) : sleeping.get(id)?.closed) ?? closedBy(id, url))
  return url && !at ? null : zoomSite(at)
}
function savedZooms(): Zooms {
  return (zooms ??= parseZooms(kvGet(ZOOMS_KEY)))
}
function saveZoom(site: string, zoom: number): void {
  zooms = withZoom(savedZooms(), site, zoom)
  kvSet(ZOOMS_KEY, JSON.stringify(zooms))
}
/** The person clears what a site keeps: its zoom goes too, in every chat. In an incognito one only its own is cleared. */
function forgetZoom(id: string, site: string): void {
  if (namesIncognito(id)) {
    const own = incognitoZooms.get(tabBase(id))
    if (own) incognitoZooms.set(tabBase(id), withZoom(own, site, 1))
    return holdSite(site)
  }
  if (zoomIn(savedZooms(), site) !== undefined) saveZoom(site, 1)
  for (const [base, own] of incognitoZooms) incognitoZooms.set(base, withZoom(own, site, 1))
  holdSite(site)
}
function holdSite(site: string): void {
  for (const id of panes.keys()) if (zoomSiteOf(id) === site) holdZoom(id)
}
/** Only read here: a site that had a zoom already keeps it behind a sign-in too. */
const keptZoom = (id: string, site: string): number =>
  zoomIn(incognitoZooms.get(tabBase(id)), site) ?? zoomIn(savedZooms(), site) ?? 1
function meantZoom(id: string): number {
  const site = zoomSiteOf(id)
  if (site === null) return frameScale.get(id) ?? unkeptZoom.get(id) ?? keptZoom(id, zoomSite(zoomUrlOf(id)))
  return frameScale.get(id) ?? keptZoom(id, site)
}

/** The pane fills its place: its frame's scale goes, the person's zoom for the site is back. Returns the zoom on the page. */
function leaveFrameZoom(id: string): number {
  frameScale.delete(id)
  holdZoom(id)
  return meantZoom(id)
}

/** The toolbar says the zoom meant, and a page on screen has it, whatever another page on the same site did to it. */
function holdZoom(id: string): void {
  const pane = panes.get(id)
  const wc = livePage(pane)
  if (!pane || !wc || pane.window.isDestroyed()) return
  const zoom = meantZoom(id)
  if (!frameScale.has(id)) pane.window.webContents.send(`browser:zoom:${id}`, zoom)
  // Not while hidden: that would change the page somebody looks at. Beside its phone twin the two share a site.
  if (!pane.visible || twin?.forPane === id) return
  // A PDF's viewer writes its own size there.
  if (pdfPages.has(id)) return
  if (Math.abs(wc.getZoomFactor() - zoom) > 0.001) wc.setZoomFactor(zoom)
}

/** Step/reset the pane's zoom, clamp it, tell the renderer, and return the factor. */
export function applyZoom(id: string, action: 'in' | 'out' | 'reset'): number {
  const wc = livePage(panes.get(id))
  if (!wc) return 1
  const cur = meantZoom(id)
  // A PDF is zoomed by its viewer; the page around it has nothing to zoom.
  if (pdfPages.has(id)) {
    void pdfZoom(wc, action)
    return cur
  }
  let next = action === 'reset' ? 1 : cur + (action === 'in' ? 0.1 : -0.1)
  next = Math.min(3, Math.max(0.3, Math.round(next * 10) / 10))
  wc.setZoomFactor(next)
  // In a frame it lasts as long as the frame's scale does.
  if (frameScale.has(id)) {
    frameScale.set(id, next)
    return next
  }
  const site = zoomSiteOf(id)
  if (site === null) {
    unkeptZoom.set(id, next)
    return next
  }
  if (namesIncognito(id)) {
    // 100% too: it may differ from the saved one.
    incognitoZooms.set(tabBase(id), { ...incognitoZooms.get(tabBase(id)), [site]: next })
  } else saveZoom(site, next)
  holdSite(site)
  return next
}

/** Pages that are a PDF: 'zoom' once its viewer takes our zoom buttons, 'plain' until then or when it never does. */
const pdfPages = new Map<string, 'zoom' | 'plain'>()
function watchPdf(id: string, wc: Electron.WebContents, sendState: () => void): void {
  let load = 0
  wc.on('did-navigate', (_e, url) => {
    load++
    // A local one is known by its name at once, so the toolbar never shows a number first.
    if (/^file:.*\.pdf$/i.test(url.split(/[?#]/)[0])) pdfPages.set(id, 'plain')
    else pdfPages.delete(id)
  })
  wc.on('dom-ready', () => {
    const mine = load
    const still = (): boolean => load === mine && !wc.isDestroyed()
    void (async () => {
      if (!pdfPages.has(id) && !(await isPdfPage(wc))) return
      if (!still()) return
      pdfPages.set(id, 'plain')
      sendState()
      if (!(await pdfZoomReady(wc, still)) || !still()) return
      pdfPages.set(id, 'zoom')
      sendState()
    })()
  })
}

/**
 * Create an offscreen pane for a routine — never attached to the window, so
 * scheduled automation runs invisibly. Shares the visible pane's session
 * partition, so a login the user did by hand carries over.
 */
export function ensureOffscreenPane(
  window: BrowserWindow,
  id: string,
  partition: string,
  closed: string | null = null
): void {
  if (panes.has(id)) return
  makePane(window, id, partition, true, closed)
}

/**
 * Ensure a live-but-hidden pane exists for a chat whose desk isn't on screen —
 * so a background chat's agent can drive its own browser (navigate, read, click)
 * before the user ever switches to it. Same offscreen technique as routine
 * panes; when the user opens that chat, the renderer's BrowserPane adopts this
 * exact WebContents (createBrowserPane no-ops on an existing id) and attaches it.
 */
export function ensureBackgroundPane(window: BrowserWindow, paneId: string): void {
  if (panes.has(paneId)) return
  ensureOffscreenPane(window, paneId, SHARED_BROWSER_PARTITION)
}

/** The size a pane nobody has shown yet is laid out at (Ship check looks at a page as wide as a laptop shows it). */
export function setUnseenSize(id: string, size: { width: number; height: number }): void {
  const pane = panes.get(id)
  if (pane && !pane.visible) pane.shown = size
}

/** A page went away: the ones still on screen may have carried its zoom. */
function holdShownZooms(): void {
  for (const id of panes.keys()) holdZoom(id)
}

/** One page is closed for good, a tab of a chat for one. What waits in its bars goes with it. */
export function destroyBrowserPane(id: string): void {
  closePane(id)
  frameScale.delete(id)
  unkeptZoom.delete(id)
  holdShownZooms()
  closePaneDownloads(id)
}

/** The page alone, when it comes back under the same name (asleep, or its renderer died): its rows stay. */
function closePane(id: string): void {
  sleeping.delete(id)
  opensOn.delete(id)
  const pane = panes.get(id)
  if (!pane) return
  panes.delete(id)
  paneUsedAt.delete(id)
  paneHiddenAt.delete(id)
  lastState.delete(id)
  browserBus.emit('state', { paneId: id, state: null })
  faviconByPane.delete(id)
  pdfPages.delete(id)
  errorUrlByPane.delete(id)
  detachedWhileAway.delete(id)
  const held = compositingHeld.get(id)
  if (held) clearTimeout(held)
  compositingHeld.delete(id)
  // The view may already be a corpse (its renderer crashed) — removing and
  // closing a destroyed view is exactly the throw this function is cleaning
  // up after, so both steps go best-effort.
  try {
    hidePane(pane)
  } catch {
    pane.visible = false
  }
  const page = livePage(pane)
  if (page) {
    closingOnPurpose.add(page)
    page.close()
  }
}

// An incognito chat is gone: its pages close (also those asleep), and its profile is emptied at once, not at quit.
onIncognitoEnd((chatId) => {
  for (const id of [...panes.keys(), ...sleeping.keys()]) if (id.includes(chatId)) destroyBrowserPane(id)
  for (const id of incognitoZooms.keys()) if (id.includes(chatId)) incognitoZooms.delete(id)
  const ses = session.fromPartition(incognitoProfile(chatId))
  void Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]).catch(() => {})
})

/** Close a hidden page and keep where it was, to open it again on the next reach. */
function sleepPane(id: string): void {
  const pane = panes.get(id)
  const wc = livePage(pane)
  if (!pane || !wc || pane.window.isDestroyed()) return
  let history: Sleeper['history']
  try {
    // Address and title only: a page's saved state (pageState) made the restore fail with
    // ERR_FAILED on the woken page (checked in e2e/pane-sleep.spec.ts).
    const all = wc.navigationHistory.getAllEntries()
    const active = wc.navigationHistory.getActiveIndex()
    const keep = all
      .map((e, i) => ({ url: e.url, title: e.title, i }))
      .filter((e) => /^(https?|file):/i.test(e.url))
    const index = keep.findIndex((e) => e.i === active)
    if (index >= 0) history = { entries: keep.map(({ url, title }) => ({ url, title })), index }
  } catch {
    history = undefined
  }
  const s: Sleeper = {
    window: pane.window,
    partition: pane.partition,
    url: wc.getURL(),
    history,
    empty: emptyPanes.has(id),
    offscreen: !!pane.offscreen,
    closed: pageClosedBy(wc)
  }
  paneLog('pane-sleep', id, loggedAddress(s.url, 100))
  closePane(id)
  sleeping.set(id, s)
}

/** Open a sleeping page again where it was. The pane, or undefined when it was not asleep. */
function wakePane(id: string): BrowserPane | undefined {
  const s = sleeping.get(id)
  if (!s) return undefined
  sleeping.delete(id)
  if (s.window.isDestroyed()) return undefined
  if (s.offscreen) ensureOffscreenPane(s.window, id, s.partition, s.closed)
  else createBrowserPane(s.window, id, s.partition, s.closed)
  const pane = panes.get(id)
  const wc = livePage(pane)
  paneLog('pane-wake', id, loggedAddress(s.url, 100))
  if (!wc) return pane
  if (s.empty) {
    emptyPanes.add(id)
    wc.loadURL(EMPTY_PAGE).catch(() => {})
  } else if (s.history) {
    restoring.add(id)
    wc.navigationHistory
      .restore(s.history)
      .catch(() => {
        // The history would not come back: the page itself, without it.
        paneLog('pane-wake-restore-failed', id, loggedAddress(s.url, 100))
        restoring.delete(id)
        if (!wc.isDestroyed() && !/^https?:|^file:/i.test(wc.getURL()) && isNavigable(s.url))
          return wc.loadURL(s.url)
        return undefined
      })
      .catch(() => {})
      .finally(() => restoring.delete(id))
  } else if (isNavigable(s.url) || isLocalFile(s.url)) wc.loadURL(s.url).catch(() => {})
  return pane
}

/** The address a sleeping page will open on (the window asks while it wakes). */
function sleepingUrl(id: string): string {
  return sleeping.get(id)?.url ?? ''
}

/** One look: close what has been hidden and unused long enough. */
export function sleepIdlePanes(now = Date.now(), idleMs = PANE_IDLE_MS): string[] {
  const looks = [...panes.values()].map((p) => {
    const wc = livePage(p)
    return {
      id: p.id,
      visible: p.visible,
      compositing: compositingHidden.has(p.id) || compositingHeld.has(p.id),
      hiddenAt: paneHiddenAt.get(p.id),
      usedAt: paneUsedAt.get(p.id) ?? 0,
      audible: !!wc?.isCurrentlyAudible(),
      big: bigPane === p.id,
      routine: isRoutinePane(p.id),
      alive: !!wc
    }
  })
  const due = panesToSleep(looks, now, idleMs)
  for (const id of due) sleepPane(id)
  return due
}

/** How many pages are open and asleep (memory.log, tests). */
export function paneCounts(): { open: number; asleep: number } {
  return { open: panes.size, asleep: sleeping.size }
}

/**
 * Free every pane belonging to a workspace — the bare id AND every per-chat pane
 * (`workspace::chat`). Panes are created per conversation, but the old teardown
 * only destroyed the bare workspace id, so every chat's WebContentsView (a full
 * Chromium renderer, ~100MB) leaked for the life of the app. Called when a
 * workspace is removed; individual chats free their own pane on delete.
 */
export function destroyWorkspacePanes(workspaceId: string): void {
  const prefix = workspaceId + '::'
  for (const id of [...panes.keys(), ...sleeping.keys()]) {
    if (id === workspaceId || id.startsWith(prefix)) destroyBrowserPane(id)
  }
  for (const id of incognitoZooms.keys()) if (id === workspaceId || id.startsWith(prefix)) incognitoZooms.delete(id)
  closeBrowserDownloads(workspaceId)
}

/**
 * Right-clicks sent from the phone (companion/browser-input.ts) mark the page
 * for a moment, so the native menu a right-click opens is skipped for them.
 */
const phoneMenuUntil = new WeakMap<Electron.WebContents, number>()
export function skipNativeMenuFor(wc: Electron.WebContents, ms = 1500): void {
  phoneMenuUntil.set(wc, Date.now() + ms)
}

/**
 * The size of the page's view, in the window's points: what a picture of the
 * page covers (Page.captureScreenshot takes the view, at the screen's scale),
 * and the space `sendInputEvent` takes its x and y in. Null for no pane.
 */
export function paneViewSize(paneId: string): { width: number; height: number } | null {
  const pane = panes.get(paneId)
  if (!pane || !livePage(pane)) return null
  const { width, height } = pane.view.getBounds()
  return { width, height }
}

/**
 * Keep a pane composited for `ms` while the phone is using it: a page that is
 * not in the window's tree paints nothing, so a scroll from the phone would
 * not show until the next picture parked it again. Each call extends the hold;
 * releaseCompositing leaves a held pane alone, and the hold releases it.
 */
const compositingHeld = new Map<string, ReturnType<typeof setTimeout>>()
export function holdCompositing(paneId: string, ms: number): void {
  if (!panes.has(paneId)) return
  ensureCompositing(paneId)
  const prev = compositingHeld.get(paneId)
  if (prev) clearTimeout(prev)
  compositingHeld.set(
    paneId,
    setTimeout(() => {
      compositingHeld.delete(paneId)
      releaseCompositing(paneId)
    }, ms)
  )
}

function hidePane(pane: BrowserPane): void {
  leaveFull(pane.id)
  lastHeard.delete(pane.id)
  detachedWhileAway.delete(pane.id)
  if ((pane.visible || compositingHidden.has(pane.id)) && !pane.window.isDestroyed()) {
    pane.window.contentView.removeChildView(pane.view)
    if (twin?.forPane === pane.id) destroyTwin(pane.window)
  }
  compositingHidden.delete(pane.id)
  if (pane.visible || !paneHiddenAt.has(pane.id)) paneHiddenAt.set(pane.id, Date.now())
  pane.visible = false
  refreshHttpAuth(pane.id)
}

// Panes kept in the window's view tree but parked off-screen, so they keep
// compositing. A WebContentsView that isn't in the tree never produces a
// frame, and a debugger screenshot of it never returns — the phone's live
// browser view would hang on exactly the panes it needs most: chats the Mac
// isn't currently showing.
const compositingHidden = new Set<string>()
/** When each visible pane's renderer last spoke for it (bounds or heartbeat). */
const lastHeard = new Map<string, number>()
/** Panes the watchdog detached, so a late heartbeat can ask for them back. */
const watchdogHidden = new Set<string>()

/**
 * Make sure a pane composites even though nothing shows it: attach it to the
 * window off-screen. A no-op for a visible pane; the show path later re-adds
 * the same view where it belongs, and hidePane detaches it again.
 */
export function ensureCompositing(paneId: string): void {
  const pane = panes.get(paneId)
  if (!pane || pane.visible || compositingHidden.has(paneId) || pane.window.isDestroyed()) return
  // Not off-window — a view outside the window's bounds is culled and never
  // paints either. So one pixel of it stays inside the window (parkedBounds):
  // the app's page is NOT a child view, so index 0 is still ABOVE it, and a
  // pane parked at 0,0 covered the app while an agent browsed. At the pane's own size, not the
  // window's: the phone's picture of the page is the page as the pane shows
  // it on the Mac, a column, rather than something as wide as the window.
  const { width, height } = pane.window.getContentBounds()
  pane.view.setBounds(
    parkedBounds(unseenPaneSize(pane.shown, { width, height }), { width, height })
  )
  pane.window.contentView.addChildView(pane.view, 0)
  compositingHidden.add(paneId)
  paneLog('composite-hidden', paneId)
}

/**
 * Undo `ensureCompositing`. Only ever touches a pane this module parked in the
 * tree itself: one the user had not opened, sized to the window so it would
 * paint for a phone's screenshot. Left there it keeps the page laid out at
 * desktop width in a view the window is still compositing, which is how a chat
 * opened on the phone put a full-width page on the Mac.
 */
export function releaseCompositing(paneId: string): void {
  if (!compositingHidden.has(paneId) || compositingHeld.has(paneId)) return
  const pane = panes.get(paneId)
  compositingHidden.delete(paneId)
  if (!pane || pane.visible || pane.window.isDestroyed()) return
  pane.window.contentView.removeChildView(pane.view)
  paneLog('composite-release', paneId)
}

/**
 * The pane's page, or null once it has died. A crashed or killed page leaves a view whose
 * webContents is undefined or destroyed; code that called `.isDestroyed()` on it threw
 * on every bounds update (16 ms apart), the pane was never replaced, and every address
 * sent to it was dropped as "NO-PANE": the browser that sometimes does not load at all.
 */
function livePage(pane: BrowserPane | undefined): Electron.WebContents | null {
  const wc = pane?.view.webContents as Electron.WebContents | undefined
  return wc && !wc.isDestroyed() ? wc : null
}

/** Send a pane's current state to its window again. Never wakes a sleeping page. */
function resendPaneState(id: string): void {
  const pane = panes.get(id)
  const wc = livePage(pane)
  if (!pane || !wc || pane.window.isDestroyed()) return
  emitPaneState(id, wc, pane.window)
}

export function getPaneWebContents(id: string): Electron.WebContents | undefined {
  const pane = panes.get(id) ?? wakePane(id)
  if (pane) touchPane(id)
  return livePage(pane) ?? undefined
}

/** The pane as it is now, for the offer drawn over it (login-hand.ts). Never wakes or makes one. */
export function paneForOffer(
  id: string
): { view: WebContentsView; window: BrowserWindow; visible: boolean } | null {
  const pane = panes.get(id)
  return pane && livePage(pane) ? pane : null
}

/** Which pane a page's webContents is (the Save-this-login offer asks: logins.ts). */
export function paneIdOfWebContents(contents: Electron.WebContents): string | null {
  for (const [id, pane] of panes) if (livePage(pane) === contents) return id
  return null
}

/**
 * Replace a dead pane with a new one on the same window and partition, on the page it was
 * on. Returns the new pane, or null when there is no window to put it in.
 */
const revivedAt = new Map<string, number>()
function reviveDeadPane(pane: BrowserPane, url?: string): BrowserPane | null {
  const { id, window, partition } = pane
  // A page that kills its own pane again and again (one that calls window.close()) must
  // not be loaded again in a loop: inside ten seconds of the last revival it comes back
  // on the empty page, unless the person typed an address.
  const recent = Date.now() - (revivedAt.get(id) ?? 0) < 10_000
  revivedAt.set(id, Date.now())
  const was = url ?? (recent ? undefined : lastState.get(id)?.url)
  paneLog('pane-revived', id, `${recent ? 'again, blank: ' : ''}${was ? loggedAddress(was, 100) : ''}`)
  closePane(id)
  if (window.isDestroyed()) return null
  createBrowserPane(window, id, partition)
  const fresh = panes.get(id) ?? null
  const wc = livePage(fresh ?? undefined)
  if (wc && was && isNavigable(was)) loadAddress(wc, was).catch(() => {})
  return fresh
}

/**
 * The page to load an address in, for a load Superagent itself starts. Usually the one the pane has. A page
 * agents are shut out of is not opened to them again (browser-http-auth.ts): one with nothing of it, its
 * history, window.name or phone-sized copy, takes its place, where it was on screen.
 */
export function pageFor(id: string, url: string): Electron.WebContents | undefined {
  const old = getPaneWebContents(id)
  const pane = panes.get(id)
  // A held page (own-page.ts) is not swapped: the new one would not be held. It stays closed to agents instead.
  if (!old || !pane || pane.window.isDestroyed() || isHeld(old) || !leavesClosedPage(old, url)) return old
  paneLog('fresh-page', id)
  leaveFull(id)
  const { window, view, visible } = pane
  const bounds = view.getBounds()
  const zoom = old.getZoomFactor()
  const copy = twin?.forPane === id ? { bounds: twin.view.getBounds(), zoom: twin.view.webContents.getZoomFactor() } : null
  if (copy) destroyTwin(window)
  dropPage(old)
  // Now, not when the page is gone: the next one's tools attach for this pane too.
  if (old.debugger.isAttached()) old.debugger.detach()
  if (visible || compositingHidden.has(id)) window.contentView.removeChildView(view)
  const parked = compositingHidden.delete(id)
  faviconByPane.delete(id)
  errorUrlByPane.delete(id)
  makePane(window, id, pane.partition, !!pane.offscreen)
  const next = panes.get(id)!
  next.radius = pane.radius
  next.shown = pane.shown
  next.view.setBounds(bounds)
  if (visible) attachPaneView(next)
  else if (parked) ensureCompositing(id)
  next.view.setBorderRadius?.(next.radius)
  const wc = next.view.webContents
  wc.setZoomFactor(zoom)
  closingOnPurpose.add(old)
  old.close()
  if (copy) makeTwin(next, copy.bounds, copy.zoom)
  // The address was a download: there is no page to go back to, so the pane shows the new-tab page.
  const nothing = (): void => {
    setTimeout(() => {
      if (wc.isDestroyed() || wc.getURL() || wc.isLoadingMainFrame() || panes.get(id) !== next) return
      showEmptyPage(id, wc)
    }, 400)
  }
  wc.on('did-stop-loading', nothing)
  wc.once('did-navigate', () => wc.removeListener('did-stop-loading', nothing))
  return wc
}

/**
 * A page a sign-in shut to agents is thrown away with all it has, and an empty one is in its place (pageFor). Done once
 * the browser forgot that sign-in too. What was closed to this chat, its sites and addresses, stays closed. Only for a
 * page Superagent opened itself (invoices.ts): one the person opened is theirs to close.
 */
export async function retireClosedPage(id: string, old: Electron.WebContents, ses: Electron.Session): Promise<void> {
  // Another page can have its place by now, maybe the person's: that one is not touched.
  if (getPaneWebContents(id) === old) {
    const page = pageFor(id, 'about:blank')
    if (page && page !== old) showEmptyPage(id, page)
  }
  await signInsForgotten(ses)
}

function showEmptyPage(id: string, wc: Electron.WebContents): void {
  emptyPanes.add(id)
  wc.loadURL(EMPTY_PAGE).catch(() => {})
}

/** How long an overlay waits for the page's photograph before the view goes anyway. */
const FREEZE_DETACH_MS = 80

/** A page's address for the window, which remembers it: of a closed page only the site signed in to. */
function shownAddress(id: string, wc: Electron.WebContents | null | undefined): string {
  return wc ? bareAddress(publicAddress(id, wc.getURL(), pageClosedBy(wc))) : ''
}

export function registerBrowserIpc(): void {
  const idleMs = Number(process.env.COVE_E2E_PANE_IDLE_MS) || PANE_IDLE_MS
  setInterval(
    () => {
      try {
        sleepIdlePanes(Date.now(), idleMs)
      } catch (e) {
        paneLog('pane-sleep-failed', '', String(e).slice(0, 200))
      }
    },
    Math.min(PANE_SLEEP_TICK_MS, idleMs)
  ).unref?.()
  ipcMain.handle('browser:create', (e, id: string, partition: string) => {
    const window = BrowserWindow.fromWebContents(e.sender)
    // A page that slept opens again where it was; the window is told that address so it
    // leaves it alone rather than loading its own saved one over it.
    if (!panes.has(id) && sleeping.has(id)) {
      const url = sleepingUrl(id)
      const woke = wakePane(id)
      if (woke) return shownAddress(id, livePage(woke)) || bareAddress(publicAddress(id, url))
    }
    // A pane whose page has died is replaced, not handed back as it is.
    const existing = panes.get(id)
    if (existing && !livePage(existing)) reviveDeadPane(existing)
    else if (window) createBrowserPane(window, id, partition)
    // Return whatever the pane is already showing. createBrowserPane no-ops on an
    // existing id, so a pane hidden on a chat switch and re-created when you come
    // back reports its live URL — the renderer uses that to leave the page alone
    // instead of re-navigating (which would reload it and lose any manual nav).
    // A genuinely fresh pane has loaded nothing yet and reports ''.
    const wc = getPaneWebContents(id)
    // The window (re)subscribed to this pane just before asking: hand it the truth now, or a
    // toolbar that last heard "loading" keeps spinning on a page that loaded meanwhile.
    resendPaneState(id)
    return shownAddress(id, wc)
  })
  // The toolbar asks again while it shows "loading", so one missed event cannot leave the
  // spinner on for good (a quiet page sends nothing more once it is loaded).
  ipcMain.on('browser:state-refresh', (_e, id: string) => resendPaneState(id))
  // Show the themed "new tab" page — the renderer calls this for a blank project
  // (no URL yet) so the pane isn't an empty white card.
  ipcMain.on('browser:show-empty', (_e, id: string) => {
    const wc = getPaneWebContents(id)
    paneLog('show-empty', id, wc ? `over=${loggedAddress(wc.getURL(), 80)}` : 'NO-PANE')
    const page = wc && pageFor(id, 'about:blank')
    if (page) showEmptyPage(id, page)
  })
  ipcMain.on('browser:set-bounds', (_e, id: string, bounds: BrowserBounds) => {
    const pane = panes.get(id) ?? wakePane(id)
    if (!pane || pane.window.isDestroyed()) return
    if (!pane.visible) {
      // `focusGuardActive`/`detachedWhileAway` record a PAST decision to
      // detach, and stayed the only signal here — but they can still say
      // "away" for a moment after the window is genuinely focused again,
      // when another background action re-engages the guard before the
      // renderer's resync for an EARLIER release has gotten this far. This
      // pane's own resync then lands after the flags already flipped back to
      // "away", trusts them, and re-detaches itself — nothing asks it to
      // resync a second time, so it stays off-window until the user blurs and
      // refocuses the app (the blank-pane reports this matches). The window's
      // live focus can't be stale the same way: a set-bounds call means the
      // caller wants this pane on screen, and attaching into an
      // already-focused window can never steal anything, whatever the flags
      // still say.
      // A crashed page leaves a destroyed view behind a live pane record —
      // render-process-gone only logs — and attaching a destroyed child view
      // is an uncaught main-process exception: the "JavaScript error occurred
      // in the main process" dialog, over a stack ending at attachPaneView.
      // The bounds reconciler re-sends every 250ms, so one crashed pane threw
      // that dialog on a timer. A corpse gets buried, not attached.
      if (!livePage(pane)) {
        paneLog('pane-view-destroyed', id)
        // Replaced, not just buried: the window keeps sending bounds for this pane and
        // nothing else would ever make a new one.
        reviveDeadPane(pane)
        return
      }
      if (!pane.window.isFocused() && (focusGuardActive || detachedWhileAway.size > 0)) {
        // Away: keep it out of the window until the user returns.
        detachedWhileAway.add(id)
      } else {
        attachPaneView(pane)
      }
    }
    lastHeard.set(id, Date.now())
    watchdogHidden.delete(id)
    if (fullPane?.id === id) return fillWindow(pane)
    const contentSize = pane.window.getContentBounds()
    // Never wider or taller than the window, never off it: a view past the
    // window's edge or of no size cannot be where the renderer meant it.
    const applied = clampToContent(toWindowPixels(pane.window, bounds), contentSize)
    pane.view.setBounds(applied)
    refreshHttpAuth(id)
    if (applied.width > 0 && applied.height > 0)
      pane.shown = { width: applied.width, height: applied.height }
    // A pane that reaches the bottom of the window is covering the composer,
    // which is the "the chat box is just not there" report — the native view
    // paints over it, so nothing in the HTML can be at fault and nothing in the
    // HTML can show it. Record it rather than guess at it: this says whether the
    // pane was oversized, and by how much, the next time someone sees it.
    const content = pane.window.getContentBounds()
    const overhang = applied.y + applied.height - content.height
    if (overhang > -8) {
      paneLog(
        'pane-covers-composer',
        id,
        `applied=${applied.x},${applied.y} ${applied.width}x${applied.height} ` +
          `content=${content.width}x${content.height} overhang=${overhang}`
      )
    }
    // After the bounds, and after any re-attach above: both rebuild the layer
    // this is a property of, so applying it earlier is applying it to a layer
    // that is about to be thrown away.
    pane.view.setBorderRadius?.(pane.radius)
  })

  /**
   * Freeze the pane for an HTML overlay: photograph the page, then detach the
   * native view — both here in main, one IPC. The view composites above ALL
   * renderer HTML, so every frame it stays attached is a frame the modal is
   * invisible; detaching must not wait for a renderer round-trip. The still goes
   * back to the renderer to stand in for the page (dimmed like everything else).
   */
  ipcMain.handle('browser:freeze', async (_e, id: string) => {
    const pane = panes.get(id)
    if (!pane || pane.window.isDestroyed() || !pane.visible) return null
    let buf: Buffer | null = null
    const t0 = Date.now()
    // The photograph is asked for first and the view detached a moment later
    // whether or not it has come back. Waiting for it kept the view on screen,
    // above the ⌘K palette or dialog that had just opened, for as long as the
    // page took to paint a frame — up to a second on a heavy or idle page.
    const capture = pane.view.webContents.capturePage().catch(() => null)
    await Promise.race([capture, new Promise((r) => setTimeout(r, FREEZE_DETACH_MS))])
    const detachedAt = Date.now() - t0
    try {
      pane.window.contentView.removeChildView(pane.view)
      if (twin?.forPane === id) destroyTwin(pane.window)
      pane.visible = false
      refreshHttpAuth(id)
    } catch {
      // Window torn down mid-freeze; nothing left to detach from.
    }
    try {
      // The frame was requested while the view was attached, so it still
      // arrives; give up on it rather than leave the pane without an answer.
      const img = await Promise.race([
        capture,
        new Promise<null>((r) => setTimeout(() => r(null), 1500))
      ])
      // A JPEG Buffer, not a full-resolution PNG data URL: toDataURL() encodes
      // PNG synchronously on the main thread and hands back multiple MB of
      // base64, enough to stall the UI for a second or more on a big pane.
      //
      // At full resolution, though. This used to halve the width as well, which
      // on a Retina display throws away three quarters of the pixels and then
      // shows the result back at full pane size — the page visibly pixelating
      // whenever you left the app.
      if (img && !img.isEmpty()) buf = img.toJPEG(88)
    } catch {
      // No still. Getting out of the way mattered more than the picture.
    }
    paneLog(
      'freeze',
      id,
      `detached in ${detachedAt}ms, ${buf ? `still ${buf.length}b` : 'no still'} in ${Date.now() - t0}ms`
    )
    return buf
  })

  /**
   * Photograph the pane WITHOUT taking it down (2026-12-19, "why when click this, the browser
   * flashes"). A small menu over the page (the browser picker, the address suggestions) can wait a
   * frame or two to show: the renderer puts this still in place and only then asks
   * `browser:freeze` to detach, so the page never blinks out between the live view and its picture.
   */
  ipcMain.handle('browser:still', async (_e, id: string) => {
    const pane = panes.get(id)
    if (!pane || pane.window.isDestroyed() || !pane.visible) return null
    try {
      const img = await Promise.race([
        pane.view.webContents.capturePage(),
        new Promise<null>((r) => setTimeout(() => r(null), 600))
      ])
      return img && !img.isEmpty() ? img.toJPEG(88) : null
    } catch {
      return null
    }
  })

  ipcMain.handle('browser:sample-corners', async (_e, id: string) => {
    const pane = panes.get(id)
    if (!pane || !pane.visible || pane.window.isDestroyed()) return null
    try {
      // Full capture + tiny thumbnail. The rect variant of capturePage returns
      // stale/blank frames for zoomed child views, so crop after the fact: a
      // 64px-wide resize is native-fast, and the corner arc (~1% of the width)
      // dissolves to under a pixel — sampling columns 2-4 lands safely on the
      // page's real top-edge colour.
      const img = await pane.view.webContents.capturePage()
      if (img.isEmpty()) return null
      const thumb = img.resize({ width: 64 })
      const { width: tw, height: th } = thumb.getSize()
      const buf = thumb.toBitmap() // BGRA
      if (!buf.length || tw < 8 || th < 3) return null
      const win = (x0: number, y0 = 0): string => {
        let r = 0
        let g = 0
        let bl = 0
        let n = 0
        for (let y = y0; y < y0 + 3; y++) {
          for (let x = x0; x < x0 + 3; x++) {
            const i = (y * tw + x) * 4
            bl += buf[i]
            g += buf[i + 1]
            r += buf[i + 2]
            n++
          }
        }
        const h = (v: number): string =>
          Math.round(v / n)
            .toString(16)
            .padStart(2, '0')
        return `#${h(r)}${h(g)}${h(bl)}`
      }
      // The bottom edge too: a pane filling a rounded window hides its last few
      // pixels behind a strip of this colour, which is what gives the page a
      // rounded bottom the compositor would not.
      return { left: win(2), right: win(tw - 5), bottom: win(Math.floor(tw / 2) - 1, th - 3) }
    } catch {
      return null
    }
  })

  /** Full-resolution PNG of the pane as composited (screenshot tooling). Unlike
      a debugger screenshot of the zoomed page, capturePage returns the view at
      native display scale. */
  // The side-by-side phone runs in its own WebContentsView, so a full-window
  // screenshot needs it separately (screenshot tooling composites both).
  ipcMain.handle('browser:shoot-twin', async () => {
    if (!twin) return null
    try {
      const img = await twin.view.webContents.capturePage()
      return img.isEmpty() ? null : img.toPNG()
    } catch {
      return null
    }
  })

  ipcMain.handle('browser:shoot', async (_e, id: string) => {
    const pane = panes.get(id)
    if (!pane || !pane.visible || pane.window.isDestroyed()) return null
    try {
      const img = await pane.view.webContents.capturePage()
      return img.isEmpty() ? null : img.toPNG()
    } catch {
      return null
    }
  })

  // Attach/position/detach the mobile twin for the side-by-side viewport.
  ipcMain.on(
    'browser:twin-bounds',
    (_e, id: string, bounds: BrowserBounds | null, zoom: number) => {
      const pane = panes.get(id)
      if (!pane || pane.window.isDestroyed()) return
      if (!bounds) {
        if (twin?.forPane === id) destroyTwin(pane.window)
        return
      }
      if (twin && twin.forPane !== id) destroyTwin(pane.window)
      const at = toWindowPixels(pane.window, bounds)
      if (!twin) makeTwin(pane, at, zoom)
      else placeTwin(pane, at, zoom)
    }
  )

  // A snip freezes the page and hides its view — but keyboard focus stays with
  // the hidden view, so Esc went to a page nobody could see. Hand focus to the
  // shell so the overlay's own keys work.
  ipcMain.on('browser:focus-shell', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (w && !w.isDestroyed()) giveKeyboard(w, APP_PLACE)
  })
  // A visible pane's renderer says so about once a second (BrowserPane's
  // reconciler). Silence means the renderer lost track of it (a hide that never
  // fired, an unmount that left the view attached): see the watchdog below.
  ipcMain.on('browser:alive', (_e, id: string) => {
    const pane = panes.get(id)
    if (pane?.visible) lastHeard.set(id, Date.now())
    // The renderer was only slow (a long task, a sleep) and still wants this
    // pane: the watchdog took it down, so ask for the bounds that put it back.
    else if (pane && watchdogHidden.delete(id) && !pane.window.isDestroyed())
      pane.window.webContents.send('browser:resync')
  })
  setInterval(() => {
    const now = Date.now()
    for (const [id, at] of lastHeard) {
      const pane = panes.get(id)
      if (!pane || !pane.visible || pane.window.isDestroyed()) {
        lastHeard.delete(id)
        continue
      }
      if (paneIsStale(at, now)) {
        paneLog('watchdog-detach', id, `silent ${now - at}ms`)
        hidePane(pane)
        watchdogHidden.add(id)
      }
    }
  }, 1000).unref?.()
  ipcMain.on('browser:big', (_e, id: string | null) => {
    bigPane = typeof id === 'string' && id ? id : null
    paneLog('big', bigPane ?? 'none')
  })
  ipcMain.on('browser:hide', (_e, id: string) => {
    const pane = panes.get(id)
    watchdogHidden.delete(id)
    if (pane) hidePane(pane)
    holdShownZooms()
  })
  ipcMain.on('browser:navigate', (_e, id: string, rawUrl: string, restore?: boolean) => {
    const wc = getPaneWebContents(id)
    const from = opensOn.get(id)
    const url = from?.url ?? normalizeUrl(rawUrl)
    opensOn.delete(id)
    // The mount's URL restore, arriving after the agent already loaded a page
    // here — dropping it keeps the agent's page on screen. Only a restore: a file or address somebody
    // opened just after the agent's page is what they want to see (it was dropped too, without a word).
    if (restore === true && agentLoadedRecently(id) && wc && addressKey(url) !== addressKey(wc.getURL())) {
      paneLog('navigate-skipped-stale-restore', id, loggedAddress(url, 100))
      return
    }
    const ok = isNavigable(url) || isLocalFile(url)
    // A pane that exists but has died: make a new one on the address, rather than drop it.
    const dead = panes.get(id)
    if (!wc && dead && ok) {
      reviveDeadPane(dead, url)
      return
    }
    if (!wc || !ok) paneLog('navigate-dropped', id, `${wc ? '' : 'NO-PANE '}${loggedAddress(url, 120)}`)
    if (!wc) return
    if (!ok) return
    personRetriesHttpAuth(id)
    // The address a closed page chose is its own doing: never a way out of it.
    loadAddress(from ? wc : (pageFor(id, url) ?? wc), url).catch(() => {})
  })
  ipcMain.on('browser:back', (_e, id: string) => {
    getPaneWebContents(id)?.navigationHistory.goBack()
  })
  ipcMain.on('browser:forward', (_e, id: string) => {
    getPaneWebContents(id)?.navigationHistory.goForward()
  })
  ipcMain.on('browser:stop', (_e, id: string) => {
    getPaneWebContents(id)?.stop()
  })
  // Reload means reload. Two bugs lived here:
  //
  // 1. A page with one request that never finishes (a dev server's live-reload
  //    poll, a stalled asset) stays "loading" forever, and a reload that only
  //    stopped it looked like a button that did nothing.
  // 2. Plain reload() respects the HTTP cache — and every pane here is either
  //    a live dev server or a page the agent just edited, so a normal-browser
  //    "soft" reload can silently serve back exactly the stale response it
  //    cached a moment ago. The report that pinned this down: "I asked the
  //    agent to update the site, clicked reload, nothing changed — opened it
  //    in another browser and the change was there." There is no scenario in
  //    this app where a cached reload is what anyone wants, so reload always
  //    bypasses the cache now; `hard` (⇧⌘R) no longer means anything different
  //    from a plain reload, which is fine — the distinction had no real use here.
  ipcMain.on('browser:reload', (_e, id: string) => {
    const wc = getPaneWebContents(id)
    if (!wc || wc.isDestroyed()) return
    if (wc.isLoading()) wc.stop()
    personRetriesHttpAuth(id)
    wc.reloadIgnoringCache()
  })
  registerSitePermissionsIpc()
  registerPageDownloadsIpc(() => [...panes.keys(), ...sleeping.keys()])
  /** The pane this window may speak for (pane-caller.ts). */
  const ownPane = (e: Caller, id: unknown): BrowserPane | null => {
    const pane = isId(id) ? panes.get(id) : undefined
    return pane && speaksFor(e, pane.window) ? pane : null
  }
  // Find in page: `next` steps on from the last match, otherwise the words are new.
  ipcMain.on('browser:find', (e, id: unknown, text: unknown, back: unknown, next: unknown) => {
    const wc = livePage(ownPane(e, id) ?? undefined)
    if (!wc || !isFindText(text)) return
    if (text) wc.findInPage(text, { forward: back !== true, findNext: next !== true })
    else wc.stopFindInPage('clearSelection')
  })
  ipcMain.on('browser:find-stop', (e, id: unknown) => {
    const pane = ownPane(e, id)
    if (!pane) return
    const wc = livePage(pane)
    wc?.stopFindInPage('keepSelection')
    // The bar had the keyboard; the page they were reading gets it back, or a sign-in question over it.
    if (wc && pane.visible) focusPage(pane.window, wc, pane.id)
  })
  ipcMain.handle('browser:site-menu', (e, paneId: unknown, where: unknown) => {
    const pane = ownPane(e, paneId)
    const wc = livePage(pane ?? undefined)
    const at = pointOf(where)
    if (!pane || !wc || !at) return
    const { id } = pane
    const url = bareAddress(errorUrlByPane.get(id) ?? wc.getURL())
    Menu.buildFromTemplate(
      siteMenuTemplate(url, siteGrants(siteOf(url) ?? ''), {
        set: setSiteGrant,
        clear: (site) => void clearSite(pane.window, id, site),
        library: askLibrary(pane.window, id)
      }, !errorUrlByPane.has(id))
    ).popup({ window: pane.window, x: at.x, y: at.y })
  })
  ipcMain.handle('browser:zoom', (_e, id: string, action: 'in' | 'out' | 'reset') =>
    applyZoom(id, action)
  )
  ipcMain.handle('browser:leave-frame-zoom', (_e, id: string) => leaveFrameZoom(id))
  // Absolute zoom for device simulation (the renderer computes a fit-to-pane
  // factor). Deliberately does NOT broadcast a zoom event — the manual zoom label
  // must keep reflecting the user's own ⌘+/- level, not the simulator's.
  ipcMain.on('browser:set-radius', (_e, id: string, radius: number) => {
    const pane = panes.get(id)
    if (!pane) return
    pane.radius = Math.max(0, Math.round(radius))
    if (fullPane?.id === id) return
    pane.view.setBorderRadius?.(pane.radius)
  })

  ipcMain.on('browser:set-zoom-factor', (_e, id: string, factor: number) => {
    const pane = panes.get(id)
    const wc = pane?.view.webContents
    if (!pane || !wc) return
    const f = Math.min(3, Math.max(0.2, factor))
    frameScale.set(id, f)
    wc.setZoomFactor(f)
  })
  ipcMain.on('browser:open-external', (_e, id: string) => {
    const url = getPaneWebContents(id)?.getURL()
    if (url) shell.openExternal(url)
  })
  // One tab. A chat's first tab has the chat's own id, so this never means the chat: that is destroy-workspace.
  ipcMain.on('browser:destroy', (_e, id: string) => destroyBrowserPane(id))
  // The pane's own ✕ only hides its pages, and they sleep later. One that shuts agents out would go on doing so
  // with nobody able to see why, signed in all the while. (A tab's ✕ takes its page away: browser:destroy.)
  const dropClosed = (id: string): void => {
    const wc = livePage(panes.get(id))
    if (wc ? shutsAgentsOut(wc) : (sleeping.get(id)?.closed ?? null) !== null) destroyBrowserPane(id)
  }
  ipcMain.on('browser:pane-closed', (_e, base: string) => {
    for (const id of new Set([...panes.keys(), ...sleeping.keys()])) if (tabBase(id) === base) dropClosed(id)
  })
  ipcMain.on('browser:destroy-workspace', (_e, workspaceId: string) =>
    destroyWorkspacePanes(workspaceId)
  )
  // Is a dev server still listening on this local port? Used after a restart to
  // drop persisted server chips whose process didn't survive.
  ipcMain.handle('net:checkPort', (_e, port: number): Promise<boolean> => {
    return new Promise((resolve) => {
      const socket = tcpConnect({ port, host: '127.0.0.1' })
      const finish = (ok: boolean): void => {
        socket.destroy()
        resolve(ok)
      }
      socket.setTimeout(1000)
      socket.once('connect', () => finish(true))
      socket.once('timeout', () => finish(false))
      socket.once('error', () => finish(false))
    })
  })
  // Kill whatever is LISTENING on a local port — the "Stop the server" button.
  // The agent backgrounded the server, so the app has no process handle to it, but
  // it does know the port; lsof maps the port to the owning PID(s), which we then
  // terminate (TERM first; a stubborn dev server gets KILL a beat later).
  ipcMain.handle('net:killPort', async (_e, port: number): Promise<boolean> => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return false
    const pids = await new Promise<number[]>((resolve) => {
      if (process.platform === 'win32') {
        execFile('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true }, (err, stdout) =>
          resolve(err ? [] : listeningPids(stdout, port))
        )
        return
      }
      execFile('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], (err, stdout) => {
        if (err) return resolve([])
        resolve(
          stdout
            .split('\n')
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isInteger(n) && n > 0)
        )
      })
    })
    if (pids.length === 0) return false
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        /* already gone */
      }
    }
    // A dev server that traps TERM (some watchers do) gets a KILL shortly after.
    setTimeout(() => {
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          /* gone — good */
        }
      }
    }, 1500)
    return true
  })
}
