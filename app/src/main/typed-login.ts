import type { WebContents } from 'electron'
import { bareAddress } from '../shared/bare-address'

/**
 * An address typed as http://name:password@site/. Loaded as it is, Chromium keeps the whole of it as
 * the page's address, where the page and any agent script read it (document.URL, navigation.entries(),
 * performance entries). So the page is loaded without them, and they answer that site's own question
 * once, for that one load, which is all Chromium uses them for as well.
 */
interface Typed {
  origin: string
  name: string
  password: string
}
const typed = new WeakMap<WebContents, Typed>()
const wired = new WeakSet<WebContents>()

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** The typed name and password for this question, if they are for this site. Given out once. */
export function takeTypedLogin(
  wc: WebContents,
  url: string,
  isProxy: boolean
): { name: string; password: string } | null {
  const t = typed.get(wc)
  if (!t || isProxy || originOf(url) !== t.origin) return null
  typed.delete(wc)
  return { name: t.name, password: t.password }
}

function wire(wc: WebContents): void {
  if (wired.has(wc)) return
  wired.add(wc)
  wc.on('login', (event, details, auth, answer) => {
    const t = takeTypedLogin(wc, details.url, auth.isProxy)
    if (!t) return
    event.preventDefault()
    answer(t.name, t.password)
  })
  // Unasked, they are not kept for a later page.
  wc.on('did-navigate', () => typed.delete(wc))
  wc.on('did-fail-load', (_e, code, _d, _u, main) => {
    // -3: the load before this one, stopped by it.
    if (main && code !== -3) typed.delete(wc)
  })
}

/** Load an address as typed: signs in with the name and password in it, keeps neither. */
export function loadAddress(wc: WebContents, url: string): Promise<void> {
  const bare = bareAddress(url)
  typed.delete(wc)
  if (bare !== url) {
    const u = URL.canParse(url) ? new URL(url) : null
    if (u && /^https?:$/.test(u.protocol)) {
      wire(wc)
      typed.set(wc, { origin: u.origin, name: decoded(u.username), password: decoded(u.password) })
    }
  }
  return wc.loadURL(bare)
}
