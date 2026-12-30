import { sectionLabel } from './settings-index'
import { searchSettings, type SearchHas, type SearchHit } from './settings-search'

/** The settings the quick search (⌘K) shows: the search in Settings, over the same list. */

/** The best few; the rest are a more exact word away. */
export const MAX_SETTINGS = 6
/** Longer than this is a message for the Conductor, not the name of a setting. */
const MAX_WORDS = 12

export function paletteSettings(query: string, has: SearchHas): SearchHit[] {
  const q = query.trim()
  if (q.length < 2 || q.split(/\s+/).length > MAX_WORDS) return []
  return searchSettings(q, has).slice(0, MAX_SETTINGS)
}

/**
 * Where the Settings section stands among the palette's, on their scale (plainScore): a setting named
 * exactly like the query goes above everything that does not start with it; any other match stays
 * below a chat, project or action holding the query, and above letters scattered through a title.
 */
export function settingsSectionScore(hits: SearchHit[], query: string): number {
  const q = query.trim().toLowerCase()
  if (hits[0]?.title.toLowerCase() === q) return 499
  return q.length >= 3 ? 200 : 0
}

/** "Settings › General › Look": where a result lives. */
export function settingPlace(hit: SearchHit): string {
  if (!hit.setting) return 'Settings'
  const page = sectionLabel(hit.section)
  const group = hit.place.startsWith(`${page} · `) ? hit.place.slice(page.length + 3) : ''
  return ['Settings', page, group].filter(Boolean).join(' › ')
}
