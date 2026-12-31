/**
 * An address without the name and password in it (`http://user:password@site/`).
 *
 * Typed that way it signs the person in, and Chromium keeps the whole of it as the page's
 * address. Nothing we show, save, log or tell an agent may hold it: the page is loaded with
 * the address as typed, and everything else gets this.
 */
export function bareAddress(url: string): string {
  if (!url.includes('@')) return url
  try {
    const u = new URL(url)
    // Untouched when there is nothing to take out: parsing would rewrite the spelling.
    if (!u.username && !u.password) return url
    u.username = ''
    u.password = ''
    return u.href
  } catch {
    // No address (`http://user:a#b@site/`), so where the password ends cannot be told. Before the first / with an @ in
    // it, up to that @; with a : that is no port, the password has the /, and all before the last @ goes.
    const [, scheme, rest] = /^(\s*[a-z][a-z\d+.-]*:\/\/)(.*)$/is.exec(url) ?? []
    if (!rest) return url
    const host = rest.split('/')[0]
    if (host.includes('@')) return scheme + rest.slice(host.lastIndexOf('@') + 1)
    return !host.startsWith('[') && /:(?!\d*$)/.test(host) ? scheme + rest.slice(rest.lastIndexOf('@') + 1) : url
  }
}

/**
 * One spelling of an address, to compare it with another: links, tabs, typing and the browser itself write it
 * differently (`|` or `%7C`, with or without a name and password). Not an address to open.
 */
export function addressKey(url: string): string {
  const bare = bareAddress(url)
  const href = URL.canParse(bare) ? new URL(bare).href : bare
  return href.replace(/%([\da-f]{2})/gi, (_all, hex) => String.fromCharCode(parseInt(hex, 16)))
}

/** The same for every web address inside a text (a title, an error, a log line); `ssh://git@host` stays. */
export function bareText(text: string): string {
  return text.includes('@') ? text.replace(/(https?:\/\/)[^\s/?#\\"'<>]*@/gi, '$1') : text
}

/** An address for a log line, cut short. What does not parse is not written: it may hold a password anywhere. */
export function loggedAddress(url: string, max: number): string {
  return URL.canParse(url) ? bareAddress(url).slice(0, max) : '(not an address)'
}

/** Lines logged by an older version: also addresses that did not parse, and ones cut off inside the password. */
export function bareLog(text: string): string {
  return bareText(
    text
      // A login that was searched for, also when the line was cut inside it.
      .replace(/(https?:\/\/(?:[\w-]+\.)*google\.\S*?(?:=|%3D))([^&\s%]+%(?:25)?3A(?!%(?:25)?2F)[^&\s]*)/gi, (all, head, words) =>
        /%(25)?40/.test(words) || !/[+]|%20/.test(words) ? `${head}…` : all
      )
      .replace(/(https?:\/\/)[^\s/?#@:[]+:(?!\d{1,5}(?:[/?#\s]|$))\S*@/gi, '$1')
      .replace(/(https?:\/\/)[^\s/?#@:[]+:(?!\d{1,5}(?:[/?#\s]|$))[^\s@]*$/gim, '$1…')
  )
}

/** What a script read on a page (document.URL), without that page's own name and password. */
export function withoutOwnLogin(text: string, pageUrl: string): string {
  if (!pageUrl.includes('@') || !URL.canParse(pageUrl)) return text
  const u = new URL(pageUrl)
  if (!u.username && !u.password) return text
  const login = u.password ? `${u.username}:${u.password}@` : `${u.username}@`
  return text.split(`//${login}`).join('//')
}

/** Words before a colon that are not a user name: `mailto:a@b.test`, and Google's own (`site:x@y`). */
const NO_NAME = 'mailto|xmpp|sip|site|from|to|intitle|inurl|intext|filetype'
/** `name:password@host` without http://, also inside other words; not `host:8080/@x` nor `scheme://`. */
const LOGIN = new RegExp(`(^|\\s)(?!(?:${NO_NAME}):)[^\\s:@/?#]+:(?!//|\\d{1,5}/)\\S+@(?=[^\\s@])`, 'gi')

/** Words for a search engine: never a login, whatever it stands between. */
export function bareSearch(words: string): string {
  return bareText(words).replace(LOGIN, '$1')
}

/** `name:password@host` typed as an address without http://, as one; null when it is something else. */
export function typedLogin(words: string): string | null {
  const s = words.trim()
  if (/\s/.test(s) || bareSearch(s) === s || s.includes('://')) return null
  // A # or / in the password would end the address early: written so that it does not.
  const at = s.lastIndexOf('@')
  const colon = s.indexOf(':')
  const whole = (scheme: string): string | null => {
    for (const a of [
      `${scheme}://${s}`,
      `${scheme}://${encodeURIComponent(s.slice(0, colon))}:${encodeURIComponent(s.slice(colon + 1, at))}@${s.slice(at + 1)}`
    ])
      if (URL.canParse(a) && new URL(a).username) return a
    return null
  }
  const plain = whole('http')
  if (!plain) return null
  // As for an address typed without a login: this Mac and names without a dot are not https.
  const { hostname } = new URL(plain)
  const near = !hostname.includes('.') || /^[\d.]+$/.test(hostname)
  return near ? plain : whole('https')
}

/** A saved Google address, from when such a login was searched for; and that page's title. */
export function bareSearched(url: string): string {
  if (!/^https?:\/\/([\w-]+\.)*google\.[a-z.]+\//i.test(url) || !URL.canParse(url)) return url
  const u = new URL(url)
  let changed = false
  for (const [key, value] of [...u.searchParams]) {
    // The "are you a robot" and consent pages carry the search's own address.
    const bare = /^https?:\/\//i.test(value) ? bareSearched(value) : bareSearch(value)
    if (bare === value) continue
    u.searchParams.set(key, bare)
    changed = true
  }
  return changed ? u.href : url
}
/** Everything that may be kept of an address saved by an older version. */
export const bareKept = (url: string): string => bareSearched(bareAddress(url))

const TABS = /^(browserTabs:|cove\.desktopTabs$)/

/** What the window saves about its pages (localStorage, mirrored in `kv`), without them. */
export function bareSaved(key: string, value: string): string {
  if (key.startsWith('paneUrl:')) return bareKept(value)
  if (!TABS.test(key) || !/@|%40|%2540/.test(value)) return value
  try {
    let changed = false
    const tabs = (JSON.parse(value) as { initialUrl?: unknown }[]).map((t) => {
      if (typeof t?.initialUrl !== 'string') return t
      const initialUrl = bareKept(t.initialUrl)
      if (initialUrl === t.initialUrl) return t
      changed = true
      return { ...t, initialUrl }
    })
    return changed ? JSON.stringify(tabs) : value
  } catch {
    return bareText(value)
  }
}
