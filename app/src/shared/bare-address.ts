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
    // No address (`http://user:a#b@site/`): where the password ends cannot be told, so all before the last @ goes.
    return url.replace(/^(\s*[a-z][a-z\d+.-]*:\/\/).*@/is, '$1')
  }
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

const TABS = /^(browserTabs:|cove\.desktopTabs$)/

/** What the window saves about its pages (localStorage, mirrored in `kv`), without them. */
export function bareSaved(key: string, value: string): string {
  if (key.startsWith('paneUrl:')) return bareAddress(value)
  if (!TABS.test(key) || !value.includes('@')) return value
  try {
    let changed = false
    const tabs = (JSON.parse(value) as { initialUrl?: unknown }[]).map((t) => {
      if (typeof t?.initialUrl !== 'string') return t
      const initialUrl = bareAddress(t.initialUrl)
      if (initialUrl === t.initialUrl) return t
      changed = true
      return { ...t, initialUrl }
    })
    return changed ? JSON.stringify(tabs) : value
  } catch {
    return bareText(value)
  }
}
