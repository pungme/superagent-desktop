import { createHash } from 'crypto'

/**
 * The person's zoom, one per site as in any browser: a tab that moves to another site takes that site's. Kept by
 * main itself (kv `browser:zooms`). Chromium's own list is no source: the scale of a screen frame lands in it too.
 */
export type Zooms = Record<string, number>
const MAX_KEPT = 300
const valid = (z: unknown): z is number => typeof z === 'number' && z >= 0.3 && z <= 3

/** What a zoom belongs to: the host (any port, as Chromium shares it), a local file by itself, or Superagent's own pages.
 *  The list is written down, so a file is in it as a short hash of its path, never the path. */
export function zoomSite(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.hostname
    if (u.protocol === 'file:') return `file ${createHash('sha256').update(u.pathname).digest('hex').slice(0, 16)}`
  } catch {
    // no address yet
  }
  return 'own pages'
}

/** The zoom kept for this site. Own entries only: a host can be called `constructor` or `__proto__`. */
export function zoomIn(zooms: Zooms | undefined, site: string): number | undefined {
  return zooms && Object.hasOwn(zooms, site) ? zooms[site] : undefined
}

/** The list with this zoom in it; 100% is not kept, and the oldest go first. */
export function withZoom(zooms: Zooms, site: string, zoom: number): Zooms {
  const rest = Object.entries(zooms).filter(([s]) => s !== site)
  if (zoom !== 1) rest.push([site, zoom])
  return Object.fromEntries(rest.slice(-MAX_KEPT))
}

export function parseZooms(raw: string | null | undefined): Zooms {
  try {
    const all: unknown = JSON.parse(raw ?? '{}')
    if (!all || typeof all !== 'object' || Array.isArray(all)) return {}
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, number] => valid(e[1])))
  } catch {
    return {}
  }
}
