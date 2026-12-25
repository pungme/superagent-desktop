import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { firefoxUserAgent, isSignInHost } from '../shared/sign-in-identity'
import {
  deepActive,
  formTargets,
  isCode,
  pathOf,
  setField,
  signInFields,
  type SignInFields
} from './login-fields'

/**
 * The browser pane's preload: on Google's sign-in pages, the page sees a
 * Firefox — see shared/sign-in-identity.ts for why. Runs in the page's own
 * world before any of its scripts, and does nothing on any other site. Top
 * document only (this file also runs in frames, for the saved logins below).
 */
if (window.top === window && isSignInHost(location.hostname)) {
  const ua = firefoxUserAgent()
  contextBridge.executeInMainWorld({
    func: (userAgent: string) => {
      const def = (target: object, key: string, value: unknown): void => {
        try {
          Object.defineProperty(target, key, { get: () => value, configurable: true })
        } catch {
          // a property the engine will not let go of: leave it
        }
      }
      const nav = Navigator.prototype
      // Firefox has neither of these; their presence is what gives Chromium away.
      def(nav, 'userAgentData', undefined)
      def(window, 'chrome', undefined)
      def(nav, 'userAgent', userAgent)
      def(nav, 'appVersion', '5.0 (Macintosh)')
      def(nav, 'vendor', '')
      def(nav, 'productSub', '20100101')
      def(nav, 'oscpu', 'Intel Mac OS X 10.15')
      def(nav, 'webdriver', false)
    },
    args: [ua]
  })
}

/**
 * Saved logins for the person at the page (main/logins.ts, main/login-hand.ts), in
 * the top document and in frames: Apple's sign-in is a frame of idmsa.apple.com.
 * This runs in the preload's own isolated world, so neither the page nor an
 * agent's script can call it, and a page's own synthetic events are not trusted
 * ones. Nothing is decided here: main reads the frame's real origin from the
 * browser and judges the frame, the site and whether an agent is acting.
 */
