import { ipcMain, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { httpPrompt, type HttpPrompt } from '../shared/http-auth'
import { holdAuth, releaseAuth, rememberHttpSecret, repeatsHttpSecret } from './http-auth-guard'
import { computerActing } from './login-hold'
import { watchPlace } from './keyboard-owner'
import { paneForOffer } from './browser'
import { dropRecordedSince } from './automation'
import { basePaneOf } from './login-hold'
import { PAGE_TEXT_JS, type PageText } from './login-echo'

type Answer = (username?: string, password?: string) => void
interface Question {
  info: HttpPrompt
  callbacks: Answer[]
  nonce: string
  attempts: number
}
const PAGE =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Browser sign-in</title><body></body>`
  )
const active = new Map<number, (raw: unknown) => void>()
const panes = new Map<string, Set<{ refresh(): void; clear(): void }>>()
export function refreshHttpAuth(id: string): void {
  for (const p of panes.get(id) ?? []) p.refresh()
}
export function cancelHttpAuth(id: string): void {
  for (const p of panes.get(id) ?? []) p.clear()
}
let registered = false

/** Each pane (including popup webContents) owns its callbacks and isolated prompt. */
export function watchHttpAuth(
  wc: WebContents,
  paneId: string,
  window: BrowserWindow,
  popup = false,
  initialUrl?: string
): void {
  if (!registered) {
    registered = true
    ipcMain.on('http-auth:answer', (e, raw) => {
      if (e.senderFrame !== e.sender.mainFrame) return
      active.get(e.sender.id)?.(raw)
    })
  }
  let top = initialUrl ?? wc.getURL(),
    view: WebContentsView | null = null,
    ready = false,
    attached = false
  let poll: ReturnType<typeof setInterval> | null = null
  let since = 0,
    generation = 0,
    stopped = false
  const token = {},
    queue: Question[] = [],
    attempts = new Map<string, number>(),
    passwords = new Set<string>()
  const lock = (pending = true): void => {
    if (!since) since = Date.now()
    holdAuth(paneId, token, pending)
  }
  const unlock = (): void => {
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
    generation++
    const old = queue.splice(0)
    removeView()
    if (poll) clearInterval(poll)
    poll = null
    for (const q of old) for (const cb of q.callbacks) cb()
    unlock()
  }
  const answer = (raw: unknown): void => {
    const q = queue[0],
      d = raw as { nonce?: unknown; username?: unknown; password?: unknown; cancel?: unknown }
    if (!q || !ready || !attached || d?.nonce !== q.nonce || computerActing()) return
    if (d.cancel === true) {
      // A page cannot immediately reopen a cancelled challenge with another fetch.
      attempts.set(q.info.key, 3)
      queue.shift()
      removeView()
      for (const cb of q.callbacks) cb()
      if (!queue.length && !passwords.size) unlock()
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
    generation++
    lock(queue.length > 0)
    attempts.set(q.info.key, q.attempts + 1)
    rememberHttpSecret(d.username, d.password)
    if (d.password) {
      passwords.add(d.password)
      passwords.add(`${d.username}:${d.password}`)
    }
    // The guard remains until the response is loaded and checked for a reflected secret.
    for (const cb of q.callbacks) cb(d.username, d.password)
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
          retry: q.attempts > 0
        })
      })
      void v.webContents.loadURL(PAGE).catch(() => clear())
    }
    view.setBounds(popup ? { x: 0, y: 0, width: bounds.width, height: bounds.height } : bounds)
    const children = window.contentView.children
    if (!attached || children.indexOf(view) < (pane ? children.indexOf(pane.view) : 0))
      window.contentView.addChildView(view)
    attached = true
  }
  const inspect = async (): Promise<void> => {
    if (!since || queue.length || wc.isDestroyed() || wc.isLoading()) return
    const gen = generation
    try {
      const texts = await Promise.all(
        wc.mainFrame.framesInSubtree.map(
          (f) => f.executeJavaScript(PAGE_TEXT_JS) as Promise<PageText>
        )
      )
      if (gen !== generation || queue.length || wc.isDestroyed()) return
      if (texts.some((t) => repeatsHttpSecret(t, passwords))) return
      unlock()
    } catch {
      /* Failed inspection stays closed to agents until the page leaves. */
    }
  }
  const entry = { refresh, clear }
  const entries = panes.get(paneId) ?? new Set<typeof entry>()
  entries.add(entry)
  panes.set(paneId, entries)
  wc.on('did-redirect-navigation', (_event, url, _inPlace, main) => {
    if (main) top = url
  })
  wc.on('login', (event, request, auth, callback) => {
    event.preventDefault()
    const info = httpPrompt(request.url, top || wc.getURL(), auth)
    if (!info || wc.isDevToolsOpened() || (attempts.get(info.key) ?? 0) >= 3) {
      callback()
      return
    }
    lock()
    const same = queue.find((q) => q.info.key === info.key)
    if (same) same.callbacks.push(callback)
    else
      queue.push({
        info,
        callbacks: [callback],
        nonce: randomUUID(),
        attempts: attempts.get(info.key) ?? 0
      })
    refresh()
    poll ??= setInterval(refresh, 100)
  })
  wc.on('did-start-navigation', (_event, url, inPlace, main) => {
    if (!main || inPlace) return
    clear()
    attempts.clear()
    top = url
    // Any later response can still repeat a credential; inspect it before tools resume.
    if (passwords.size) lock(false)
  })
  wc.on('did-stop-loading', () => void inspect())
  wc.on('devtools-opened', () => {
    clear()
    if (passwords.size) lock(false)
  })
  wc.on('render-process-gone', clear)
  wc.once('destroyed', () => {
    stopped = true
    clear()
    entries.delete(entry)
    if (!entries.size) panes.delete(paneId)
  })
}
