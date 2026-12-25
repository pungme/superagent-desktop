import { isLoopbackHost, originAllowed, originOf, siteOf, type LoginMeta } from './logins'

/**
 * The person at a sign-in page in the built-in browser: which saved logins are
 * offered at the field, and for which frame. Pure rules (main/login-hand.ts does
 * the work).
 *
 * The site is always the real origin of the frame that HOLDS the form, as the
 * browser reports it (WebFrameMain.origin), never an address the page names.
 */

/** One frame, from the browser: the form's own first, the page's top last. */
export interface FrameLink {
  /** WebFrameMain.origin: 'null' for a sandboxed frame. */
  origin: string
  url: string
  /** The renderer process the frame lives in. */
  pid: number
}

export type OfferSite =
  | {
      ok: true
      origin: string
      /** The page around the frame, when the form is in a frame of another origin. */
      inside: string | null
    }
  | { ok: false; why: 'no-site' | 'opaque-frame' | 'other-site-around' }

/** The last two labels are the same (a first filter only: see framedBySameSite). */
function sameTail(a: string, b: string): boolean {
  const tail = (h: string): string | null => {
    const l = h.toLowerCase().split('.')
    if (l.length < 2 || l.some((x) => !x) || /^\d+$/.test(l[l.length - 1])) return null
    return l.slice(-2).join('.')
  }
  const t = tail(a)
  return t !== null && t === tail(b)
}

/**
 * May a sign-in form in `frame` be served while `around` is a page above it?
 * Same origin: yes. Otherwise only within one site (idmsa.apple.com inside
 * appstoreconnect.apple.com), and "one site" is Chromium's own answer: with site
 * isolation a renderer process is locked to one registrable domain by the public
 * suffix list, so two *.github.io or *.co.uk sites never share one. Both must
 * hold: the names' tail and the shared process.
 */
export function framedBySameSite(frame: FrameLink, around: FrameLink): boolean {
  if (frame.origin === around.origin) return true
  let f: URL
  let a: URL
  try {
    f = new URL(frame.origin)
    a = new URL(around.origin)
  } catch {
    return false
  }
  if (f.protocol !== a.protocol) return false
  if (!(frame.pid > 0) || frame.pid !== around.pid) return false
  if (isLoopbackHost(f.hostname)) return f.hostname === a.hostname
  return f.protocol === 'https:' && sameTail(f.hostname, a.hostname)
}

/** The site a form in this frame belongs to, or why nothing is offered (or saved) there. */
export function offerSite(chain: FrameLink[]): OfferSite {
  const frame = chain[0]
  if (!frame) return { ok: false, why: 'no-site' }
  // Sandboxed, about:blank, srcdoc, data: a document whose address and origin do not
  // agree is one another page wrote.
  if (chain.length > 1 && frame.origin === 'null') return { ok: false, why: 'opaque-frame' }
  if (!originAllowed([frame.origin], frame.url))
    return { ok: false, why: chain.length > 1 ? 'opaque-frame' : 'no-site' }
  for (const around of chain.slice(1)) {
    if (originOf(around.url) !== around.origin || !framedBySameSite(frame, around))
      return { ok: false, why: 'other-site-around' }
  }
  const top = chain[chain.length - 1]
  return {
    ok: true,
    origin: frame.origin,
    inside: top.origin === frame.origin ? null : siteOf(top.origin)
  }
}

export interface OfferRow {
  id: string
  username: string
  name: string
}

/** The logins saved for exactly this origin, last used first. No secret in them. */
export function offerRows(logins: LoginMeta[], origin: string): OfferRow[] {
  return logins
    .filter((l) => originAllowed(l.origins, origin))
    .sort((a, b) => (b.lastUsedAt ?? b.updatedAt) - (a.lastUsedAt ?? a.updatedAt))
    .map((l) => ({ id: l.id, username: l.username, name: l.name }))
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export const KEY_SIZE = 28
const GAP = 4
const EDGE = 8

/**
 * Where the offer goes, in the page view's own points: the key beside the field
 * (inside its right end when there is no room), the list under it (above when
 * there is none below). null when the field is scrolled out of sight.
 */
export function placeOffer(
  field: Box,
  view: { width: number; height: number },
  mode: 'key' | 'list',
  listHeight = 0
): Box | null {
  const midY = field.y + field.height / 2
  const right = field.x + field.width
  if (midY < 4 || midY > view.height - 4 || right < 24 || field.x > view.width - 24) return null
  if (view.width < 240 || view.height < 160) return null
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
  if (mode === 'key') {
    const outside = right + 6
    const x = outside + KEY_SIZE + EDGE <= view.width ? outside : right - KEY_SIZE - 6
    return {
      x: Math.round(clamp(x, 0, view.width - KEY_SIZE)),
      y: Math.round(clamp(midY - KEY_SIZE / 2, 0, view.height - KEY_SIZE)),
      width: KEY_SIZE,
      height: KEY_SIZE
    }
  }
  const width = Math.round(clamp(field.width, 280, Math.min(380, view.width - 2 * EDGE)))
  const height = Math.round(Math.min(listHeight, view.height - 2 * EDGE))
  const below = field.y + field.height + GAP
  const above = field.y - GAP - height
  const y = below + height + EDGE <= view.height || above < EDGE ? below : above
  return {
    x: Math.round(clamp(field.x, EDGE, view.width - width - EDGE)),
    y: Math.round(clamp(y, EDGE, view.height - height - EDGE)),
    width,
    height
  }
}
