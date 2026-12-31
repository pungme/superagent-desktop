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
  /** The page being opened: only its question is answered, not a frame's or a picture's. */
  at: string
  /** Its load has begun, so what ends from now on may be it. */
  begun: boolean
  name: string
  password: string
}
/** The page before it can say it stopped just after this one began. */
const STOPPED_MS = 300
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

const noHash = (url: string): string => url.split('#')[0]

/** The typed name and password for this question, if it is this page's own. Given out once. */
export function takeTypedLogin(
  wc: WebContents,
  url: string,
  isProxy: boolean
): { name: string; password: string } | null {
  const t = typed.get(wc)
  if (!t || isProxy || originOf(url) !== t.origin || noHash(url) !== t.at) return null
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
  // Unasked, they go with the load they were typed for, however it ends.
  wc.on('did-start-navigation', (_e, url, inPlace, main) => {
    const t = typed.get(wc)
    if (!t || !main || inPlace) return
    if (noHash(url) === t.at) t.begun = true
    else typed.delete(wc)
  })
  wc.on('did-redirect-navigation', (_e, url, _inPlace, main) => {
    const t = typed.get(wc)
    if (!t || !main) return
    // Within the site the page is still the one they were typed for.
    if (originOf(url) === t.origin) t.at = noHash(url)
    else typed.delete(wc)
  })
  wc.on('did-navigate', () => {
    if (typed.get(wc)?.begun) typed.delete(wc)
  })
  wc.on('did-fail-load', (_e, code, _d, url, main) => {
    // -3 on another address: the load before this one, stopped by it.
    const t = typed.get(wc)
    if (t && main && (code !== -3 || noHash(url) === t.at)) typed.delete(wc)
  })
  // A download, or an empty answer: no page comes, and nothing else says so.
  wc.on('did-stop-loading', () => {
    const t = typed.get(wc)
    if (!t?.begun) return
    setTimeout(() => {
      if (typed.get(wc) === t && (wc.isDestroyed() || !wc.isLoadingMainFrame())) typed.delete(wc)
    }, STOPPED_MS)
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
      typed.set(wc, {
        origin: u.origin,
        at: noHash(new URL(bare).href),
        begun: false,
        name: decoded(u.username),
        password: decoded(u.password)
      })
    }
  }
  return wc.loadURL(bare)
}
