import {
  app,
  ipcMain,
  WebContentsView,
  type BrowserWindow,
  type Session,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { createHash, randomUUID } from 'crypto'
import { join } from 'path'
import {
  agentActingNear,
  closeOpenedBy,
  dropRecordedSince,
  isSealed,
  onAgentTool,
  lastToolOf,
  sealPane,
  unsealPane
} from './automation'
import { paneForOffer, paneIdOfWebContents } from './browser'
import { chatTabs } from './chat-browser-tabs'
import { externalBrowserForPane } from './external-browser'
import { forgetStored, scrubJs } from './login-fill'
import {
  basePaneOf,
  computerActing,
  heldPages,
  holdHooks,
  holdPage,
  letGo,
  type Hold
} from './login-hold'
import { formsIn, PAGE_TEXT_JS, saysAgain, stateHolds, type PageText } from './login-echo'
import { raiseOverlays } from './overlay-stack'
import { setNativeRefusedRegion } from './self-guard'
import { workspaceIdFromPane } from './util'
import {
  formTargetAllowed,
  originAllowed,
  siteOf,
  type LoginMeta,
  type LoginRecord
} from '../shared/logins'
import {
  offerRows,
  offerSite,
  placeOffer,
  type Box,
  type FrameLink,
  type OfferSite
} from '../shared/login-offer'

/**
 * A saved login for the person at a sign-in page of the built-in browser: a small
 * key at the field they are in, a list of the accounts saved for exactly that
 * site, and the fill once they choose one. They press Sign in themselves.
 *
 * What keeps agents out of it:
 *  - the offer is a native view of Superagent's own above the page, so no page script and no browser tool can see or press it;
 *  - it is off while an agent acts anywhere in that chat's browser (30 s after its
 *    last tool), while Superagent signs in, while the page is held, and for 30 s
 *    after any computer_* tool (which takes it off the screen before it runs, and
 *    refuses its place besides);
 *  - a page an agent ever touched is loaded fresh before anything is filled;
 *  - from the fill (of a user name too) until every page filled in that chat is
 *    gone, and what came after does not repeat the password, its browser is closed to agents,
 *    and every computer_* tool waits (login-hold.ts); what the site keeps of the
 *    password in its storage is removed, as for sign_in.
 * The password goes from the vault to the frame that holds the form and nowhere
 * else: not to the offer, not to Superagent's window, not into a log.
 */

interface Vault {
  ready(): boolean
  list(): LoginMeta[]
  get(id: string): LoginRecord | null
  neverSave(): string[]
  markUsed(id: string, projectId: string): void
}
interface Deps {
  vault: () => Vault
  changed: () => void
  /** Look, a little later, whether the password reached the browser's files. */
  checkDisk: (
    page: { storageRoots(): string[]; flushStorage(): Promise<void> },
    login: LoginRecord,
    origin: string,
    paneId: string
  ) => void
}
let deps: Deps | null = null

// --- Frames, as the browser reports them -------------------------------------

/** The frame and everything around it, form first, top last. Empty once it is gone. */
export function chainOf(frame: WebFrameMain): FrameLink[] {
  const out: FrameLink[] = []
  try {
    for (let f: WebFrameMain | null = frame; f; f = f.parent) {
      if (f.detached) return []
      out.push({ origin: f.origin, url: f.url, pid: f.osProcessId })
    }
  } catch {
    return []
  }
  return out
}

/** The site a page's message came from (the save offer uses the same rule). */
export function siteOfFrame(frame: WebFrameMain | null | undefined): OfferSite {
  return frame ? offerSite(chainOf(frame)) : { ok: false, why: 'no-site' }
}

// Questions to a frame's preload; only that frame's answer counts.
interface Answer {
  id: string
  [k: string]: unknown
}
const waiting = new Map<string, { frame: WebFrameMain; done: (a: Answer | null) => void }>()
function ask(
  frame: WebFrameMain,
  channel: string,
  q: Record<string, unknown> = {},
  ms = 1000
): Promise<Answer | null> {
  return new Promise((resolve) => {
    const id = randomUUID()
    const timer = setTimeout(() => done(null), ms)
    const done = (a: Answer | null): void => {
      clearTimeout(timer)
      waiting.delete(id)
      resolve(a)
    }
    waiting.set(id, { frame, done })
    try {
      frame.send(channel, { ...q, id })
    } catch {
      done(null)
    }
  })
}

// --- What is on screen --------------------------------------------------------

interface Field {
  doc: string
  kind: 'user' | 'pass' | 'both'
  sure: boolean
  typed: boolean
  rect: Box
}
interface Current {
  paneId: string
  wc: WebContents
  frame: WebFrameMain
  origin: string
  inside: string | null
  field: Field
  open: boolean
  /** How many logins were saved for the site at the last look. */
  saved: number
  note: string | null
}
let cur: Current | null = null
let ticker: ReturnType<typeof setInterval> | null = null
/** A person who chose an account for the first of two steps finds the list open at the second. */
let chosen: { paneId: string; origin: string; at: number } | null = null
const CHOSEN_MS = 3 * 60_000
/** A press sooner than this after the offer appeared or moved is not taken for a choice. */
const SETTLE_MS = 350
const COMPUTER_QUIET_MS = Number(
  (process.env.COVE_USER_DATA && !app.isPackaged && process.env.COVE_E2E_AGENT_MS) || 30_000
)
let computerAt = 0

/** When Superagent itself last loaded this pane fresh: a later agent tool makes it touched again. */
const freshAt = new Map<string, number>()
const filling = new Set<string>()

/** No agent has used this chat's browser, nor this Mac's screen, for a while: a press here is the person's. */
export function noAgentNear(paneId: string): boolean {
  return (
    !agentActingNear(paneId) && !computerActing() && Date.now() - computerAt >= COMPUTER_QUIET_MS
  )
}

function mayOffer(c: Current): boolean {
  if (!deps || c.wc.isDestroyed()) return false
  const pane = paneForOffer(c.paneId)
  if (!pane || !pane.visible || pane.window.isDestroyed() || pane.view.webContents !== c.wc)
    return false
  if (externalBrowserForPane(c.paneId)) return false
  if (filling.has(c.paneId) || agentActingNear(c.paneId) || isSealed(c.paneId)) return false
  if (computerActing() || Date.now() - computerAt < COMPUTER_QUIET_MS) return false
  if (!deps.vault().ready()) return false
  // Read again every time: the frame may have moved to another site since.
  const now = siteOfFrame(c.frame)
  return now.ok && now.origin === c.origin
}

function clear(): void {
  cur = null
  if (ticker) clearInterval(ticker)
  ticker = null
  hide()
}

const watched = new WeakSet<WebContents>()
function watch(wc: WebContents): void {
  if (watched.has(wc)) return
  watched.add(wc)
  const gone = (): void => {
    if (cur?.wc === wc) clear()
  }
  wc.on('did-frame-navigate', gone)
  wc.on('render-process-gone', gone)
  wc.once('destroyed', gone)
  wc.on('before-input-event', (e, input) => {
    if (cur?.wc !== wc || !cur.open || !shown || input.type !== 'keyDown') return
    if (input.key === 'Escape') {
      cur.open = false
      e.preventDefault()
      void refresh()
    } else if (input.key === 'ArrowDown') {
      e.preventDefault()
      overlay?.webContents.focus()
      overlay?.webContents.send('login-offer:focus')
    }
  })
}

function parseField(raw: unknown): (Field & { asked: boolean }) | null {
  const d = raw as Partial<Field & { asked: boolean }> | null
  const r = d?.rect
  if (!d || typeof d.doc !== 'string' || !r) return null
  if (d.kind !== 'user' && d.kind !== 'pass' && d.kind !== 'both') return null
  if (![r.x, r.y, r.width, r.height].every((v) => typeof v === 'number' && Number.isFinite(v)))
    return null
  return {
    doc: d.doc,
    kind: d.kind,
    sure: d.sure === true,
    typed: d.typed === true,
    asked: d.asked === true,
    rect: { x: r.x, y: r.y, width: r.width, height: r.height }
  }
}

function onField(e: Electron.IpcMainEvent, raw: unknown): void {
  const frame = e.senderFrame
  if (!frame) return
  const f = parseField(raw)
  if (!f) {
    if (cur?.frame === frame) clear()
    return
  }
  const paneId = paneIdOfWebContents(e.sender)
  const site = siteOfFrame(frame)
  if (!paneId || !site.ok || !deps?.vault().ready()) {
    if (cur?.wc === e.sender) clear()
    return
  }
  watch(e.sender)
  const same = cur?.frame === frame && cur.field.doc === f.doc ? cur : null
  const saved = offerRows(deps.vault().list(), site.origin).length
  const again =
    !same &&
    !!chosen &&
    chosen.paneId === paneId &&
    chosen.origin === site.origin &&
    Date.now() - chosen.at < CHOSEN_MS &&
    f.kind !== 'user'
  // Another step of the same document (Apple): the password field took over.
  const nextStep =
    !!same &&
    same.field.kind === 'user' &&
    f.kind !== 'user' &&
    !!chosen &&
    chosen.paneId === paneId
  cur = {
    paneId,
    wc: e.sender,
    frame,
    origin: site.origin,
    inside: site.inside,
    field: f,
    // As it was at the last look, so refreshOnce sees one that was just added.
    saved: same ? same.saved : saved,
    note: same?.note ?? null,
    open:
      saved > 0 && (f.asked || again || nextStep)
        ? true
        : f.typed && !same?.field.typed
          ? false
          : (same?.open ?? false)
  }
  if (!ticker) ticker = setInterval(() => void refresh(), 300)
  void refresh()
}

/** Where the field is in the pane's view, in its own points. null when it cannot be told. */
async function fieldInView(c: Current): Promise<Box | null> {
  const r = c.field.rect
  let x = r.x
  let y = r.y
  try {
    for (let f = c.frame; f.parent; f = f.parent) {
      const at = await ask(f.parent, 'logins:where', { token: f.frameToken })
      if (typeof at?.x !== 'number' || typeof at.y !== 'number') return null
      x += at.x
      y += at.y
    }
    const z = c.wc.getZoomFactor()
    return { x: x * z, y: y * z, width: r.width * z, height: r.height * z }
  } catch {
    return null
  }
}

let refreshing = false
let again = false
async function refresh(): Promise<void> {
  if (refreshing) {
    again = true
    return
  }
  refreshing = true
  try {
    do {
      again = false
      await refreshOnce()
    } while (again)
  } finally {
    refreshing = false
  }
}

async function refreshOnce(): Promise<void> {
  const c = cur
  if (!c) return hide()
  if (!mayOffer(c)) return hide()
  const rows = offerRows(deps!.vault().list(), c.origin)
  // Nothing saved: only at what is surely a sign-in, and never where the person said never.
  if (!rows.length && (!c.field.sure || deps!.vault().neverSave().includes(c.origin))) {
    // Nothing to say at this field: its page need not keep looking either.
    try {
      c.frame.send('logins:rest', c.field.doc)
    } catch {
      // the frame just went away
    }
    return clear()
  }
  // One was just added from here: show it.
  if (rows.length && !c.saved) c.open = true
  c.saved = rows.length
  const field = await fieldInView(c)
  if (cur !== c) return
  // Asked again after the wait: an agent may have started meanwhile.
  const pane = paneForOffer(c.paneId)
  if (!field || !pane || !mayOffer(c)) return hide()
  const { width, height } = pane.view.getBounds()
  show(c, pane.window, field, { width, height }, rows)
}

// --- The view -----------------------------------------------------------------

let overlay: WebContentsView | null = null
let overlayReady = false
/** The window it is on now, and the pane it follows. */
let host: BrowserWindow | null = null
let hostPane = ''
let follow: ReturnType<typeof setInterval> | null = null
let shown: { nonce: string; key: string; box: Box; at: number } | null = null
let listHeight = 160
let dispose: ReturnType<typeof setTimeout> | null = null

const PAGE =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Saved logins</title></head><body></body></html>`
  )

function makeOverlay(): void {
  if (overlay && !overlay.webContents?.isDestroyed()) return
  overlayReady = false
  const v = new WebContentsView({
    webPreferences: {
      partition: 'login-offer',
      preload: join(__dirname, '../preload/login-offer.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: !app.isPackaged
    }
  })
  overlay = v
  v.setBackgroundColor('#00000000')
  v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  v.webContents.on('will-navigate', (e) => e.preventDefault())
  void v.webContents.loadURL(PAGE).catch(() => {})
}

function hide(): void {
  shown = null
  if (follow) clearInterval(follow)
  follow = null
  if (host && overlay) {
    try {
      host.contentView.removeChildView(overlay)
    } catch {
      // the window went first
    }
  }
  host = null
  if (overlay && !dispose)
    dispose = setTimeout(() => {
      dispose = null
      if (host) return
      const wc = overlay?.webContents
      overlay = null
      if (wc && !wc.isDestroyed()) wc.close()
    }, 60_000)
  dispose?.unref?.()
}

/** Put the view over its place in the page. False when the page is not on screen any more. */
function putInPlace(): boolean {
  if (!shown || !host || host.isDestroyed() || !overlay) return false
  const pane = paneForOffer(hostPane)
  if (!pane?.visible || pane.window !== host) return false
  const p = pane.view.getBounds()
  const to = { ...shown.box, x: p.x + shown.box.x, y: p.y + shown.box.y }
  const now = overlay.getBounds()
  if (to.x !== now.x || to.y !== now.y || to.width !== now.width || to.height !== now.height)
    overlay.setBounds(to)
  // A page attached after it would cover it (overlay-stack.ts has the same for the floating chat).
  const children = host.contentView.children
  if (children.indexOf(overlay) < children.indexOf(pane.view)) {
    host.contentView.addChildView(overlay)
    raiseOverlays(host)
  }
  return true
}

function show(
  c: Current,
  window: BrowserWindow,
  field: Box,
  view: { width: number; height: number },
  rows: ReturnType<typeof offerRows>
): void {
  const mode = c.open ? 'list' : 'key'
  const box = placeOffer(field, view, mode, listHeight)
  if (!box) return hide()
  if (dispose) clearTimeout(dispose)
  dispose = null
  makeOverlay()
  if (!overlay || !overlayReady) return
  const said = { mode, site: siteOf(c.origin), inside: c.inside, rows, note: c.note }
  const key = JSON.stringify([c.paneId, c.origin, c.field.doc, said])
  if (shown?.key !== key) {
    const nonce = randomUUID()
    shown = { nonce, key, box, at: Date.now() }
    overlay.webContents.send('login-offer:state', { nonce, ...said })
  } else if (Math.abs(shown.box.x - box.x) + Math.abs(shown.box.y - box.y) > 8)
    shown.at = Date.now()
  shown.box = box
  if (host !== window) {
    if (host && !host.isDestroyed()) host.contentView.removeChildView(overlay)
    host = window
    shown.at = Date.now()
  }
  hostPane = c.paneId
  if (!putInPlace()) return hide()
  // The page moves with the window's layout, and goes when a dialog opens over it: at once.
  follow ??= setInterval(() => {
    if (!putInPlace()) hide()
  }, 50)
}

/** Where the offer is on the screen, for computer use to keep off (self-guard.ts). */
function onScreen(): Box | null {
  if (!shown || !host || host.isDestroyed() || !overlay) return null
  const w = host.getContentBounds()
  const b = overlay.getBounds()
  return { ...b, x: w.x + b.x, y: w.y + b.y }
}

function onDo(e: Electron.IpcMainEvent, raw: unknown): void {
  if (!overlay || e.sender !== overlay.webContents) return
  const d = raw as { nonce?: unknown; what?: unknown; id?: unknown }
  const c = cur
  if (!c || !shown || d?.nonce !== shown.nonce) return
  if (d.what === 'close') {
    c.open = false
    c.wc.focus()
    return void refresh()
  }
  // The offer is where the person has seen it for a moment, and still allowed.
  if (Date.now() - shown.at < SETTLE_MS || !mayOffer(c)) return
  if (d.what === 'open') {
    c.open = true
    void refresh()
  } else if (d.what === 'add' || d.what === 'manage') {
    const w = paneForOffer(c.paneId)?.window
    c.open = false
    hide()
    if (w && !w.isDestroyed())
      w.webContents.send('logins:open-settings', d.what === 'add' ? { site: c.origin } : {})
  } else if (d.what === 'pick' && typeof d.id === 'string') void pick(c, d.id)
}

// --- The fill -----------------------------------------------------------------

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Leave the page's document for a new one (its scripts, timers and listeners gone). False if it stayed. */
async function loadFresh(paneId: string, wc: WebContents, to?: string): Promise<boolean> {
  let moved = false
  const onMove = (): void => void (moved = true)
  const stay = (e: Electron.Event): void => e.preventDefault()
  const base = basePaneOf(paneId)
  // Sealed: no agent tool runs meanwhile, and a planted "stay on this page?" cannot hold it.
  sealPane(base)
  wc.on('did-navigate', onMove)
  // The site's own "stay on this page?" does not hold it either.
  wc.on('will-prevent-unload', stay)
  try {
    await closeOpenedBy(paneId)
    if (wc.isDestroyed()) return false
    // A script an agent queued while the page was loading runs when loading stops: here, not in the new page.
    wc.stop()
    await wait(60)
    if (wc.isDestroyed()) return false
    const url = to ?? wc.getURL()
    if (url.includes('#')) wc.reload()
    else void wc.loadURL(url).catch(() => {})
    let idle = 0
    for (const until = Date.now() + 25_000; Date.now() < until && !wc.isDestroyed();) {
      await wait(100)
      idle = wc.isDestroyed() || wc.isLoadingMainFrame() ? 0 : idle + 1
      // Answered with nothing (204, a download) or not at all: it will not move any more.
      if (idle && (moved || idle > 10)) break
    }
    await closeOpenedBy(paneId)
    if (moved) freshAt.set(paneId, Date.now())
    return moved
  } finally {
    if (!wc.isDestroyed()) {
      wc.removeListener('did-navigate', onMove)
      wc.removeListener('will-prevent-unload', stay)
    }
    unsealPane(base)
  }
}

interface Target {
  frame: WebFrameMain
  doc: string
  kind: Field['kind']
  sends: { action: string | null; method: string | null }[]
}
/** The frame of `origin` that shows a sign-in form now, by the same rule as the offer. */
async function findForm(
  wc: WebContents,
  origin: string,
  only?: WebFrameMain
): Promise<Target | null> {
  if (wc.isDestroyed()) return null
  for (const frame of only ? [only] : wc.mainFrame.framesInSubtree) {
    const site = siteOfFrame(frame)
    if (!site.ok || site.origin !== origin) continue
    const a = await ask(frame, 'logins:check')
    if (
      a &&
      typeof a.doc === 'string' &&
      Array.isArray(a.sends) &&
      (a.kind === 'user' || a.kind === 'pass' || a.kind === 'both')
    )
      return {
        frame,
        doc: a.doc,
        kind: a.kind,
        sends: a.sends as Target['sends']
      }
  }
  return null
}

async function pick(c: Current, loginId: string): Promise<void> {
  const login = deps!.vault().get(loginId)
  if (!login || !originAllowed(login.origins, c.origin)) return
  if (c.wc.isDevToolsOpened()) {
    c.note = 'Close this page’s developer tools first: they would keep the password.'
    return void refresh()
  }
  c.note = null
  const { paneId, wc, origin } = c
  filling.add(paneId)
  hide()
  try {
    // An agent used this pane since it was last loaded by us: whatever it left in the page
    // (a listener on the fields, a window with `opener`) goes first.
    // (A computer_* tool may have worked in the page too: counted the same.)
    const touched = (): boolean =>
      Math.max(lastToolOf(paneId), computerAt) > (freshAt.get(paneId) ?? 0)
    // Every button that sends this form, wherever on the page it is.
    const wrong = (t: Target): string | null => {
      for (const s of t.sends) {
        const to = formTargetAllowed(s.action, s.method, t.frame.url, login.origins)
        if (!to.ok) return `Not filled: ${to.why}.`
      }
      return null
    }
    let target = await findForm(wc, origin, c.frame)
    // Said while the list is still at the field: after a fresh load there is none.
    if (target && (c.note = wrong(target))) return
    if (touched()) {
      target = null
      if (!(await loadFresh(paneId, wc))) {
        if (cur) cur.note = 'Not filled: the page could not be loaded fresh first.'
        return
      }
      for (const until = Date.now() + 10_000; !target && Date.now() < until;) {
        target = await findForm(wc, origin)
        if (!target) await wait(250)
      }
    }
    if (!target || wrong(target)) return
    const withPassword = target.kind !== 'user'
    // Right before it goes: still that site, still no agent, not touched meanwhile.
    const site = siteOfFrame(target.frame)
    if (
      !site.ok ||
      site.origin !== origin ||
      agentActingNear(paneId) ||
      touched() ||
      computerActing() ||
      isSealed(paneId)
    )
      return
    // What of the password the page says anyway ("welcome") tells nothing afterwards.
    const known = withPassword ? await knownBefore(wc, login.password) : []
    // The wait was short, but an agent may have started in it.
    if (agentActingNear(paneId) || touched() || computerActing() || isSealed(paneId)) return
    // Closed to agents before the password is in the page, not after.
    // For a user name alone too: the login may not be one this chat's project may use.
    beginHold(paneId, wc, login, origin, withPassword, known)
    const a = await ask(target.frame, 'logins:fill', {
      doc: target.doc,
      origin,
      username: login.username,
      ...(withPassword ? { password: login.password } : {})
    })
    if (!wc.isDestroyed()) wc.focus()
    if (!a?.ok) return
    chosen = { paneId, origin, at: Date.now() }
    if (withPassword) {
      deps!.vault().markUsed(login.id, workspaceIdFromPane(paneId))
      deps!.changed()
    }
  } finally {
    filling.delete(paneId)
    // A reason it was not filled is read in the list.
    if (cur) cur.open = !!cur.note
    void refresh()
  }
}

// --- After the fill: closed to agents until the page is gone --------------------

interface HandHold extends Hold {
  base: string
  paneId: string
  wc: WebContents
  session: Session
  origin: string
  /** Logins whose password went into this page (none after a user name alone). */
  given: Map<string, LoginRecord>
  /** Everything put into its fields, by hash, to empty them by. */
  hashes: Set<string>
  /** The person's last key or press in the page. */
  touchedAt: number
  /** Looking whether the page that came after repeats the password; counts up to call an older look off. */
  look: number
  looking: Promise<void> | null
  /** Forms of the password the page said before it was filled: only a field holding one counts. */
  known: Set<string>
  /** Places in the history of the filled page, and of pages that repeated the password. */
  places: Set<number>
  /** The filled document is gone: what comes now is another page. */
  left: boolean
  /** The person wrote something here that is not part of signing in: never load over it. */
  typed: boolean
  ending: boolean
  stop: () => void
}
/** Left alone this long, the page is emptied and loaded fresh when an agent wants it. */
const LEFT_MS = Number(
  (process.env.COVE_USER_DATA && !app.isPackaged && process.env.COVE_E2E_HOLD_MS) || 120_000
)
/** What counts as the person at work in the page: a mouse passing over it does not. */
const AT_WORK = [
  'mouseDown',
  'mouseWheel',
  'gestureScrollBegin',
  'rawKeyDown',
  'keyDown',
  'char',
  'touchStart',
  'gestureTap'
]

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const inTime = <T>(p: Promise<T>, ms: number, late: T): Promise<T> =>
  Promise.race([p.catch(() => late), wait(ms).then(() => late)])
const holdsOf = (base: string): HandHold[] => [...(heldPages.get(base) ?? [])] as HandHold[]

/** Remove what the site kept of the password where a script can read it. */
async function sweep(h: HandHold): Promise<void> {
  if (h.wc.isDestroyed()) return
  for (const frame of h.wc.mainFrame.framesInSubtree) {
    try {
      if (frame.origin !== h.origin) continue
      for (const l of h.given.values())
        await forgetStored({ run: (js) => frame.executeJavaScript(js) }, l.password)
    } catch {
      // a frame that just went away
    }
  }
}

/** One hold per page: a second fill in the same page joins it, one in another tab gets its own. */
function beginHold(
  paneId: string,
  wc: WebContents,
  login: LoginRecord,
  origin: string,
  withPassword: boolean,
  known: string[]
): void {
  const base = basePaneOf(paneId)
  let h = holdsOf(base).find((x) => x.wc === wc && x.origin === origin && !x.ending)
  if (!h) {
    const made: HandHold = {
      since: Date.now(),
      base,
      paneId,
      wc,
      session: wc.session,
      origin,
      given: new Map(),
      hashes: new Set(),
      touchedAt: 0,
      look: 0,
      looking: null,
      known: new Set(),
      places: new Set(),
      left: false,
      typed: false,
      ending: false,
      stop: () => {}
    }
    const onInput = (_e: unknown, input: Electron.InputEvent): void => {
      if (AT_WORK.includes(input.type)) made.touchedAt = Date.now()
    }
    const birth = (): Promise<unknown> =>
      inTime((async () => wc.mainFrame.executeJavaScript('performance.timeOrigin'))(), 2000, null)
    let born = birth()
    // The top page became another document: the one that was filled is gone with its frames.
    const onMoved = (): void => {
      born = birth()
      made.left = true
      made.typed = false
      const n = ++made.look
      const looking = lookAfter(made, n).finally(() => {
        if (made.look === n) made.looking = null
      })
      made.looking = looking
    }
    // Chromium keeps a page's fields with its place in the history. One document can have
    // several: its own in-page steps, and those of the frames in it.
    const onStep = (): void => {
      if (!made.left) made.places.add(wc.navigationHistory.getActiveIndex())
    }
    const onFrame = (_e: unknown, _u: string, _c: number, _s: string, main: boolean): void => {
      if (!main) onStep()
    }
    const onGone = (): void => endHold(made)
    // The browser's own "cannot be reached" page is another document too, but not a did-navigate.
    const onFailed = (_e: unknown, code: number, _d: string, _u: string, main: boolean): void => {
      if (!main || code === -3) return
      void (async () => {
        await wait(200)
        if (wc.isDestroyed()) return
        const was = await born
        const now = await birth()
        if (was !== null && now !== null && was !== now) onMoved()
      })()
    }
    const poll = setInterval(() => void sweep(made), 500)
    made.stop = () => {
      clearInterval(poll)
      if (wc.isDestroyed()) return
      wc.removeListener('input-event', onInput)
      wc.removeListener('did-navigate', onMoved)
      wc.removeListener('did-fail-load', onFailed)
      wc.removeListener('did-navigate-in-page', onStep)
      wc.removeListener('did-frame-navigate', onFrame)
      wc.removeListener('destroyed', onGone)
    }
    wc.on('input-event', onInput)
    wc.on('did-navigate', onMoved)
    wc.on('did-fail-load', onFailed)
    wc.on('did-navigate-in-page', onStep)
    wc.on('did-frame-navigate', onFrame)
    wc.once('destroyed', onGone)
    h = made
    holdPage(base, h)
  }
  // A look still under way judged a page without this password in it.
  h.look++
  h.looking = null
  h.left = false
  h.places.add(wc.navigationHistory.getActiveIndex())
  h.touchedAt = Date.now()
  for (const f of known) h.known.add(f)
  h.hashes.add(sha(login.username))
  if (withPassword) {
    h.given.set(login.id, { ...login })
    h.hashes.add(sha(login.password))
  }
}

/** What each frame says now; null for one that does not answer. */
async function pageTexts(wc: WebContents, ms: number): Promise<(PageText | null)[]> {
  if (wc.isDestroyed()) return []
  const all = await Promise.all(
    wc.mainFrame.framesInSubtree.map(async (f) => {
      const said = await inTime<unknown>(
        (async () => f.executeJavaScript(PAGE_TEXT_JS))(),
        ms,
        null
      )
      if (said) return said as PageText
      return wc.isDestroyed() || f.isDestroyed() || f.detached ? undefined : null
    })
  )
  return all.filter((t) => t !== undefined)
}

async function knownBefore(wc: WebContents, password: string): Promise<string[]> {
  const texts = await pageTexts(wc, 1000)
  return texts.flatMap((t) => (t ? formsIn(t.text, password) : []))
}

/** Some frame of the page says the password: plain, encoded or backwards. Not answering counts. */
async function repeats(h: HandHold): Promise<boolean> {
  if (!h.given.size) return false
  const texts = await pageTexts(h.wc, 3000)
  return texts.some(
    (t) => !t || [...h.given.values()].some((l) => saysAgain(t, l.password, h.known))
  )
}

/** The next page: let go once it has loaded and does not repeat the password; else it is held as well. */
async function lookAfter(h: HandHold, n: number): Promise<void> {
  const { wc } = h
  // A newer page (also the filled one, gone back to) calls this off, up to the very end.
  const stale = (): boolean => h.look !== n || h.ending || wc.isDestroyed()
  for (const until = Date.now() + 15_000; !stale() && Date.now() < until;) {
    await wait(100)
    if (stale() || !wc.isLoadingMainFrame()) break
  }
  if (stale()) return
  const bad = await repeats(h)
  if (stale()) return
  if (bad) return void h.places.add(wc.navigationHistory.getActiveIndex())
  await wait(150)
  await inTime(sweep(h), 3000, undefined)
  // Refused while the browser is on its way to one of them: wait where that goes.
  while (!stale() && !forgetPlaces(h)) await wait(200)
  if (!stale()) endHold(h)
}

/**
 * Take the filled page out of the history: going back to it would put the name, and a password
 * that was shown ("Show password" makes it a text field), into its fields again. False: not now.
 */
function forgetPlaces(h: HandHold): boolean {
  const past = h.wc.navigationHistory
  // Wherever else the browser kept the password with a page.
  past.getAllEntries().forEach((e, i) => {
    if ([...h.given.values()].some((l) => stateHolds(e.pageState, l.password))) h.places.add(i)
  })
  for (const i of [...h.places].sort((a, b) => b - a)) {
    // The page on screen now took that place over: it has been looked at.
    if (i < past.length() && i !== past.getActiveIndex() && !past.removeEntryAtIndex(i))
      return false
    h.places.delete(i)
  }
  return true
}

/** At once: nothing may come between the last look and letting go. */
function endHold(h: HandHold): void {
  if (h.ending) return
  h.ending = true
  h.stop()
  dropRecordedSince(h.base, h.since)
  letGo(h.base, h)
  if (!h.given.size) return
  const origins = [...new Set([...h.given.values()].flatMap((l) => l.origins))]
  const cache = (): void =>
    void h.session.clearData({ dataTypes: ['cache'], origins }).catch(() => {})
  cache()
  setTimeout(cache, 4000).unref?.()
  for (const login of h.given.values())
    deps?.checkDisk(
      {
        storageRoots: () => (h.session.storagePath ? [h.session.storagePath] : []),
        flushStorage: async () => h.session.flushStorageData()
      },
      login,
      h.origin,
      h.paneId
    )
}

/** An agent wants this chat's browser: each page the person left alone is emptied, loaded fresh, let go. */
const settling = new Map<string, Promise<void>>()
function settle(base: string): Promise<void> {
  const running = settling.get(base)
  if (running) return running
  const work = (async () => {
    // One after the other: each closes the chat's browser while it loads.
    for (const h of holdsOf(base)) await settleOne(h).catch(() => {})
  })().finally(() => settling.delete(base))
  settling.set(base, work)
  return work
}

async function settleOne(h: HandHold): Promise<void> {
  const held = (): boolean => !!heldPages.get(h.base)?.has(h)
  /** The next page has been looked at (or never came). */
  const looked = async (): Promise<void> => {
    for (const until = Date.now() + 20_000; held() && Date.now() < until; await wait(50))
      if (!h.looking && !h.ending) return
  }
  await looked()
  // A closed tab's page stays loaded for a while, hidden: nobody is coming back to it.
  const tabs = chatTabs(h.base)
  const closed = tabs.length > 0 && !tabs.some((t) => t.id === h.paneId)
  if (!held() || filling.has(h.paneId)) return
  // Never over something the person wrote here: they go on themselves first.
  if (!closed && (h.typed || Date.now() - h.touchedAt < LEFT_MS)) return
  if (!h.wc.isDestroyed())
    for (const frame of h.wc.mainFrame.framesInSubtree)
      if (frame.origin === h.origin)
        await inTime(frame.executeJavaScript(scrubJs([...h.hashes])), 2000, 0)
  // A new document ends the hold by itself, unless it repeats the password.
  if (!closed && (await loadFresh(h.paneId, h.wc))) await looked()
  // It would not leave (nothing came, or nobody answered), or says the password again: an empty page.
  if (held() && !h.wc.isDestroyed() && (await loadFresh(h.paneId, h.wc, 'about:blank')))
    await looked()
  // A page that hangs even then goes with its process; the app loads it again, and that is looked at.
  if (held() && !h.wc.isDestroyed()) h.wc.forcefullyCrashRenderer()
}

export function registerLoginHand(d: Deps): void {
  deps = d
  holdHooks.settle = settle
  holdHooks.computerUsed = () => {
    computerAt = Date.now()
    hide()
  }
  // At once, not at the next look: the agent's tool runs right after this.
  onAgentTool((paneId) => {
    if (cur && basePaneOf(cur.paneId) === basePaneOf(paneId)) hide()
  })
  setNativeRefusedRegion(onScreen)
  ipcMain.on('logins:field', onField)
  ipcMain.on('logins:pressed', (e) => {
    if (cur?.wc !== e.sender || !cur.open) return
    cur.open = false
    void refresh()
  })
  ipcMain.on('logins:answer', (e, a: Answer) => {
    const w = typeof a?.id === 'string' ? waiting.get(a.id) : undefined
    if (w && e.senderFrame === w.frame) w.done(a)
  })
  ipcMain.on('logins:typed', (e) => {
    for (const all of heldPages.values())
      for (const h of all as Set<HandHold>) if (h.wc === e.sender) h.typed = true
  })
  ipcMain.on('login-offer:do', onDo)
  ipcMain.on('login-offer:ready', (e) => {
    if (e.sender !== overlay?.webContents) return
    overlayReady = true
    void refresh()
  })
  ipcMain.on('login-offer:size', (e, m: { nonce?: unknown; height?: unknown }) => {
    if (e.sender !== overlay?.webContents || m?.nonce !== shown?.nonce) return
    if (typeof m.height !== 'number' || !Number.isFinite(m.height)) return
    const h = Math.max(60, Math.min(420, Math.ceil(m.height)))
    if (h === listHeight) return
    listHeight = h
    void refresh()
  })
}
