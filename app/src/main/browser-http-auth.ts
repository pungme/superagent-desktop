import { ipcMain, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { addressKey } from '../shared/bare-address'
import { httpPrompt, PROMPT_LIMITS, promptBox, PromptBudget, type HttpPrompt } from '../shared/http-auth'
import {
  closeAddress,
  closedBy,
  closeSite,
  forgetHttpSecret,
  holdAuth,
  holdEverywhere,
  originOf,
  releaseAuth,
  releaseEverywhere,
  rememberHttpSecret,
  showAddress
} from './http-auth-guard'
import { onPageRequest } from './page-requests'
import { POPUP_BAR } from './popup-window'
import { basePaneOf, computerActing } from './login-hold'
import {
  giveKeyboard,
  keyboardKept,
  leftByShortcut,
  passKeyboard,
  questionAnswered,
  restoreKeyboard,
  watchPlace
} from './keyboard-owner'
import { APP_PLACE, NOBODY, nobodyBut } from './pane-key-guard'
import { paneForOffer } from './browser'
import { dropRecordedSince } from './automation'
import { takeTypedLogin } from './typed-login'

type Answer = (username?: string, password?: string) => void
interface Question {
  info: HttpPrompt
  /** The site named beside the question: the one that asks; for a proxy, which is no website, the page's ('' for none). */
  site: string
  /** Which question this is, for the window; the nonce stays with the question's own page. */
  n: number
  /** The load under way asks it itself: it cannot arrive before the answer, so a page that does is an earlier one. */
  own: boolean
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
  /** The question on screen, or next to come on it. */
  question(): Question | undefined
  /** What the person sees of it, and types in: the question over it, or the page. */
  place(): string
  /** Shut agents out of this page. `address`: also when somebody comes back to where it is now. */
  close(address: boolean, by: string): void
  /** A page on its way here is not a clean start any more. `page`: the page that is here used the sign-in too. */
  taint(page: boolean): void
  /** The site whose sign-in shut agents out of this page ('' for a proxy); null while they are not. */
  closedBy(): string | null
  /** Where the page is or is going. */
  goingTo(): string
  /** Where the page is, is going, and the frames in it. */
  isAt(origin: string): boolean
  /** The browser forgot its sign-ins: the next question is not a wrong password. */
  stale(): void
  /** A load of the pane ended without a page: what closed since `at`, and used no sign-in itself, opens again. */
  undo(at: number): void
  /** This address may be shown to agents, and this page may not. */
  leaves(url: string): boolean
  /** The page is thrown away: all that is kept for it goes now, not when the browser says it went. */
  gone(): void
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
 * A closed page is never opened to agents again, wherever it goes: its history, window.name and whatever else
 * it carries along can have the password. So when Superagent itself is asked for an address agents may see
 * (the address bar, browser_navigate), browser.ts opens it in a new page and throws this one away.
 */
export function leavesClosedPage(wc: WebContents, url: string): boolean {
  return byContents.get(wc.id)?.entry.leaves(url) ?? false
}
/** Called right before such a page is closed. A site it was told not to ask again for still waits. */
export function dropPage(wc: WebContents): void {
  const at = byContents.get(wc.id)
  if (!at) return
  const budget = budgets.get(at.paneId)
  at.entry.gone()
  if (budget) budgets.set(at.paneId, budget)
}
/**
 * Agents are shut out of this very page now (a whole chat's hold is http-auth-guard.ts), by a sign-in to
 * this site ('' for a proxy). Null: they are not.
 */
export function pageClosedBy(wc: WebContents): string | null {
  return byContents.get(wc.id)?.entry.closedBy() ?? null
}
/** Because of this very page: signed in to, come from there, or waiting for the person to. */
export function shutsAgentsOut(wc: WebContents): boolean {
  const entry = byContents.get(wc.id)?.entry
  return !!entry && (entry.closedBy() !== null || entry.waiting() > 0)
}
/**
 * The person is asked for a sign-in now, and by which site. The one source for every place that names a site while
 * the question is on screen: where the page is or is going is the page's to choose, and would vouch for another (K1).
 */
export const askedBy = (wc: WebContents): { site: string; n: number } | null => {
  const q = byContents.get(wc.id)?.entry.question()
  return q ? { site: q.site, n: q.n } : null
}
/** A pop-up's page and a question over a page, as places the keyboard can be in (keyboard-owner.ts). */
export const popupPlace = (wc: WebContents): string => `popup:${wc.id}`
const questionPlace = (id: number): string => `http-auth:${id}`
/** A pop-up came to the front: what is typed is for its page, or for the question over it, never for the page below. */
export function focusPopup(window: BrowserWindow, page: WebContents): void {
  // Half a password was typed here: the window coming back is no click of the person in its page.
  if (keyboardKept(window)) return restoreKeyboard(window)
  focusPage(window, page, popupPlace(page))
}
/** The person did something that puts the keyboard in this page: in the question over it, if there is one (N1). */
export function focusPage(window: BrowserWindow, page: WebContents, place: string): void {
  giveKeyboard(window, byContents.get(page.id)?.entry.place() ?? place)
}
/** Where such a page is going, before there is a page of it to name; '' for one that shuts nobody out. */
export function shutAddress(wc: WebContents): string {
  return shutsAgentsOut(wc) ? byContents.get(wc.id)!.entry.goingTo() : ''
}
function closePane(paneId: string, address: boolean, by: string): void {
  for (const e of panes.get(paneId) ?? []) e.close(address, by)
}

/** The site of the page that is here. Not `getURL()`: that can name a load still on its way, over another page. */
const siteHere = (wc: WebContents): string | null => {
  try {
    return originOf(wc.mainFrame.url)
  } catch {
    return null
  }
}
/** Who asks: what is typed for one is for no other. */
const asker = (i: { proxy: boolean; origin: string }): string => `${i.proxy ? 'proxy ' : ''}${i.origin}`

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
  /** Stops listening to requests (page-requests.ts: others listen too). */
  off: () => void
}
const lives = new Map<Session, Live>()
let signIns = 0
/** The site to name for a request a live sign-in answers: a proxy's is no website. */
const liveSite = (ses: Session, url: string): string => {
  const origin = originOf(url)
  return origin && lives.get(ses)?.origins.has(origin) ? origin : ''
}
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
  const page = d.resourceType !== 'mainFrame'
  at.entry.taint(page)
  if (page) for (const e of panes.get(at.paneId) ?? []) e.taint(true)
  closePane(at.paneId, page, liveSite(ses, d.url))
}
function goLive(ses: Session, origin: string): void {
  let live = lives.get(ses)
  if (!live) {
    lives.set(ses, (live = { origins: new Map(), token: {}, off: onPageRequest(ses, (d) => seen(ses, d)) }))
    // One that left before the sign-in can still come back with it.
    ses.webRequest.onResponseStarted((d) => seen(ses, d))
  }
  live.origins.set(origin, ++signIns)
  // Pages of that site open elsewhere can be told the password by the one that signed in.
  for (const { entry, paneId } of byContents.values())
    if (entry.wc.session === ses && (origin === PROXY || entry.isAt(origin)))
      closePane(paneId, true, origin === PROXY ? '' : origin)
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
  live.off()
  ses.webRequest.onResponseStarted(null)
}

