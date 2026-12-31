import { ipcMain, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { httpPrompt, PROMPT_LIMITS, promptBox, PromptBudget, type HttpPrompt } from '../shared/http-auth'
import {
  closeAddress,
  closeSite,
  forgetHttpSecret,
  holdAuth,
  holdEverywhere,
  isClosedAddress,
  originOf,
  releaseAuth,
  releaseEverywhere,
  rememberHttpSecret
} from './http-auth-guard'
import { basePaneOf, computerActing } from './login-hold'
import { watchPlace } from './keyboard-owner'
import { paneForOffer } from './browser'
import { dropRecordedSince } from './automation'
import { takeTypedLogin } from './typed-login'
import { bareAddress } from '../shared/bare-address'

type Answer = (username?: string, password?: string) => void
interface Question {
  info: HttpPrompt
  callbacks: Answer[]
  nonce: string
  attempts: number
  /** Leaving another signed-in page ended this sign-in too: Chromium can only forget all of them. */
  ended: boolean
}
const PAGE =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Browser sign-in</title><body></body>`
  )
const active = new Map<number, (raw: unknown) => void>()

/** One page we look after: a pane, a window its page opened, or the phone-sized twin beside it. */
interface Entry {
  wc: WebContents
  refresh(): void
  /** Drop the questions; every request behind them gets its answer. */
  clear(): void
  waiting(): number
  /** Shut agents out of this page. `address`: also when somebody comes back to where it is now. */
  close(address: boolean): void
  /** A page on its way here is not a clean start any more. */
  taint(): void
  /** Agents are shut out of this page. */
  closed(): boolean
  /** Where the page is, is going, and the frames in it. */
  isAt(origin: string): boolean
  /** The browser forgot its sign-ins: the next question is not a wrong password. */
  stale(): void
  /** Superagent itself (address bar, an agent's browser_navigate) is about to load this address. */
  expect(url: string): void
}
const panes = new Map<string, Set<Entry>>()
const byContents = new Map<number, { entry: Entry; paneId: string }>()
const budgets = new Map<string, PromptBudget>()

export function refreshHttpAuth(id: string): void {
  for (const p of panes.get(id) ?? []) p.refresh()
}
export function cancelHttpAuth(id: string): void {
  for (const p of panes.get(id) ?? []) p.clear()
}
/** The person went somewhere or reloaded: sites may ask again. */
export function personRetriesHttpAuth(id: string): void {
  budgets.get(id)?.personRetry()
}
/**
 * Called right before Superagent loads an address itself. Only such a load can take a page out of the
 * closed state: where the signed-in page sends the browser is that page's doing, and stays closed.
 */
export function leavingFor(wc: WebContents, url: string): void {
  byContents.get(wc.id)?.entry.expect(url)
}
/** Agents are shut out of this very page now (a whole chat's hold is http-auth-guard.ts). */
export function pageClosed(wc: WebContents): boolean {
  return !!byContents.get(wc.id)?.entry.closed()
}
function closePane(paneId: string, address: boolean): void {
  for (const e of panes.get(paneId) ?? []) e.close(address)
}

const callAll = (callbacks: Answer[], ...a: [string?, string?]): void => {
  for (const cb of callbacks) {
    try {
      cb(...a)
    } catch {
      /* That request is gone; the others still need their answer. */
    }
  }
}

/**
 * Chromium keeps HTTP sign-ins for the whole browser session, which every project shares: after the
 * person signed in once, any pane gets that site's pages without a question. So while such a sign-in is
 * alive, a page of any chat that asks for something from there is closed to agents before the request
 * leaves. When the page that signed in goes, the session's sign-ins are cleared.
 */
const PROXY = '*'
interface Live {
  /** Origin (or PROXY) and which sign-in put it there. */
  origins: Map<string, number>
  token: object
}
const lives = new Map<Session, Live>()
let signIns = 0
const isLive = (ses: Session, url: string): boolean => {
  const live = lives.get(ses)
  const origin = originOf(url)
  return !!live && !!origin && (live.origins.has(origin) || live.origins.has(PROXY))
}
function seen(
  ses: Session,
  d: { url: string; webContentsId?: number; resourceType: string }
): void {
  if (!isLive(ses, d.url)) return
  const at = d.webContentsId === undefined ? undefined : byContents.get(d.webContentsId)
  // A worker's request, or a page we do not know: whose it is cannot be told.
  if (!at) return holdEverywhere(lives.get(ses)!.token)
  at.entry.taint()
  closePane(at.paneId, d.resourceType !== 'mainFrame')
}
function goLive(ses: Session, origin: string): void {
  let live = lives.get(ses)
  if (!live) {
    lives.set(ses, (live = { origins: new Map(), token: {} }))
    ses.webRequest.onBeforeRequest((d, done) => {
      seen(ses, d)
      done({})
    })
    // One that left before the sign-in can still come back with it.
    ses.webRequest.onResponseStarted((d) => seen(ses, d))
  }
  live.origins.set(origin, ++signIns)
  // Pages of that site open elsewhere can be told the password by the one that signed in.
  for (const { entry, paneId } of byContents.values())
    if (entry.wc.session === ses && (origin === PROXY || entry.isAt(origin))) closePane(paneId, true)
}
async function endLive(ses: Session): Promise<void> {
  const live = lives.get(ses)
  if (!live) return
  const ending = new Map(live.origins)
  const newer = (): boolean => [...live.origins].some(([o, n]) => ending.get(o) !== n)
  for (const { entry } of byContents.values()) if (entry.wc.session === ses) entry.stale()
  const origins = [...ending.keys()].filter((o) => o !== PROXY)
  try {
    await ses.clearAuthCache()
    // A request that was under way can put its sign-in back.
    await new Promise((r) => setTimeout(r, 1000))
    // Someone signed in again meanwhile: that sign-in's end clears these too.
    if (newer()) return
    await ses.clearAuthCache()
    if (origins.length) await ses.clearData({ dataTypes: ['cache'], origins })
  } catch {
    return // Not known to be cleared: agents stay shut out of these sites.
  }
  for (const [o, n] of ending) if (live.origins.get(o) === n) live.origins.delete(o)
  if (live.origins.size || lives.get(ses) !== live) return
  lives.delete(ses)
  releaseEverywhere(live.token)
  ses.webRequest.onBeforeRequest(null)
  ses.webRequest.onResponseStarted(null)
}

let registered = false

/**
 * Each page (including windows a page opens) owns its callbacks and isolated prompt. `twin`: the
 * phone-sized copy beside a pane; it never asks, the pane does.
 */
export function watchHttpAuth(
  wc: WebContents,
  paneId: string,
  window: BrowserWindow,
  kind: 'pane' | 'popup' | 'twin' = 'pane',
  initialUrl?: string
): void {
  const popup = kind === 'popup'
  if (!registered) {
    registered = true
    ipcMain.on('http-auth:answer', (e, raw) => {
      if (e.senderFrame !== e.sender.mainFrame) return
      active.get(e.sender.id)?.(raw)
    })
  }
  const wcId = wc.id
  const ses = wc.session
  const entries = panes.get(paneId) ?? new Set<Entry>()
  panes.set(paneId, entries)
  const budget = budgets.get(paneId) ?? new PromptBudget()
  budgets.set(paneId, budget)
  let top = initialUrl ?? wc.getURL(),
    view: WebContentsView | null = null,
    ready = false,
    attached = false
  let poll: ReturnType<typeof setInterval> | null = null
  let since = 0,
    stopped = false
  /** Agents are shut out of the page itself. A window opened by a closed page starts closed. */
  let closed = popup && [...entries].some((e) => e.closed())
  /** The load under way: did Superagent start it, and has nothing signed in been part of it. */
  let nav: { clean: boolean } | null = null
  let expected: string | null = null
  const token = {},
    queue: Question[] = [],
    attempts = new Map<string, number>(),
    /** Challenges answered with a password since this page began; true: the browser forgot it since. */
    signed = new Map<string, boolean>()
  let signedAny = false
  const sync = (): void => {
    if (queue.length || closed) {
      if (!since) since = Date.now()
      return holdAuth(
        paneId,
        token,
        queue.length ? 'asking' : 'closed',
        queue[0]?.info.origin ?? originOf(top) ?? ''
      )
    }
    if (since) dropRecordedSince(basePaneOf(paneId), since)
    since = 0
    releaseAuth(paneId, token)
  }
  const removeView = (): void => {
    if (!view) return
    active.delete(view.webContents.id)
    if (attached && !window.isDestroyed()) window.contentView.removeChildView(view)
    attached = false
    if (!view.webContents.isDestroyed()) view.webContents.close()
    view = null
    ready = false
  }
  const clear = (): void => {
    const old = queue.splice(0)
    removeView()
    if (poll) clearInterval(poll)
    poll = null
    for (const q of old) callAll(q.callbacks)
    sync()
  }
  /** The page that signed in is gone: its password, and the browser's own copy of it, go too. */
  const retire = (): void => {
    forgetHttpSecret(token)
    signed.clear()
    if (signedAny) void endLive(ses)
    signedAny = false
  }
  const answer = (raw: unknown): void => {
    const q = queue[0],
      d = raw as { nonce?: unknown; username?: unknown; password?: unknown; cancel?: unknown }
    if (!q || !ready || !attached || d?.nonce !== q.nonce || computerActing()) return
    if (d.cancel === true) {
      // The site may not ask again at once, in this challenge or another.
      budget.cancelled(q.info.origin, Date.now())
      const dropped = queue.filter((x) => x.info.origin === q.info.origin)
      const left = queue.filter((x) => x.info.origin !== q.info.origin)
      queue.splice(0, queue.length, ...left)
      removeView()
      for (const x of dropped) callAll(x.callbacks)
      sync()
      return refresh()
    }
    if (
      typeof d.username !== 'string' ||
      typeof d.password !== 'string' ||
      d.username.length > 300 ||
      d.password.length > 1000 ||
      wc.isDevToolsOpened()
    )
      return
    queue.shift()
    removeView()
    attempts.set(q.info.key, q.attempts + 1)
    rememberHttpSecret(paneId, token, q.info.key, d.username, d.password)
    signed.set(q.info.key, false)
    signedAny = true
    // Everything is shut before the password leaves, so no answer to it can be seen first.
    if (!q.info.proxy) closeSite(paneId, q.info.origin)
    if (nav) nav.clean = false
    for (const e of entries) e.close(false)
    goLive(ses, q.info.proxy ? PROXY : q.info.origin)
    callAll(q.callbacks, d.username, d.password)
    refresh()
  }
  const refresh = (): void => {
    if (stopped || wc.isDestroyed() || window.isDestroyed()) return clear()
    const q = queue[0]
    if (!q) {
      removeView()
      if (poll) clearInterval(poll)
      poll = null
      return
    }
    const pane = paneForOffer(paneId)
    // The renderer's existing overlay lock detaches its pane: never cover that overlay.
    // Background tabs and the miniature preview wait until the full tab is shown.
    const visible = popup ? window.isVisible() : !!pane?.visible
    const bounds = popup ? window.getContentBounds() : pane?.view.getBounds()
    if (!visible || !bounds || computerActing()) {
      if (attached && view) window.contentView.removeChildView(view)
      attached = false
      return
    }
    if (!view) {
      view = new WebContentsView({
        webPreferences: {
          partition: 'http-auth-prompt',
          preload: join(__dirname, '../preload/http-auth.js'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: false
        }
      })
      const v = view
      v.setBackgroundColor('#00000000')
      v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      v.webContents.on('will-navigate', (e) => e.preventDefault())
      watchPlace(window, `http-auth:${wc.id}`, v.webContents)
      active.set(v.webContents.id, answer)
      v.webContents.once('did-finish-load', () => {
        if (view !== v || queue[0] !== q) return
        ready = true
        v.webContents.send('http-auth:state', {
          nonce: q.nonce,
          origin: q.info.origin,
          proxy: q.info.proxy,
          insecure: q.info.insecure,
          retry: q.attempts > 0,
          ended: q.ended
        })
      })
      void v.webContents.loadURL(PAGE).catch(() => clear())
    }
    view.setBounds(popup ? { x: 0, y: 0, width: bounds.width, height: bounds.height } : promptBox(bounds, window.getContentBounds().height))
    const children = window.contentView.children
    if (!attached || children.indexOf(view) < (pane ? children.indexOf(pane.view) : 0))
      window.contentView.addChildView(view)
    attached = true
  }
  const entry: Entry = {
    wc,
    refresh,
    clear,
    waiting: () => queue.length,
    close: (address) => {
      if (stopped) return
      if (address && !wc.isDestroyed()) closeAddress(paneId, wc.getURL())
      closed = true
      sync()
    },
    taint: () => {
      if (nav) nav.clean = false
    },
    closed: () => closed,
    isAt: (origin) => {
      if (stopped || wc.isDestroyed()) return false
      if (originOf(top) === origin || originOf(wc.getURL()) === origin) return true
      try {
        return wc.mainFrame.framesInSubtree.some((f) => originOf(f.url) === origin)
      } catch {
        return true // A frame went while we looked: taken for one of that site.
      }
    },
    stale: () => {
      for (const key of signed.keys()) signed.set(key, true)
    },
    expect: (url) => {
      expected = hrefOf(bareAddress(url))
    }
  }
  entries.add(entry)
  byContents.set(wcId, { entry, paneId })
  if (closed) sync()

  wc.on('did-redirect-navigation', (_event, url, _inPlace, main) => {
    if (!main) return
    top = url
    if (nav && (isClosedAddress(paneId, url) || isLive(ses, url))) nav.clean = false
  })
  wc.on('login', (event, request, auth, callback) => {
    event.preventDefault()
    // Typed in the address bar: the person has answered already (typed-login.ts).
    const typed = kind === 'twin' ? null : takeTypedLogin(wc, request.url, auth.isProxy)
    if (typed) return callAll([callback], typed.name, typed.password)
    const info = kind === 'twin' ? null : httpPrompt(request.url, top || wc.getURL(), auth)
    if (!info) return callAll([callback])
    const before = signed.get(info.key)
    if (before !== undefined) {
      // Asked again after an answer: it was refused (or the browser forgot it), so it goes.
      signed.delete(info.key)
      forgetHttpSecret(token, info.key)
      if (before) attempts.delete(info.key)
    }
    const tried = attempts.get(info.key) ?? 0
    if (stopped || wc.isDevToolsOpened() || tried >= PROMPT_LIMITS.attempts)
      return callAll([callback])
    const same = queue.find((q) => q.info.key === info.key)
    if (same) {
      if (same.callbacks.length >= PROMPT_LIMITS.callbacks) return callAll([callback])
      same.callbacks.push(callback)
      return
    }
    const waiting = [...entries].reduce((n, e) => n + e.waiting(), 0)
    if (waiting >= PROMPT_LIMITS.waiting || !budget.ask(info.origin, Date.now()))
      return callAll([callback])
    queue.push({ info, callbacks: [callback], nonce: randomUUID(), attempts: tried, ended: !!before })
    sync()
    refresh()
    poll ??= setInterval(refresh, 100)
  })
  wc.on('did-start-navigation', (_event, url, inPlace, main) => {
    if (!main || inPlace) return
    clear()
    attempts.clear()
    const ours = expected !== null && expected === hrefOf(url)
    expected = null
    const shut = isClosedAddress(paneId, url) || isLive(ses, url)
    nav = { clean: ours && !shut }
    top = url
    // Before it arrives, and if it never does: the browser already names the address, and so would an error page.
    if (shut) closed = true
    sync()
  })
  wc.on('did-navigate', (_event, url) => {
    const clean = !!nav?.clean
    nav = null
    top = url
    if (isClosedAddress(paneId, url) || isLive(ses, url)) closed = true
    else if (clean) {
      closed = false
      retire()
    }
    if (closed) closeAddress(paneId, url)
    sync()
  })
  wc.on('did-navigate-in-page', (_event, url, main) => {
    if (main && closed) closeAddress(paneId, url)
  })
  wc.on('devtools-opened', clear)
  wc.on('render-process-gone', clear)
  wc.once('destroyed', () => {
    stopped = true
    closed = false
    clear()
    entries.delete(entry)
    byContents.delete(wcId)
    retire()
    if (entries.size || panes.get(paneId) !== entries) return
    panes.delete(paneId)
    budgets.delete(paneId)
  })
}

const hrefOf = (url: string): string => {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}
