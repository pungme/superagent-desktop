import { bareSearched, bareText, bareTitle } from './bare-address'

/**
 * The built-in browser's history and bookmarks: what may be written down, and how days and time ranges read.
 * The store is main/browser-library.ts, the panel components/BrowserLibrary.tsx.
 */
/** Everything a person browsed or kept: the tables (main/browser-library.ts), for a reset and left out of data copies. */
export const LIBRARY_TABLES = ['history', 'history_visits', 'bookmarks', 'bookmark_folders']

export interface VisitRow {
  /** The visit's own number; with `at` the place to go on from. */
  id: number
  url: string
  title: string
  at: number
}
export interface Bookmark {
  id: string
  url: string
  title: string
  folderId: string | null
  createdAt: number
}
export interface BookmarkFolder {
  id: string
  name: string
}
export interface Bookmarks {
  bookmarks: Bookmark[]
  folders: BookmarkFolder[]
}

/** Longer is not an address a person goes back to (a page packed into its own link). */
const MAX_ADDRESS = 4000
export const MAX_TITLE = 300
export const MAX_FOLDER = 60

/** A sign-in handed back in the address: whoever has it is signed in. */
const SIGN_IN = /[#&?](access_token|id_token)=/i

/** The address as it may be saved: a web page's, without the name, password or sign-in one can carry. Null: not saved. */
export function savedAddress(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_ADDRESS) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    u.username = ''
    u.password = ''
    if (SIGN_IN.test(u.hash)) u.hash = ''
    // A login that was searched for is in the search's address.
    return bareSearched(u.href)
  } catch {
    return null
  }
}

/** The page's name as it may be saved: a search's is the words searched for. */
export const savedTitle = (raw: string, title: string): string =>
  (URL.canParse(raw) && bareSearched(new URL(raw).href) !== new URL(raw).href ? bareTitle(title) : bareText(title)).slice(0, MAX_TITLE)

export const hostOf = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Midnight at the start of the day `at` is in, on this Mac's clock. */
export function dayStart(at: number): number {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
/** The next midnight. Not + 24 h: two days a year are 23 or 25 hours long. */
export function dayEnd(at: number): number {
  const d = new Date(dayStart(at))
  d.setDate(d.getDate() + 1)
  // Where the clock changes at midnight a day starts at 1:00, and the next one does not.
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function dayLabel(day: number, now = Date.now(), locale?: string): string {
  const date = new Date(day).toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(new Date(day).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' })
  })
  if (dayStart(now) === day) return `Today, ${date}`
  if (dayStart(dayStart(now) - 1) === day) return `Yesterday, ${date}`
  return date
}

export interface HistoryDay {
  day: number
  rows: VisitRow[]
}
/** Visits, newest first, as days: a page opened five times in a day is one row, at its last time. */
export function byDay(visits: readonly VisitRow[]): HistoryDay[] {
  const days: HistoryDay[] = []
  let seen = new Set<string>()
  for (const v of visits) {
    const day = dayStart(v.at)
    let last = days[days.length - 1]
    if (last?.day !== day) {
      days.push((last = { day, rows: [] }))
      seen = new Set()
    }
    if (seen.has(v.url)) continue
    seen.add(v.url)
    last.rows.push(v)
  }
  return days
}

export const CLEAR_RANGES = [
  { id: 'hour', label: 'Last hour', said: 'from the last hour' },
  { id: 'today', label: 'Today', said: 'from today' },
  { id: 'week', label: 'Last 7 days', said: 'from the last 7 days' },
  { id: 'month', label: 'Last 4 weeks', said: 'from the last 4 weeks' },
  { id: 'all', label: 'Everything', said: 'you have ever opened here' }
] as const
export type ClearRange = (typeof CLEAR_RANGES)[number]['id']

export function clearSince(range: ClearRange, now = Date.now()): number {
  if (range === 'hour') return now - 3_600_000
  if (range === 'today') return dayStart(now)
  if (range === 'week') return now - 7 * 86_400_000
  if (range === 'month') return now - 28 * 86_400_000
  return 0
}
