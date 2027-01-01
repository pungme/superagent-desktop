import { BrowserWindow, session, WebContentsView, type Session, type WebContents } from 'electron'
import { existsSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { toWindowPixels, withoutStealingFocus, type BrowserBounds } from './browser'
import { hasKeyboard, watchPlace } from './keyboard-owner'
import { raiseOverlays } from './overlay-stack'
import { clampToContent } from './pane-guard'
import { disown, takeOut } from './user-app-lock'
import { pickForPage } from './user-app-pick'
import { AppKeeper } from './user-app-keep'
import { addAside, type Aside, dataRev, joinChanges, wellFormed, type PhoneChange } from './companion/apps-core'
import type { WireAppSaved } from '../shared/companion-protocol'
import { callHelper, exampleOf, strictPage } from './user-app-mac'
import { teller } from './user-app-tell'
import { APP_LIMITS, APP_SCHEME } from '../shared/user-apps'
import { APP_FILE, type MacAnswer } from '../shared/user-app-mac'
import {
  appHeaders,
  appPaths,
  applyData,
  listSource,
  readAppFile,
  STYLE_ADDRESSES,
  styleAddresses,
  readData,
  writeData,
  type AppData,
  type AppPaths
} from './user-app-files'

/**
 * Where an app made in Superagent runs. The page was written by an agent, so it is treated as a
 * stranger's:
 *
 * - its own process and its own in-memory session, one per app; `sa-app://` is answered only in
 *   that session and only for that app, so neither another app nor a web page can load it;
 * - no network: the policy in user-app-files.ts, every request that is not its own file cancelled,
 *   and a proxy that leads nowhere for what neither of those sees. What none of the three stops is
 *   taken out of the page: `dns-prefetch` (webPreferences) and WebRTC (user-app-lock.ts), as a
 *   name that is only looked up already carries data out (e2e/user-apps-names.spec.ts);
 * - no permission, window, download, dialog, native suggestions or developer tools (user-app-lock.ts);
 *   it cannot leave its own address;
 * - it talks to main only on its own view's channel (`wc.ipc`). Which app is speaking is known
 *   from the view that main made, never from anything the page says.
 */
interface Live {
  id: string
  view: WebContentsView
  window: BrowserWindow
  shown: boolean
  usedAt: number
  stale: boolean
  /** The person's last real press in it. */
  pressedAt: number
  watcher: FSWatcher | null
  reload?: ReturnType<typeof setTimeout>
  beside?: ReturnType<typeof teller>
}
const live = new Map<string, Live>()

/* ---------- what each app keeps, in memory while it is open ---------- */

let rootDir = ''
export function setUserAppsRoot(dir: string): void {
  rootDir = dir
}
const paths = (id: string): AppPaths => appPaths(rootDir, id)
export const appFiles = (id: string): string => paths(id).files

let tellUnsaved: () => void = () => undefined
/** Called when an app's entries could not be saved, and when they were after all. */
export function onAppUnsaved(cb: () => void): void {
  tellUnsaved = cb
}
let tellSaved: (id: string) => void = () => undefined
/** Called when an open app's entries are on disk: what it holds may have changed. */
export function onAppSaved(cb: (id: string) => void): void {
  tellSaved = cb
}
const keep = new AppKeeper({
  read: (id) => readData(paths(id)),
  write: (id, data) => {
    writeData(paths(id), data)
    setImmediate(() => {
      try {
        tellSaved(id)
      } catch (e) {
        console.error('[user-apps] could not tell what was saved', id, e)
      }
    })
  },
  told: () => tellUnsaved()
})
export const appUnsaved = (id: string): boolean => keep.unsaved(id)
export const flushAllAppData = (): void => keep.flushAll()

/**
 * What its page holds this moment is on disk: a page tells main a moment after a change, and main writes a moment after that.
 * False: the page did not answer or it could not be written, so what is on disk may be older than what the person sees.
 */
export async function savedNow(id: string, ms = 1500): Promise<boolean> {
  const wc = live.get(id)?.view.webContents
  if (!wc || wc.isDestroyed()) return keep.flush(id)
  // Its answer comes after its last changes: one channel, in order.
  const said = await new Promise<boolean>((done) => {
    const heard = (): void => end(true)
    const late = setTimeout(() => end(false), ms)
    const end = (ok: boolean): void => {
      clearTimeout(late)
      if (!wc.isDestroyed()) wc.ipc.off('sa-app:sent', heard)
      done(ok)
    }
    wc.ipc.on('sa-app:sent', heard)
    wc.send('sa-app:send')
  })
  return keep.flush(id) && said
}

/* ---------- the locked session ---------- */

const page = (body: string): string =>
  `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>
:root{--b:rgba(0,0,0,.07);--t:rgba(0,0,0,.5);background:#fff}
@media(prefers-color-scheme:dark){:root{--b:rgba(255,255,255,.08);--t:rgba(255,255,255,.55);background:#1e1f24}}
body{margin:0;padding:34px 32px;font:14px -apple-system,system-ui;color:var(--t)}
.b{background:var(--b);border-radius:10px;animation:p 1.6s ease-in-out infinite}
@keyframes p{50%{opacity:.45}}@media(prefers-reduced-motion:reduce){.b{animation:none}}
.r{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:26px}</style>${body}`
/** Apps whose window still shows the outline below: no page of theirs has been drawn yet. */
const outline = new Set<string>()
/** Before the page is written: the shape of an app, not a blank or an error. */
const BUILDING = page(
  `<title>Building</title><div class="b" style="width:220px;height:24px"></div><div class="b" style="width:340px;height:12px;margin-top:14px;max-width:100%"></div><div class="r"><div class="b" style="height:190px"></div><div class="b" style="height:190px"></div></div><div class="b" style="height:150px;margin-top:16px"></div>`
)
const TOO_BIG = page(
  '<title>Too big</title><p>This agent’s page is too big to open: it can be 5 MB in all. Ask in the chat to make it smaller.</p>'
)

/** Apps served with the policy for apps that use the Mac: from the first such page on, until Superagent quits. */
const strict = new Set<string>()
/** By page: whether what is in it now was asked for after that. Decided before the page is served. */
const strictPages = new Map<number, boolean>()

const locked = new Map<string, Promise<Session>>()
/** This app's session, locked before anything is loaded in it. One per app and run, in memory. */
function lockedSession(id: string): Promise<Session> {
  const have = locked.get(id)
  if (have) return have
  const p = paths(id)
  const own = `${APP_SCHEME}://${id}/`
  const ses = session.fromPartition(`sa-app-${id}`, { cache: false })
  const ready = (async () => {
    ses.protocol.handle(APP_SCHEME, (req) => {
      const say = (status: number, body: string | Buffer, type = 'text/plain'): Response =>
        new Response(typeof body === 'string' ? body : new Uint8Array(body), {
          status,
          headers: appHeaders(type, strict.has(id))
        })
      if (req.method !== 'GET' && req.method !== 'HEAD') return say(405, 'Not allowed')
      const r = readAppFile(p.files, id, req.url)
      const start = req.url === own || req.url.split(/[?#]/)[0] === `${own}index.html`
      if (start && listSource(p.files).over) return say(200, TOO_BIG, 'text/html; charset=utf-8')
      if (start) outline.delete(id)
      if (r.ok) return say(200, r.body, r.type)
      if (start && r.status === 404) {
        outline.add(id)
        return say(200, BUILDING, 'text/html; charset=utf-8')
      }
      return say(r.status, r.why)
    })
    ses.webRequest.onBeforeRequest((d, cb) => {
      if (d.resourceType === 'mainFrame' && d.url.startsWith(own)) {
        if (!strict.has(id) && strictPage(id)) strict.add(id)
        if (d.webContentsId !== undefined) strictPages.set(d.webContentsId, strict.has(id))
      }
      cb({ cancel: !(d.url.startsWith(own) || d.url.startsWith('data:') || d.url.startsWith(`blob:${own}`)) })
    })
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (e) => e.preventDefault())
    ses.setSpellCheckerEnabled(false)
    await ses.setProxy({
      mode: 'fixed_servers',
      proxyRules: 'http=127.0.0.1:9;https=127.0.0.1:9;socks=127.0.0.1:9',
      proxyBypassRules: '<-loopback>'
    })
    return ses
  })()
  locked.set(id, ready)
  return ready
}

const webPreferences = (ses: Session): Electron.WebPreferences => ({
  session: ses,
  preload: join(__dirname, '../preload/user-app.js'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  // For this page's process alone. A `dns-prefetch` link is a look-up no policy, request filter or
  // proxy sees, and `<what it knows>.somebody.com` is a message: the engine's own switch is off.
  additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'],
  disableBlinkFeatures: 'FontAccess',
  webviewTag: false,
  disableDialogs: true,
  navigateOnDragDrop: false,
  devTools: false,
  spellcheck: false
})

/**
 * The pages of one app that may still save, the newest start first: the one on screen and the one before it, which hands over its
 * last entries as it goes. Kept per app: a view that is closing can take seconds, and the app be open again.
 */
interface AppPages {
  /**
   * `newer`: the entries the phone or a newer page saved since. This one may not write over them, also once the newer one is gone.
   * `unseen`: what an older page, slow to go, saved since. This one may, and what it takes the place of is kept aside.
   */
  list: { wc: WebContents; frame: string; newer: Set<string>; unseen: Map<string, string | null> }[]
  restarted: number
  /** The next start is ours, not one of the page's: the one still going keeps its place. */
  ours: boolean
}
const noPages = (): AppPages => ({ list: [], restarted: 0, ours: false })
const pagesOf = new Map<string, AppPages>()
function pagesFor(id: string): AppPages {
  let p = pagesOf.get(id)
  if (!p) pagesOf.set(id, (p = noPages()))
  return p
}

/** The guards on the page itself, and its one channel to main. Nothing of the app loads before this. */
async function lockPage(
  id: string,
  wc: WebContents,
  data: {
    get: () => AppData
    save: (d: AppData) => void
    pages: AppPages
    /** Entries that lost to newer ones, for the person to have after all. */
    aside?: (rows: unknown[][]) => void
  },
  mac: (name: unknown, inputs: unknown) => Promise<MacAnswer>
): Promise<void> {
  const own = `${APP_SCHEME}://${id}/`
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  const stay = (e: Electron.Event<{ url: string }>): void => {
    if (!e.url.startsWith(own)) e.preventDefault()
  }
  wc.on('will-navigate', stay)
  wc.on('will-frame-navigate', stay)
  wc.on('will-redirect', stay)
  // An empty page is the one address that is not asked about first. It can do nothing there (same
  // session, same policy, no store), but the app would be gone: bring it back, at most every 2 s.
  let locked = false
  let back = 0
  let again: ReturnType<typeof setTimeout> | undefined
  wc.on('did-navigate', (_e, url) => {
    clearTimeout(again)
    if (!locked || url.startsWith(own)) return
    again = setTimeout(
      () => {
        if (wc.isDestroyed()) return
        back = Date.now()
        void withoutStealingFocus(() => wc.loadURL(`${own}index.html`).catch(() => undefined))
      },
      Math.max(0, 2000 - (Date.now() - back))
    )
  })
  wc.on('will-attach-webview', (e) => e.preventDefault())
  // Its own page cannot hold itself open.
  wc.on('will-prevent-unload', (e) => e.preventDefault())
  const fromPage = (e: Electron.IpcMainEvent): boolean =>
    !!e.senderFrame && e.senderFrame === wc.mainFrame && e.senderFrame.url.startsWith(own)
  // The page on screen and the one before it, which hands over its last entries as it goes: by then
  // another may be in its place. Only a frame that was the app's page itself is ever one of them.
  const { pages } = data
  wc.once('destroyed', () => (pages.list = pages.list.filter((p) => p.wc !== wc)))
  const frameOf = (e: Electron.IpcMainEvent): string => `${e.processId}:${e.frameId}`
  wc.ipc.on('sa-app:load', (e) => {
    const ok = fromPage(e)
    if (ok) {
      const frame = frameOf(e)
      const before = pages.list.filter((p) => p.wc === wc && p.frame !== frame).slice(0, pages.ours ? 2 : 1)
      pages.list = [{ wc, frame, newer: new Set(), unseen: new Map() }, ...pages.list.filter((p) => p.wc !== wc || before.includes(p))]
      pages.ours = false
    }
    e.returnValue = ok ? { ...data.get() } : {}
  })
  wc.ipc.on('sa-app:save', (e, changes) => {
    const at = pages.list.findIndex((p) => p.wc === wc && p.frame === frameOf(e))
    if (at < 0) return
    const { newer, unseen } = pages.list[at]
    const late = Array.isArray(changes) ? changes.filter((c) => Array.isArray(c) && newer.has(c[0])) : []
    if (late.length) data.aside?.(late)
    const take = Array.isArray(changes) ? changes.filter((c) => !newer.has(c?.[0])) : changes
    const next = applyData(data.get(), take)
    if (next.ok) {
      if (!take.length) return
      data.save(next.data)
      const rows = take as [string, string | null][]
      const over = rows.filter(([k]) => unseen.has(k)).map(([k]) => [k, unseen.get(k)])
      if (over.length) data.aside?.(over)
      for (const [k, v] of rows) {
        unseen.delete(k)
        pages.list.forEach((p, i) => (i > at ? p.newer.add(k) : i < at && p.unseen.set(k, v)))
      }
      // The new page already took its entries, without these: it starts once more. Not again and
      // again, for one that saves each time it goes.
      const top = pages.list[0].wc
      if (at && Date.now() - pages.restarted > 2000 && (top === wc || appPage(id) === top)) {
        pages.restarted = Date.now()
        pages.ours = true
        top.reload()
      }
    }
    // Its store counts as we do (shared/user-app-data.ts), so this is not a page of ours any more.
    else console.error('[user-apps] refused a save', id, next.why)
  })
  // The one thing a page can ask of the Mac: a helper by name, with its blanks (user-app-mac.ts).
  wc.ipc.handle('sa-app:mac', async (e, name, inputs): Promise<MacAnswer> => {
    const mine = !!e.senderFrame && e.senderFrame === wc.mainFrame && e.senderFrame.url.startsWith(own)
    if (!mine) return { ok: false, code: 'refused', why: 'Not from here.' }
    return mac(name, inputs).catch((err) => {
      console.error('[user-apps] a helper could not run', id, err)
      return { ok: false, code: 'failed', why: 'It could not be run.' }
    })
  })
  const wcId = wc.id
  wc.once('destroyed', () => strictPages.delete(wcId))
  // Last: it opens an empty page, whose preload already asks for its entries.
  await takeOut(wc, () => wc.forcefullyCrashRenderer())
  locked = true
}

/* ---------- the view on screen ---------- */

function close(l: Live): void {
  live.delete(l.id)
  clearTimeout(l.reload)
  l.beside?.stop()
  l.watcher?.close()
  try {
    if (!l.window.isDestroyed()) l.window.contentView.removeChildView(l.view)
  } catch {
    // already out of the window
  }
  const wc = l.view.webContents
  if (wc && !wc.isDestroyed()) {
    wc.once('destroyed', () => {
      if (!live.has(l.id)) keep.release(l.id)
    })
    // The page's last changes arrive as it unloads. One that never gets there is ended.
    wc.close({ waitForBeforeUnload: true })
    setTimeout(() => {
      if (wc.isDestroyed()) return
      wc.forcefullyCrashRenderer()
      wc.close()
    }, 3000)
  }
}

/** Closes what is over the limit or has been out of sight for a while. */
export function trimApps(now = Date.now()): void {
  const hidden = [...live.values()].filter((l) => !l.shown).sort((a, b) => a.usedAt - b.usedAt)
  for (const l of hidden)
    if (live.size > APP_LIMITS.live || now - l.usedAt > APP_LIMITS.idleMs) close(l)
}
let sweep: ReturnType<typeof setInterval> | null = null
function sweepWhileOpen(): void {
  sweep ??= setInterval(() => {
    trimApps()
    if (!live.size && sweep) {
      clearInterval(sweep)
      sweep = null
    }
  }, 60_000)
  sweep.unref?.()
}

/** Its agent saved something: show it, unless the window is behind another app (then on return). */
function sourceChanged(l: Live): void {
  clearTimeout(l.reload)
  l.reload = setTimeout(() => {
    if (!live.has(l.id) || l.view.webContents.isDestroyed()) return
    const wc = l.view.webContents
    if (l.shown && l.window.isFocused()) wc.reload()
    // Its first page: nothing in use to lose, and an outline beside "it is ready" reads as broken.
    else if (l.shown && outline.has(l.id))
      void withoutStealingFocus(() => wc.loadURL(`${APP_SCHEME}://${l.id}/index.html`).catch(() => undefined))
    else l.stale = true
  }, 250)
}
/** Its agent handed something in, or left a file beside the page (user-app-tell.ts): two fixed sentences. */
const besideOf = (l: Live): ReturnType<typeof teller> =>
  teller({
    alive: () => live.get(l.id) === l && !l.window.isDestroyed() && !l.view.webContents?.isDestroyed(),
    keys: () => l.shown && l.window.isFocused() && hasKeyboard(l.window, `sa-app:${l.id}`),
    tell: (keys) =>
      l.view.webContents.executeJavaScript(
        keys
          ? "dispatchEvent(new CustomEvent('sa-files',{cancelable:true,detail:true}))===false"
          : "dispatchEvent(new CustomEvent('sa-files',{cancelable:true,detail:false}))===false"
      ),
    reload: () => sourceChanged(l)
  })
function freshen(l: Live): void {
  if (!l.stale) return
  l.stale = false
  l.view.webContents.reload()
}

/** A page that loads itself again and again is asked, and its style files are read, no more often than this. */
const GROUND_EVERY_MS = 500
const DARK_RULE = /prefers-color-scheme\s*:\s*dark/i
/**
 * Whether the page is made for the dark: it says so, has rules for it, or its words are light. If not
 * known, its style files, which a page without an origin cannot read itself. Asked in a world of our
 * own, so it only reads. The page writes the addresses, and what it says is read by main, which runs every
 * window: a few short ones only (STYLE_ADDRESSES), looked at again there (styleAddresses). The phone asks the same (AppPageScripts.swift, saysDark).
 */
const SAYS_DARK = String.raw`(() => {
  const says = (t) => /\bdark\b/i.test(t), query = (t) => ${DARK_RULE}.test(t ?? '')
  const has = (rules) => [...rules].some((r) => query(r.media?.mediaText) || (r.cssRules && has(r.cssRules)) || (r.styleSheet && within(r.styleSheet)))
  const files = [...document.querySelectorAll('link[rel~="stylesheet" i]')].map((l) => l.href)
  const within = (sheet) => { try { return query(sheet.media.mediaText) || has(sheet.cssRules) } catch { files.push(sheet.href); return false } }
  const c = document.body && getComputedStyle(document.body).color.match(/^rgba?\((\d+), (\d+), (\d+)/)
  return says(getComputedStyle(document.documentElement).colorScheme) ||
    [...document.querySelectorAll('meta[name="color-scheme" i]')].some((m) => says(m.content)) ||
    [...document.styleSheets, ...document.adoptedStyleSheets].some(within) ||
    !!c && 0.3 * c[1] + 0.6 * c[2] + 0.1 * c[3] > 140 ||
    [...new Set(files.map(String))].filter((u) => u.length < ${STYLE_ADDRESSES.chars}).slice(0, ${STYLE_ADDRESSES.count})
})()`
/** One that is not has the engine's black words, and nothing behind them: on the dark ground nobody can read it. */
function groundOf(id: string, view: WebContentsView): void {
  const wc = view.webContents
  const darkFile = (url: string): boolean => {
    const f = readAppFile(paths(id).files, id, url)
    return f.ok && DARK_RULE.test(f.body.toString('utf8'))
  }
  let last = -Infinity
  let later: ReturnType<typeof setTimeout> | undefined
  const look = (): void => {
    later = undefined
    if (wc.isDestroyed()) return
    last = performance.now()
    void wc.executeJavaScriptInIsolatedWorld(1001, [{ code: SAYS_DARK }]).then(
      (r) => {
        const dark = r === true || styleAddresses(r).some(darkFile)
        last = performance.now()
        if (!wc.isDestroyed()) view.setBackgroundColor(dark ? '#00000000' : '#ffffff')
      },
      () => undefined
    )
  }
  wc.on('dom-ready', () => {
    if (later) return
    const wait = last + GROUND_EVERY_MS - performance.now()
    if (wait > 0) later = setTimeout(look, wait)
    else look()
  })
}

const opening = new Map<string, Promise<Live>>()
function open(window: BrowserWindow, id: string): Promise<Live> {
  const l = live.get(id)
  if (l) return Promise.resolve(l)
  const busy = opening.get(id)
  if (busy) return busy
  const made = (async (): Promise<Live> => {
    const ses = await lockedSession(id)
    const view = new WebContentsView({ webPreferences: webPreferences(ses) })
    // Clear, so the page's own ground shows and nothing flashes white in the dark.
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    groundOf(id, view)
    const next: Live = { id, view, window, shown: false, usedAt: Date.now(), stale: false, pressedAt: 0, watcher: null }
    try {
      await lockPage(id, wc, { get: () => keep.data(id), save: (d) => keep.save(id, d), pages: pagesFor(id), aside: (rows) => keepAside(id, rows) }, (name, inputs) =>
        callHelper(
          {
            id,
            window: () => (live.get(id) === next && next.shown && !window.isDestroyed() && !window.isMinimized() ? window : null),
            pressedAt: () => next.pressedAt,
            strict: () => !wc.isDestroyed() && strictPages.get(wc.id) === true,
            reload: () => sourceChanged(next)
          },
          name,
          inputs
        )
      )
    } catch (e) {
      // Not locked is not opened.
      if (!wc.isDestroyed()) wc.close()
      if (!window.isDestroyed()) window.webContents.send('user-apps:gone', id)
      throw e
    }
    pickForPage(wc, () =>
      live.get(id) === next && next.shown && !window.isDestroyed() && window.isVisible() ? window : null
    )
    watchPlace(window, `sa-app:${id}`, wc)
    // Real input only: what a script in the page dispatches does not come this way.
    // A press belongs to the page it was made in, not to the one loaded after it.
    wc.on('did-navigate', () => (next.pressedAt = 0))
    wc.on('input-event', (_e, i) => {
      if (i.type === 'mouseDown' || i.type === 'rawKeyDown' || i.type === 'keyDown' || i.type === 'gestureTap') next.pressedAt = Date.now()
    })
    wc.on('render-process-gone', (_e, d) => {
      if (live.get(id) !== next || d.reason === 'clean-exit') return
      close(next)
      if (!window.isDestroyed()) window.webContents.send('user-apps:gone', id)
    })
    // `window.close()`, or anything else that ends the page on its own: said, and it can be had again.
    wc.on('destroyed', () => {
      if (live.get(id) !== next) return
      close(next)
      keep.release(id)
      if (!window.isDestroyed()) window.webContents.send('user-apps:gone', id)
    })
    const beside = (next.beside = besideOf(next))
    try {
      next.watcher = watch(paths(id).files, { recursive: true }, (_e, f) =>
        f && f !== 'index.html' && f !== APP_FILE ? beside.changed() : sourceChanged(next)
      )
      next.watcher.on('error', () => undefined)
    } catch {
      // Not watched: the ↻ in its toolbar still shows the newest.
    }
    live.set(id, next)
    sweepWhileOpen()
    // A page that loads may bring its window forward: never over the app the person is in.
    const load = (): Promise<void> => wc.loadURL(`${APP_SCHEME}://${id}/index.html`).catch((e) => console.error('[user-apps] its page did not load', id, e))
    void (window.isFocused() ? load() : withoutStealingFocus(load))
    return next
  })().finally(() => opening.delete(id))
  opening.set(id, made)
  return made
}

/** Where the window wants an app, or null to take it off screen. The last word wins. */
const wanted = new Map<string, BrowserBounds | null>()
export async function placeApp(window: BrowserWindow, id: string, bounds: BrowserBounds | null): Promise<void> {
  wanted.set(id, bounds)
  if (!bounds) {
    const l = live.get(id)
    if (!l?.shown) return
    l.shown = false
    l.usedAt = Date.now()
    if (!l.window.isDestroyed()) l.window.contentView.removeChildView(l.view)
    trimApps()
    return
  }
  const l = await open(window, id)
  const b = wanted.get(id)
  if (!b || window.isDestroyed() || live.get(id) !== l) return
  l.view.setBounds(clampToContent(toWindowPixels(window, b), window.getContentBounds()))
  if (!l.shown) {
    window.contentView.addChildView(l.view)
    try {
      disown(l.view.webContents)
    } catch (e) {
      close(l)
      window.webContents.send('user-apps:gone', id)
      throw e
    }
    raiseOverlays(window)
    l.shown = true
    l.usedAt = Date.now()
    freshen(l)
    trimApps()
  }
}

/** The window has the keyboard again: apps changed meanwhile show their newest. */
export function appsWindowFocused(): void {
  for (const l of live.values()) if (l.shown) freshen(l)
}
export function reloadApp(id: string): void {
  const l = live.get(id)
  if (!l) return
  l.stale = true
  if (l.shown && l.window.isFocused()) freshen(l)
}
export function closeApp(id: string): void {
  const l = live.get(id)
  if (l) close(l)
}
/** That window went, and only its apps with it: a hidden check or a pop-up closing touches none. */
export function closeAppsOf(window: BrowserWindow): void {
  for (const l of [...live.values()]) if (l.window === window) close(l)
}
/** The folder is going away: nothing of it may be written or served after this. */
export function forgetApp(id: string): void {
  closeApp(id)
  pagesFor(id).list = []
  pagesOf.delete(id)
  keep.forget(id)
  asideHeld.delete(id)
  wanted.delete(id)
}
export const openApps = (): { id: string; shown: boolean }[] =>
  [...live.values()].map((l) => ({ id: l.id, shown: l.shown }))
export const appPage = (id: string): WebContents | null => live.get(id)?.view.webContents ?? null

/** A still of the page for when something of the window's is drawn over it. */
export async function appStill(id: string): Promise<string | null> {
  const l = live.get(id)
  if (!l?.shown) return null
  const img = await l.view.webContents.capturePage().catch(() => null)
  return img && !img.isEmpty() ? `data:image/jpeg;base64,${img.toJPEG(82).toString('base64')}` : null
}

/* ---------- the person's phone, with the same app open (companion/apps-rpc.ts) ---------- */

const letGo = new Map<string, ReturnType<typeof setTimeout>>()
/** What an app keeps, for the phone: in memory while it asks, let go of a while after. */
export function appKeeps(id: string): AppData {
  clearTimeout(letGo.get(id))
  const t = setTimeout(() => {
    letGo.delete(id)
    if (!live.has(id) && !opening.has(id)) keep.release(id)
  }, 60_000)
  t.unref?.()
  letGo.set(id, t)
  return keep.data(id)
}

/** Beside the app's entries: what an older page had for entries the phone or a newer page changed. One file, no bigger than the entries. */
const asideFile = (id: string): string => join(paths(id).dir, 'kept-aside.json')
/** What the disk would not take: offered until Superagent is closed. */
const asideHeld = new Map<string, Aside>()
export const hasAside = (id: string): boolean => asideHeld.has(id) || existsSync(asideFile(id))
export function readAside(id: string): Aside {
  const held = asideHeld.get(id)
  if (held) return held
  try {
    const a = JSON.parse(readFileSync(asideFile(id), 'utf8')) as Aside
    const ok = Object.values(a.entries).every((l) => Array.isArray(l) && l.every((v) => typeof v === 'string'))
    if (ok && Number.isFinite(a.skipped)) return a
  } catch {
    // none yet, or not readable
  }
  return { entries: {}, skipped: 0 }
}
export function dropAside(id: string): void {
  asideHeld.delete(id)
  rmSync(asideFile(id), { force: true })
  tellUnsaved()
}

/**
 * What an older page had for entries the phone or a newer page changed too: a page off screen, or one
 * that is slow to go, whose last entries come when the next is there. It is put beside the app's
 * entries (addAside), and the app's bar offers it to the person.
 */
function keepAside(id: string, rows: unknown[][]): void {
  const now = keep.data(id)
  const had = readAside(id)
  const next = addAside(had, rows.filter(([k, v]) => typeof v === 'string' && now[k as string] !== v) as [string, string][])
  if (next !== had) {
    const told = hasAside(id)
    try {
      writeFileSync(asideFile(id), JSON.stringify(next), { mode: 0o600 })
      asideHeld.delete(id)
    } catch (e) {
      asideHeld.set(id, next)
      console.error('[user-apps] could not keep aside', id, e)
    }
    if (!told) tellUnsaved()
  }
}

/** The page here hands over all it has and changes nothing until told. False: it does not answer. */
function hold(l: Live): Promise<boolean> {
  const wc = l.view.webContents
  if (wc.isDestroyed()) return Promise.resolve(true)
  return new Promise((done) => {
    const end = (ok: boolean): void => {
      clearTimeout(t)
      wc.ipc.removeListener('sa-app:held', yes)
      done(ok)
    }
    const yes = (e: Electron.IpcMainEvent): void => {
      if (e.senderFrame && e.senderFrame === wc.mainFrame) end(true)
    }
    const t = setTimeout(() => end(false), 2000)
    wc.ipc.on('sa-app:held', yes)
    wc.send('sa-app:hold')
  })
}

/**
 * Entries made on the phone. "Saved" is said only once they are on this Mac's disk. The page here is
 * asked for its newest first and shows the phone's after, so neither writes over the other.
 */
export async function savePhoneChanges(id: string, changes: PhoneChange[]): Promise<WireAppSaved> {
  const l = live.get(id)
  if (l && !(await hold(l))) {
    if (!l.view.webContents.isDestroyed()) l.view.webContents.send('sa-app:go-on')
    return { busy: true }
  }
  const goOn = (): void => {
    if (l && !l.view.webContents.isDestroyed()) l.view.webContents.send('sa-app:go-on')
  }
  const before = appKeeps(id)
  const joined = joinChanges(before, changes)
  if (!joined.ok) {
    goOn()
    return 'conflict' in joined ? { conflict: joined.conflict } : { full: true }
  }
  if (joined.keys.length) {
    keep.save(id, joined.data)
    // Also a page that is closing: it is no longer held, and saves as it goes.
    for (const p of pagesOf.get(id)?.list ?? []) for (const k of joined.keys) p.newer.add(k)
    const now = live.get(id)
    if (now) {
      now.stale = true
      if (now.shown) {
        now.stale = false
        // Once more for what was entered since it was held: a page that is on its way out may not be heard.
        void hold(now).then(() =>
          withoutStealingFocus(() =>
            now.view.webContents.isDestroyed()
              ? Promise.resolve()
              : now.view.webContents.loadURL(`${APP_SCHEME}://${id}/index.html`).catch(() => undefined)
          )
        )
      } else goOn() // Off screen it goes on as it is until it is shown: what it saves is sorted as it comes (`newer`).
    }
  } else goOn()
  return keep.flush(id) ? { saved: true, data: dataRev(wellFormed(keep.data(id))), was: dataRev(wellFormed(before)) } : { unsaved: true }
}

/* ---------- its agent's look at it ---------- */

/** More than an app can keep. How much of it an agent reads at once is said in user-apps-tools.ts. */
const RESULT_MAX = 16 * 1024 * 1024

export interface AppCheck {
  png: Buffer | null
  errors: string[]
  result?: string
}

/**
 * The app as it is now, in a page of its own out of sight: a picture, what went wrong in it, and
 * the answer of a small script its agent may run in it (press a button, read a total). It has a
 * copy of what the app keeps, so trying it out never changes the person's own entries.
 */
export function checkApp(
  id: string,
  o: { width?: number; height?: number; run?: string; query?: string } = {}
): Promise<AppCheck> {
  return withoutStealingFocus(async () => {
    const ses = await lockedSession(id)
    let copy: AppData = { ...keep.data(id) }
    const win = new BrowserWindow({
      show: false,
      width: o.width ?? 960,
      height: o.height ?? 800,
      frame: false,
      skipTaskbar: true,
      webPreferences: { ...webPreferences(ses), backgroundThrottling: false }
    })
    const errors: string[] = []
    const note = (s: string): void => {
      if (errors.length < 20) errors.push(s.slice(0, 400))
    }
    const wc = win.webContents
    wc.on('console-message', (e) => {
      if (e.level === 'error') note(`${e.message} (${e.sourceId.replace(/^.*\//, '')}:${e.lineNumber})`)
    })
    wc.on('preload-error', (_e, _p, err) => note(String(err)))
    const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T | null> =>
      Promise.race([
        p.catch((e) => (note(`${what}: ${String(e?.message ?? e)}`), null)),
        new Promise<null>((r) => setTimeout(() => (note(`${what}: no answer in ${ms / 1000} s`), r(null)), ms))
      ])
    try {
      disown(wc)
      // Looked at by its agent: a helper gives its example, and nothing of the person's.
      await lockPage(id, wc, { get: () => copy, save: (d) => (copy = d), pages: noPages() }, async (name, inputs) => exampleOf(id, name, inputs))
      let result: string | undefined
      await within(wc.loadURL(`${APP_SCHEME}://${id}/index.html${o.query ?? ''}`), 8000, 'opening')
      if (o.run) {
        const v = await within(
          wc.executeJavaScript(
            `(async()=>{const r=await (async()=>{${o.run}\n})();return r===undefined?'done':JSON.stringify(r)})()`,
            true
          ),
          8000,
          'script'
        )
        if (typeof v === 'string') result = v.slice(0, RESULT_MAX)
      }
      await new Promise((r) => setTimeout(r, 400))
      const img = await within(wc.capturePage(), 5000, 'picture')
      return { png: img && !img.isEmpty() ? img.toPNG() : null, errors, result }
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  })
}

