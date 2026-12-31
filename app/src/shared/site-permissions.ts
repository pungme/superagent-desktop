/**
 * What a website in the built-in browser may use, and who says so.
 *
 * Electron says yes to everything a page asks for unless told otherwise, and nothing told it: any page
 * could read the clipboard, the location and (once dictation had it) listen to the microphone without a
 * word (found 2026-12-30). Now the harmless things go through, what Chrome asks about is asked of the
 * person, and everything else is refused. An agent never answers.
 */

export type SiteKind = 'location' | 'notifications' | 'clipboard' | 'microphone' | 'files' | 'app'
export type Remembered = 'allow' | 'block'

export type PermissionRule = { do: 'allow' } | { do: 'refuse' } | { do: 'ask'; kind: SiteKind }

export interface PermissionDetails {
  mediaTypes?: string[]
  mediaType?: string
  externalURL?: string
  fileAccessType?: string
}

const ALLOW: PermissionRule = { do: 'allow' }
const REFUSE: PermissionRule = { do: 'refuse' }

export function permissionRule(permission: string, d: PermissionDetails = {}): PermissionRule {
  switch (permission) {
    // As in Chrome: a click in the page is all these need (Esc leaves full screen and gives the pointer back).
    case 'fullscreen':
    case 'pointerLock':
    case 'clipboard-sanitized-write':
    case 'mediaKeySystem':
    // Cookies of an embedded sign-in: the browser lets these through anyway.
    case 'storage-access':
    case 'top-level-storage-access':
      return ALLOW
    case 'geolocation':
      return { do: 'ask', kind: 'location' }
    case 'notifications':
      return { do: 'ask', kind: 'notifications' }
    case 'clipboard-read':
      return { do: 'ask', kind: 'clipboard' }
    case 'media': {
      // The app has no camera entitlement: asking would promise what macOS refuses.
      const types = d.mediaTypes ?? (d.mediaType ? [d.mediaType] : [])
      return types.length > 0 && types.every((t) => t === 'audio')
        ? { do: 'ask', kind: 'microphone' }
        : REFUSE
    }
    case 'fileSystem':
      // Reading: the person picked the file in macOS's own window.
      return d.fileAccessType === 'readable' ? ALLOW : { do: 'ask', kind: 'files' }
    case 'openExternal':
      return { do: 'ask', kind: 'app' }
    default:
      return REFUSE
  }
}

/** These are asked each time: a remembered yes would cover files and programs nobody was asked about. */
export const canRemember = (kind: SiteKind): boolean => kind !== 'files' && kind !== 'app'

/** The site a grant belongs to, or null for what is not a site (a file, a data: page). */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null
  } catch {
    return null
  }
}

export interface Ask {
  title: string
  /** Shown only when there is more to say than the title. */
  detail?: string
}

/** "zoom.us" from its address; the port only when it is not the usual one. */
export function siteName(origin: string): string {
  try {
    return new URL(origin).host.replace(/^www\./, '')
  } catch {
    return origin
  }
}

const cut = (s: string, n = 60): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function askWords(origin: string, kind: SiteKind, about?: string): Ask {
  const site = siteName(origin)
  switch (kind) {
    case 'location':
      return { title: `${site} wants to know where you are` }
    case 'notifications':
      return { title: `${site} wants to send you notifications` }
    case 'clipboard':
      return {
        title: `${site} wants to read what you copied`,
        detail: 'Everything you copy while it is open, passwords included.'
      }
    case 'microphone':
      return { title: `${site} wants to use the microphone` }
    case 'files':
      return { title: `${site} wants to change a file on this Mac`, detail: about && cut(about) }
    case 'app':
      return { title: `${site} wants to open another app`, detail: about && cut(about) }
  }
}

export const KIND_LABEL: Record<SiteKind, string> = {
  location: 'Location',
  notifications: 'Notifications',
  clipboard: 'Reading what you copied',
  microphone: 'Microphone',
  files: 'Changing files',
  app: 'Opening other apps'
}

export type SiteGrants = Record<string, Partial<Record<SiteKind, Remembered>>>

/** The kept answers, or none when they cannot be read: no answer means asking again. */
export function parseGrants(raw: string | null | undefined): SiteGrants {
  if (!raw) return {}
  try {
    const all = JSON.parse(raw) as unknown
    if (!all || typeof all !== 'object' || Array.isArray(all)) return {}
    const out: SiteGrants = {}
    for (const [site, kinds] of Object.entries(all as Record<string, unknown>)) {
      if (siteOf(site) !== site || !kinds || typeof kinds !== 'object') continue
      const kept: Partial<Record<SiteKind, Remembered>> = {}
      for (const [k, v] of Object.entries(kinds as Record<string, unknown>))
        if (k in KIND_LABEL && canRemember(k as SiteKind) && (v === 'allow' || v === 'block'))
          kept[k as SiteKind] = v
      if (Object.keys(kept).length) out[site] = kept
    }
    return out
  } catch {
    return {}
  }
}

export function withGrant(
  all: SiteGrants,
  site: string,
  kind: SiteKind,
  value: Remembered | null
): SiteGrants {
  const { [kind]: _old, ...rest } = all[site] ?? {}
  const next = value && canRemember(kind) ? { ...rest, [kind]: value } : rest
  const { [site]: _site, ...others } = all
  return Object.keys(next).length ? { ...others, [site]: next } : others
}
