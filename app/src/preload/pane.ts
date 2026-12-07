import { contextBridge, ipcRenderer } from 'electron'
import { firefoxUserAgent, isSignInHost } from '../shared/sign-in-identity'

/**
 * The browser pane's preload: on Google's sign-in pages, the page sees a
 * Firefox — see shared/sign-in-identity.ts for why. Runs in the page's own
 * world before any of its scripts, and does nothing on any other site.
 */
if (isSignInHost(location.hostname)) {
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
 * "Save this login?" (main/logins.ts). The person signing in by hand: a real
 * (isTrusted) submit, Enter in a password field or click on a button, in the
 * page's top document, with a password typed. This runs in the preload's own
 * isolated world, so neither the page nor an agent's script can call it, and a
 * page's own synthetic events are not trusted ones. Main checks the rest (the
 * frame, the site, that no agent is acting).
 */
if (window.top === window) {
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
      ...scope.querySelectorAll<HTMLInputElement>('input[type=email], input[type=text], input[type=tel], input:not([type])')
    ].filter((el) => el.value && el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING)
    return fields.length ? fields[fields.length - 1].value : ''
  }
  const offer = (from: Element | null): void => {
    const pw = passwordField(from)
    if (!pw) return
    const key = `${location.origin}|${pw.value.length}|${userFor(pw)}`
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
      if (e.isTrusted && e.key === 'Enter' && t?.type === 'password') offer(t)
    },
    true
  )
  document.addEventListener(
    'click',
    (e) => {
      const t = (e.target as Element | null)?.closest('button, input[type=submit], [role=button]')
      if (e.isTrusted && t) offer(t)
    },
    true
  )
}