const endings = new Map<Session, Set<Promise<void>>>()
/**
 * The browser is told to forget a left page's sign-in, which takes a moment. This waits until nothing of that is under
 * way in this browser session any more, also what began meanwhile. It does NOT say that all was forgotten: an ending
 * is also over when the clearing failed, or when somebody signed in anew. The sites then stay closed to agents (`lives`).
 */
export async function signInsForgotten(ses: Session): Promise<void> {
  for (let on = endings.get(ses); on?.size; on = endings.get(ses)) await Promise.all(on)
}

let registered = false
let asked = 0
const STOPPED_MS = 300

/**
 * Each page (including windows a page opens) owns its callbacks and isolated prompt. `twin`: the
 * phone-sized copy beside a pane; it never asks, the pane does.
 */
export function watchHttpAuth(
  wc: WebContents,
  paneId: string,
  window: BrowserWindow,
  kind: 'pane' | 'popup' | 'twin' = 'pane',
  initialUrl?: string,
  /** This page was shut to agents, or opened to them again; or the question on screen came, went or is another. */
  changed: () => void = () => {},
  /** It starts closed, by a sign-in to this site: a tab a closed page opened, one that slept, a copy of a closed page. */
  closed: string | null = null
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
  /**
   * Agents are shut out of the page itself, for as long as it lives (leavesClosedPage): only a load that never
   * became a page is undone. A window of a closed page starts closed.
   */
  let by = closed ?? (kind !== 'popup' ? null : ([...entries].map((e) => e.closedBy()).find((x) => x !== null) ?? null))
  let shutAt = by === null ? 0 : Date.now()
  /** The page itself asked for something a sign-in answers. */
  let used = false
  /**
   * The load under way. `before`: how the page was, for a load that never becomes a page; null once the page
   * itself used a sign-in meanwhile.
   */
  let nav: { at: number; before: { by: string | null; top: string } | null } | null = null
  const token = {},
    queue: Question[] = [],
    attempts = new Map<string, number>(),
    /** Challenges answered with a password since this page began; true: the browser forgot it since. */
    signed = new Map<string, boolean>()
  let signedAny = false
  const shutNow = (): string => `${by}|${queue[0]?.n ?? ''}`
  let said = shutNow()
  /** Whatever says so (a request, a redirect, a load, another page): it closes, and where it is does too. */
  const shut = (site: string, ...at: string[]): void => {
    if (by === null) {
      by = site
      shutAt = Date.now()
    }
    for (const url of at) if (/^https?:/i.test(url)) closeAddress(paneId, url, by)
  }
  const sync = (): void => {
    if (said !== shutNow()) {
      said = shutNow()
      // After what is under way here is finished.
      setImmediate(() => {
        if (!stopped && !wc.isDestroyed()) changed()
      })
    }
    if (queue.length || by !== null) {
      if (!since) since = Date.now()
      return holdAuth(
        paneId,
        token,
        queue.length ? 'asking' : 'closed',
        // Never where a closed page went: it can have the password as a host name.
        by ?? queue[0].info.origin
      )
    }
    if (since) dropRecordedSince(basePaneOf(paneId), since)
    since = 0
    releaseAuth(paneId, token)
  }
  /** The page below, and in a pop-up its bar too: nothing is typed there. */
  const below = popup ? popupPlace(wc) : paneId
  const question = questionPlace(wcId)
  /** While the question on screen is taken away under the person's fingers, nobody has the keyboard. */
  let left = NOBODY
  /** The person signed in to this site and its page is not here yet. */
  let signedTo: string | null = null
  const takeKeyboard = (): void =>
    passKeyboard(window, [below, NOBODY, left, ...(popup ? [APP_PLACE] : [])], question)
  /**
   * `to`: only after the person's own answer. The page below can take the question down whenever it likes, in the
   * middle of a password for another site: then the rest is for nobody, neither the page nor the chat (F1b).
   */
  const removeView = (to: string = left): void => {
    if (!view) return
    passKeyboard(window, [question], to)
    active.delete(view.webContents.id)
    if (attached && !window.isDestroyed()) window.contentView.removeChildView(view)
    attached = false
    if (!view.webContents.isDestroyed()) view.webContents.close()
    view = null
    ready = false
  }
  const clear = (): void => {
    const old = queue.splice(0)
    signedTo = null
    removeView()
    if (poll) clearInterval(poll)
    poll = null
    for (const q of old) callAll(q.callbacks)
    sync()
  }
  /** On its way to another site, or there: a question of the one before must not lie over it (K2). */
  const clearFor = (url: string, arrived = false): void => {
    const site = originOf(url)
    if (queue.some((q) => q.site !== site && !(arrived && q.own))) clear()
  }
  /** The page that signed in is gone: its password, and the browser's own copy of it, go too. */
  const retire = (): void => {
    forgetHttpSecret(token)
    signed.clear()
    if (signedAny) {
      const on = endings.get(ses) ?? new Set()
      endings.set(ses, on)
      const end: Promise<void> = endLive(ses)
        .catch(() => undefined) // Not known to be cleared: its sites stay closed.
        .finally(() => {
          on.delete(end)
          if (!on.size && endings.get(ses) === on) endings.delete(ses)
        })
      on.add(end)
    }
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
      const others = queue.filter((x) => x.info.origin !== q.info.origin)
      queue.splice(0, queue.length, ...others)
      removeView(below)
      questionAnswered(left)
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
    // The page below can still be the one before, which sent the person here.
    const here = !!q.site && siteHere(wc) === q.site
    signedTo = here ? null : q.site || null
    // Not for whoever asks next either: only this site, asking again (R1).
    removeView(here ? below : left)
    questionAnswered(left)
    attempts.set(q.info.key, q.attempts + 1)
    rememberHttpSecret(paneId, token, q.info.key, d.username, d.password)
    signed.set(q.info.key, false)
    signedAny = true
    // Everything is shut before the password leaves, so no answer to it can be seen first.
    if (!q.info.proxy) closeSite(paneId, q.info.origin)
    const site = q.info.proxy ? '' : q.info.origin
    for (const e of entries) e.close(false, site)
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
      if (attached && view) {
        // By the person's own shortcut the app has the keyboard, else nobody (R2). No page can take itself off screen.
        passKeyboard(window, [question], leftByShortcut(window) && !computerActing() ? APP_PLACE : left)
        window.contentView.removeChildView(view)
      }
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
      left = nobodyBut(asker(q.info))
      watchPlace(window, question, v.webContents, left)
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
        restoreKeyboard(window)
      })
      void v.webContents.loadURL(PAGE).catch(() => clear())
    }
    // In a pop-up: below the bar that names the site (popup-window.ts).
    const over = popup ? { x: 0, y: POPUP_BAR, width: bounds.width, height: Math.max(0, bounds.height - POPUP_BAR) } : bounds
    view.setBounds(promptBox(over, window.getContentBounds().height, popup ? POPUP_BAR : 0))
    const children = window.contentView.children
    if (!attached || children.indexOf(view) < (pane ? children.indexOf(pane.view) : 0))
      window.contentView.addChildView(view)
    attached = true
    // At once, before it can be read: from here on the page below is out of sight. And at every look, should the
    // page have got it back.
    takeKeyboard()
  }
  const entry: Entry = {
    wc,
    refresh,
    clear,
    waiting: () => queue.length,
    question: () => queue[0],
    place: () => (attached ? question : below),
    close: (address, site) => {
      if (stopped) return
      shut(site, ...(address && !wc.isDestroyed() ? [wc.getURL()] : []))
      sync()
    },
    taint: (page) => {
      used = true
      if (nav && page) nav.before = null
    },
    closedBy: () => by,
    goingTo: () => (/^https?:/i.test(top) ? top : ''),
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
    undo: (at) => {
      if (stopped || wc.isDestroyed() || by === null || shutAt < at || used || nav || usesLive()) return
      by = null
      sync()
    },
    leaves: (url) => by !== null && shutBy(url) === null,
    gone: () => {
      if (stopped) return
      stopped = true
      by = null
      clear()
      entries.delete(entry)
      byContents.delete(wcId)
      retire()
      if (entries.size || panes.get(paneId) !== entries) return
      panes.delete(paneId)
      budgets.delete(paneId)
    }
  }
  entries.add(entry)
  byContents.set(wcId, { entry, paneId })
  if (by !== null) sync()

  wc.on('did-redirect-navigation', (_event, url, _inPlace, main) => {
    if (!main) return
    clearFor(url)
    top = url
    const site = shutBy(url)
    if (site !== null || by !== null) shut(site ?? by!, url)
    sync()
  })
  wc.on('login', (event, request, auth, callback) => {
    event.preventDefault()
    // Typed in the address bar: the person has answered already (typed-login.ts).
    const typed = kind === 'twin' ? null : takeTypedLogin(wc, request.url, auth.isProxy)
    if (typed) return callAll([callback], typed.name, typed.password)
    const page = top || wc.getURL()
    const info = kind === 'twin' ? null : httpPrompt(request.url, page, auth)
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
    const own = !!nav && addressKey(request.url) === addressKey(top)
    if (same) {
      same.own ||= own
      if (same.callbacks.length >= PROMPT_LIMITS.callbacks) return callAll([callback])
      same.callbacks.push(callback)
      return
    }
    const waiting = [...entries].reduce((n, e) => n + e.waiting(), 0)
    if (waiting >= PROMPT_LIMITS.waiting || !budget.ask(info.origin, Date.now()))
      return callAll([callback])
    const site = info.proxy ? (originOf(page) ?? '') : info.origin
    queue.push({ info, site, own, n: ++asked, callbacks: [callback], nonce: randomUUID(), attempts: tried, ended: !!before })
    sync()
    refresh()
    poll ??= setInterval(refresh, 100)
  })
  /** What closes this address, from an earlier sign-in or one that is alive; null: nothing. */
  const shutBy = (url: string): string | null =>
    closedBy(paneId, url) ?? (isLive(ses, url) ? liveSite(ses, url) : null)
  /** Where the page is, or something in it, is what a sign-in that is alive answers. */
  const usesLive = (): boolean => {
    const live = lives.get(ses)
    return (
      shutBy(top) !== null ||
      shutBy(wc.getURL()) !== null ||
      (!!live && [...live.origins.keys()].some((o) => o === PROXY || entry.isAt(o)))
    )
  }
  wc.on('did-start-navigation', (_event, url, inPlace, main) => {
    if (!main || inPlace) return
    clear()
    attempts.clear()
    nav = { at: Date.now(), before: nav ? nav.before : { by, top } }
    top = url
    // Before it arrives, and if it never does: the browser already names the address, and so would an error page.
    const site = shutBy(url)
    if (site !== null || by !== null) shut(site ?? by!, url)
    sync()
  })
  const arrived = (url: string): void => {
    if (by !== null) shut(by, url)
    else showAddress(paneId, url)
  }
  wc.on('did-navigate', (_event, url) => {
    // The site they signed in to is here: what they type now is for it.
    if (signedTo && signedTo === originOf(url) && (popup || paneForOffer(paneId)?.visible))
      passKeyboard(window, [left], below)
    signedTo = null
    clearFor(url, true)
    const site = shutBy(url)
    if (site !== null) shut(site)
    // An earlier page can say so after the next load began: that load goes on, and this page is the one before it.
    // Its `by` is what holds now, never less: whatever else this could be opens nothing to agents.
    if (nav && addressKey(url) !== addressKey(top)) nav.before = nav.before && { by, top: url }
    else {
      nav = null
      top = url
    }
    arrived(url)
    sync()
  })
  wc.on('did-navigate-in-page', (_event, url, main) => {
    if (main) arrived(url)
  })
  // An error page took the place of the page: that is where the tab is now. -3 is a load given up for another.
  wc.on('did-fail-load', (_event, code, _text, url, main) => {
    if (!main || code === -3) return
    if (by !== null) shut(by, url)
    if (nav) nav.before = null
  })
  // Over without a page: a download, an empty answer, or stopped. The page before it is still there.
  const ended = (load: NonNullable<typeof nav>): void => {
    if (nav !== load || stopped || wc.isDestroyed() || wc.isLoadingMainFrame()) return
    const { before, at } = load
    nav = null
    if (!before) return
    clear()
    top = before.top
    if (usesLive()) return
    by = before.by
    if (by === null) {
      retire()
      // Its windows and the phone-sized copy were shut with it.
      for (const e of entries) if (e !== entry) e.undo(at)
    }
    sync()
  }
  // Not at once: a page can say it stopped just after the next load began.
  wc.on('did-stop-loading', () => {
    const load = nav
    if (load) setTimeout(() => ended(load), STOPPED_MS)
  })
  wc.on('devtools-opened', clear)
  wc.on('render-process-gone', clear)
  wc.once('destroyed', entry.gone)
}
