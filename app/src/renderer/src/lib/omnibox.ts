import { maybeLogin, typedLogin } from '../../../shared/bare-address'

/** How the omnibar interprets a typed string: navigate to a URL, or web-search it. */
export interface Omnibox {
  /** 'held': the words may hold a login, so they go nowhere until the person says which it is (HeldSearch). */
  kind: 'url' | 'search' | 'held'
  /** The full URL to load (a real page, or a Google search results URL). */
  target: string
}

/** `joe.smith:12345/pw@host` looks like an address with a port: not when an @ comes later that no / stands before. */
const PORT_OR_LOGIN = /^[^\s/:@]+:\d{1,5}\/.*[^\s/](?:@|%40)/

/** Where words go that are no address. */
export const SEARCH = 'https://www.google.com/search?q='

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i
// A bare domain: no spaces, at least one dot, a 2+ char TLD (optionally a path/port).
const DOMAIN = /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i

export function interpretOmnibox(raw: string): Omnibox | null {
  const s = raw.trim()
  if (!s) return null
  if (SCHEME.test(s)) return { kind: 'url', target: s }
  if (LOCAL.test(s)) return { kind: 'url', target: `http://${s}` }
  const login = typedLogin(s)
  if (login) return { kind: 'url', target: login }
  if (DOMAIN.test(s)) return { kind: PORT_OR_LOGIN.test(s) ? 'held' : 'url', target: `https://${s}` }
  return {
    kind: maybeLogin(s) ? 'held' : 'search',
    target: SEARCH + encodeURIComponent(s)
  }
}

/** A page from history the typed text most likely means: where Enter goes. */
export interface TopHit {
  /** The site's address without scheme or www, as shown in the bar ("appstoreconnect.apple.com"). */
  host: string
  /** Where Enter goes: the site itself, not whichever deep page was visited most. */
  target: string
  title: string
  /**
   * 'inline': the typed text is the start of the address, so the bar completes it
   * ("apps" → "appstoreconnect.apple.com", the rest selected). 'hit': it starts
   * a part of the address or a word of the title ("conn" → App Store Connect);
   * the bar keeps what was typed and the first suggestion is the site.
   */
  kind: 'inline' | 'hit'
}

const bare = (host: string): string => host.replace(/^www\./i, '').toLowerCase()

/**
 * The top hit for what is typed, from history rows ordered most visited first.
 * Only for a single word: a sentence is a search, and an address typed in full
 * (a scheme, a path) is taken as it is.
 */
export function topHit(typed: string, history: { url: string; title: string }[]): TopHit | null {
  const q = typed.trim().toLowerCase()
  if (q.length < 2 || /\s/.test(q) || SCHEME.test(q) || q.includes('/')) return null
  // "stripe.com" is an address, not a clue to one: it went to a visited soundstripe.com
  // (2026-12-29). It may only be completed inside its last part ("stripe.co" → "stripe.com").
  const address = DOMAIN.test(q) || LOCAL.test(q)
  if (/\.(com|net|org|io|dev|app|ai|de)$/.test(q)) return null
  let hit: TopHit | null = null
  for (const h of history) {
    let u: URL
    try {
      u = new URL(h.url)
    } catch {
      continue
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue
    const host = bare(u.hostname) + (u.port ? `:${u.port}` : '')
    const target = `${u.protocol}//${u.host}`
    if (host.startsWith(q) && !(address && /^[.:]/.test(host.slice(q.length))))
      return { host, target, title: h.title, kind: 'inline' }
    if (hit || address) continue
    const inTitle = h.title
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .some((w) => w.startsWith(q))
    // From the start of a part ("apple" in appstoreconnect.apple.com), never mid-word.
    const inHost = [...host.matchAll(/(?:^|[.-])(?=(.*))/g)].some((m) => m[1].startsWith(q))
    if (inHost || inTitle) hit = { host, target, title: h.title, kind: 'hit' }
  }
  return hit
}

/**
 * Where Enter goes. A chosen suggestion counts only while the list belongs to what the bar
 * says now: the list comes a moment after the key, and Enter pressed before it arrived took
 * the pick for an earlier letter.
 */
export function enterTarget(
  value: string,
  list: { forValue: string; targets: string[]; index: number }
): string | null {
  if (list.index >= 0 && list.forValue === value) return list.targets[list.index] ?? null
  const to = interpretOmnibox(value)
  return to && to.kind !== 'held' ? to.target : null
}
