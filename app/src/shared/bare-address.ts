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

/** An address the browser can open, with a login in it. */
export const hasLogin = (url: string): boolean => URL.canParse(url) && bareAddress(url) !== url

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

/** Parts of a search that have a : and an @ and are no login: `site:x.test @me`, 10:30, an address without one. */
const HARMLESS = new RegExp(
  '(^|\\s)(?:' +
    [
      // Google's own words, but `to:password@host` is somebody called "to".
      // Nor two @ with a / between them: which site is meant cannot be told.
      `(?:${NO_NAME}):(?!\\S*(?:@|%40)[^\\s.]*(?:\\s|$))(?!\\S*@\\S*[/?#\\\\]\\S*@)\\S+`,
      // `from:@nasa`, `site:medium.com/@me`: an @ with nothing before it but a site's path; no other @ after it.
      `(?:${NO_NAME}):(?:[\\w-]+(?:\\.[\\w-]+)+/(?:[^\\s@%]*/)?)?@[^\\s@%]*(?=\\s|$)(?![^]*(?:@|%40))`,
      '\\d{1,2}:\\d\\d(?=\\s|$)',
      'https?://[^\\s:@/?#]+(?=[/?#\\s]|$)\\S*',
      'localhost:\\d{1,5}/\\S*',
      // `joe.smith:12/x pw@host` begins as an address with a port does: only with no @ after it but a path's own (/@x).
      '[\\w-]+(?:\\.[\\w-]+)+:\\d{1,5}/(?![^]*[^\\s/]\\s*(?:@|%40))\\S*'
    ].join('|') +
    ')',
  'gi'
)
/**
 * Words that may hold a login, however it is written (`joe:my pw@host`, `joe:pw%40host`, `CORP/joe:pw@`): a : with an
 * @ anywhere after it. It takes other words along (an error with a package's name), so the person is asked (omnibox.ts).
 */
export const maybeLogin = (words: string): boolean => /:.*(?:@|%40)/s.test(words.replace(HARMLESS, '$1'))

/** Words for a search engine: never a login, whatever it stands between. */
export function bareSearch(words: string): string {
  const bare = bareText(words).replace(LOGIN, '$1')
  // One word, so all of it is the login: what is after it stays.
  return /\s/.test(bare.trim()) || !maybeLogin(bare) ? bare : bare.replace(/^.*(?:@|%40)/s, '')
}

/**
 * Words with a login in them that go to a search all the same, or are kept: a saved search's title
 * (`joe:12345/pw@host - Google Search`), what is selected on a page. Sooner too much gone than too little.
 */
export function bareTitle(title: string): string {
  const bare = bareSearch(title)
  return maybeLogin(bare) ? bare.replace(/^.*(?:@|%40)/s, '') : bare
}

/**
 * A / ? # or \ in a login may be where the site ends, and an @ after it part of the page: `joe:q#pw@a.test/x@b.test`
 * read one way sends the password to b.test. So a login with one in it goes to no site by itself. Written %2F it can.
 */
const MAY_END_SITE = /[/?#\\]/
/** An address begun without its slashes: `https:joe:pw@host` is not somebody called "https". */
const BEGUN = /^(?:(?:https?)?\s*:?\s*\/\/|https?\s*:\s*\/?)/i

/** `name:password@host` typed as an address without http://, as one; null when it is something else. */
export function typedLogin(words: string): string | null {
  const s = words.trim()
  if (/\s/.test(s) || !s.replace(LOGIN, '').trim() || s.replace(LOGIN, '') === s || BEGUN.test(s)) return null
  const at = s.lastIndexOf('@')
  const plain = `http://${s}`
  if (MAY_END_SITE.test(s.slice(0, at)) || !URL.canParse(plain)) return null
  // As for an address typed without a login: this Mac and names without a dot are not https.
  if (isVersion(s.slice(at + 1))) return null
  // `python:3.12@bookworm`: the same shape as a login, so the person says which (loginIn).
  if (/^\d+(\.\d+)+$/.test(s.slice(s.indexOf(':') + 1, at)) && !s.slice(at).includes('.')) return null
  return isNear(new URL(plain).hostname) ? plain : `https://${s}`
}
/** `npm:react@18` is a version, not a site. */
const isVersion = (host: string): boolean => /^[\d.]+$/.test(host) && !/^\d+(\.\d+){3}$/.test(host)
const isNear = (hostname: string): boolean => !hostname.includes('.') || /^[\d.]+$/.test(hostname)

/**
 * The login in words that were held back (maybeLogin), as an address that signs in with it: the name and password
 * written so that no part of them can be taken for the site or the page. Null where the site cannot be told for
 * certain; then nobody is told to open it.
 */
export function loginIn(words: string): string | null {
  const s = words.trim()
  if (/[\r\n]/.test(s)) return null
  // `http//`, `http ://`, `://`, `//`, `http:`: an address begun wrongly.
  const begun = BEGUN.exec(s)?.[0] ?? ''
  const rest = s.slice(begun.length)
  const mark = [...rest.matchAll(/@|%40/g)].filter((m, _i, all) => m[0] === '@' || !all.some((x) => x[0] === '@')).at(-1)
  if (!mark) return null
  // ` @ ` between other words (`10:30am @ cafe`) is no login's.
  if (/^\s.+\s$/s.test(rest.slice(mark.index - 1, mark.index + mark[0].length + 1))) return null
  const who = rest.slice(0, mark.index)
  // The @ itself was written %40: so may the rest be.
  if (MAY_END_SITE.test(mark[0] === '@' ? who : who.replace(/%(2f|3f|23|5c)/gi, '/'))) return null
  const colon = who.indexOf(':')
  const name = who.slice(0, colon).trim()
  const password = who.slice(colon + 1).trim()
  // Other words before the name, or a second login or address inside: not told apart for certain.
  if (colon < 0 || !name || !password || /[\s@<>"'(]/.test(name) || (/\s/.test(password) && password.includes('@')))
    return null
  const to = rest.slice(mark.index + mark[0].length).trim()
  const [, host = ''] = /^(\[[\da-f:.]+\]|[\p{L}\p{N}](?:[\p{L}\p{N}.-]*[\p{L}\p{N}])?)(?::\d{1,5})?(?:[/?#]\S*)?$/iu.exec(to) ?? []
  if (!host || isVersion(host)) return null
  const at = (scheme: string): string => `${scheme}://${encodeURIComponent(name)}:${encodeURIComponent(password)}@${to}`
  if (!URL.canParse(at('http'))) return null
  const scheme = /^https?/i.exec(begun)?.[0].toLowerCase()
  return at(scheme ?? (isNear(new URL(at('http')).hostname) ? 'http' : 'https'))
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
