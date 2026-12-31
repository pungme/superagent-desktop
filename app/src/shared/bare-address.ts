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
    return bareText(url)
  }
}

/** The same for every address inside a line of text (a log line, an error, a title). */
export function bareText(text: string): string {
  return text.includes('@') ? text.replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/?#\\"'<>]*@/gi, '$1') : text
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