if (location.protocol === 'https:' || location.protocol === 'http:') {
  // --- "Save this login?": a real (isTrusted) submit, Enter or click on a button ---
  let sentFor = ''
  const passwordField = (from: Element | null): HTMLInputElement | null => {
    const form = from?.closest('form')
    const scope: ParentNode = form ?? document
    const pw = [...scope.querySelectorAll<HTMLInputElement>('input[type=password]')].filter(
      (el) => el.value
    )
    // Two password boxes is a sign-up or a change of password: not offered.
    return pw.length === 1 ? pw[0] : null
  }
  const userFor = (pw: HTMLInputElement): string => {
    const scope: ParentNode = pw.form ?? document
    const fields = [
      ...scope.querySelectorAll<HTMLInputElement>(
        'input[type=email], input[type=text], input[type=tel], input:not([type])'
      )
    ].filter((el) => el.value && el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING)
    return fields.length ? fields[fields.length - 1].value : ''
  }
  const offer = (from: Element | null): void => {
    const pw = passwordField(from)
    if (!pw) {
      // The first of two steps: main keeps the name for the password that follows.
      const f = signInFields(null)
      if (f?.sure && f.user?.value && !f.pass)
        ipcRenderer.send('logins:step-user', { username: f.user.value })
      return
    }
    const key = `${userFor(pw)}\n${pw.value}`
    if (key === sentFor) return
    sentFor = key
    ipcRenderer.send('logins:capture', { username: userFor(pw), password: pw.value })
  }
  document.addEventListener(
    'submit',
    (e) => {
      if (e.isTrusted) offer(e.target as Element)
    },
    true
  )
  document.addEventListener(
    'keydown',
    (e) => {
      const t = e.target as HTMLInputElement | null
      if (e.isTrusted && e.key === 'Enter' && t instanceof HTMLInputElement) offer(t)
    },
    true
  )
  document.addEventListener(
    'click',
    (e) => {
      const t = (e.target as Element | null)?.closest?.('button, input[type=submit], [role=button]')
      if (e.isTrusted && t) offer(t)
    },
    true
  )

  // --- The offer at the field: say which sign-in field the person is in, and where ---
  /** This document, so main never fills a later one that took the frame over. */
  const doc = crypto.randomUUID()
  let at: HTMLInputElement | null = null
  let last = ''
  let watch: ReturnType<typeof setInterval> | null = null
  /** The last full look at the page's fields. Between two, only where the field is and whether it is empty. */
  let seen: { f: SignInFields; at: number } | null = null
  const LOOK_MS = 1000
  const kindOf = (f: SignInFields | null): 'user' | 'pass' | 'both' | null =>
    !f ? null : f.pass && f.user ? 'both' : f.pass ? 'pass' : 'user'

  const rest = (): void => {
    at = null
    last = ''
    seen = null
    if (watch) clearInterval(watch)
    watch = null
  }
  const leave = (): void => {
    if (!at) return
    rest()
    ipcRenderer.send('logins:field', null)
  }
  /** `look`: the fields may have changed. Never on a key: a very large page takes long to look through. */
  const tell = (look: boolean, entered = false, asked = false): void => {
    const el = at
    if (!el) return
    if (!el.isConnected || deepActive() !== el) return leave()
    if (look || !seen) {
      const f = signInFields(el, entered)
      if (!f || (el !== f.user && el !== f.pass)) return leave()
      seen = { f, at: performance.now() }
    }
    const { f } = seen
    const r = el.getBoundingClientRect()
    const say = {
      doc,
      kind: kindOf(f),
      sure: f.sure,
      typed: el.value.length > 0,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    const now = JSON.stringify(say)
    if (now === last && !asked) return
    last = now
    ipcRenderer.send('logins:field', { ...say, asked })
  }
  const enter = (t: EventTarget | null | undefined, asked: boolean): void => {
    const el = t instanceof HTMLInputElement ? t : null
    if (!el || !['text', 'email', 'tel', 'password', ''].includes(el.type)) return leave()
    at = el
    tell(true, true, asked)
    if (at && !watch)
      watch = setInterval(() => tell(!seen || performance.now() - seen.at >= LOOK_MS), 250)
  }
  document.addEventListener(
    'focusin',
    (e) => {
      if (e.isTrusted) enter(e.composedPath()[0], false)
    },
    true
  )
  // The person's own press on the field opens the list; anywhere else closes it.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.isTrusted) return
      const el = e.composedPath()[0]
      ipcRenderer.send('logins:pressed')
      if (el instanceof HTMLInputElement) setTimeout(() => enter(el, true), 0)
    },
    true
  )
  /** The person writes in a field that is not for signing in: main does not load over their words. */
  let wroteAt = 0
  const wrote = (el: EventTarget | undefined): void => {
    if (el === at || Date.now() - wroteAt < 1000) return
    if (el instanceof HTMLInputElement && (el.type === 'password' || isCode(el))) return
    wroteAt = Date.now()
    ipcRenderer.send('logins:typed')
  }
  document.addEventListener(
    'input',
    (e) => {
      if (!e.isTrusted) return
      if (at) tell(false)
      wrote(e.composedPath()[0])
    },
    true
  )
  let moved: ReturnType<typeof setTimeout> | null = null
  const onMove = (): void => {
    if (!at || moved) return
    moved = setTimeout(() => {
      moved = null
      tell(false)
    }, 50)
  }
  addEventListener('scroll', onMove, { capture: true, passive: true })
  addEventListener('resize', onMove)
  /** Main has nothing to offer at this field: stop looking until the person is in a field again. */
  ipcRenderer.on('logins:rest', (_e, d: string) => {
    if (d === doc) rest()
  })

  /** Main asks where the frame with this token sits in this document. */
  ipcRenderer.on('logins:where', (_e, q: { id: string; token: string }) => {
    for (const el of document.querySelectorAll('iframe, frame')) {
      const path = pathOf(el)
      if (!path || webFrame.getFrameForSelector(path)?.frameToken !== q.token) continue
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return ipcRenderer.send('logins:answer', {
        id: q.id,
        x: r.x + el.clientLeft + parseFloat(s.paddingLeft),
        y: r.y + el.clientTop + parseFloat(s.paddingTop)
      })
    }
    ipcRenderer.send('logins:answer', { id: q.id })
  })
  /** What is here to fill now, and where its form sends it. Reads no value. */
  ipcRenderer.on('logins:check', (_e, q: { id: string }) => {
    const f = signInFields(at, true)
    ipcRenderer.send('logins:answer', {
      id: q.id,
      doc,
      kind: kindOf(f),
      sends: f ? formTargets(f) : []
    })
  })
  /** The person chose a login: only in this very document, on this very origin. */
  ipcRenderer.on(
    'logins:fill',
    (_e, q: { id: string; doc: string; origin: string; username: string; password?: string }) => {
      const f = q.doc === doc && q.origin === location.origin ? signInFields(at, true) : null
      let ok = !!f
      if (f?.user && q.username) ok = setField(f.user, q.username)
      if (f && q.password !== undefined) {
        ok = !!f.pass && setField(f.pass, q.password) && ok
        // The browser then keeps no value of it with the history, also once it is shown as text.
        f.pass?.setAttribute('autocomplete', 'off')
      }
      ;(f?.pass ?? f?.user)?.focus()
      ipcRenderer.send('logins:answer', { id: q.id, ok })
    }
  )
}
