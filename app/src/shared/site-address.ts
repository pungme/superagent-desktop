/** Whether what is typed on a page is private on its way. One answer for the lock, the site menu and pop-ups. */
export type Connection = 'secure' | 'local' | 'open'

/**
 * This Mac itself, by the host name as the browser reads it (URL lowercases it and writes 127.1 and 0x7f.1 out).
 * Never by how the address begins: "localhost.example.com" and "127.0.0.1.example.com" are somebody's site.
 */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/\.$/, '')
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '[::1]' ||
    h === '0.0.0.0' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  )
}

/** Null: not a website. */
export function connectionOf(url: string): Connection | null {
  try {
    const u = new URL(url)
    if (u.protocol === 'https:') return 'secure'
    if (u.protocol !== 'http:') return null
    return isLocalHost(u.hostname) ? 'local' : 'open'
  } catch {
    return null
  }
}

/** What a pop-up's bar says: the site it is on now. The page's own title never comes into it. */
export interface PopupAddress {
  /** The site, or words when there is none. */
  site: string
  /** The part after the site; without what follows "?", which can hold a sign-in's secrets. */
  path: string
  connection: Connection | null
}

export function popupAddress(url: string, openedBy: string): PopupAddress {
  let u: URL | null
  try {
    u = new URL(url)
    // blob:https://shop.example/… was made by that site.
    if (u.protocol === 'blob:') u = new URL(u.origin)
  } catch {
    u = null
  }
  const connection = u && connectionOf(u.href)
  if (u && connection)
    return { site: u.host, path: u.pathname === '/' ? '' : u.pathname, connection }
  const empty = !url || url.startsWith('about:')
  return {
    site: empty && openedBy ? `Blank page from ${openedBy}` : empty ? 'Blank page' : 'Not a website',
    path: '',
    connection: null
  }
}
