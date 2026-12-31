/** Downloads in the built-in browser: what is saved at once, what waits for the person, and the words. */

export interface DownloadRow {
  id: string
  name: string
  /** The site it came from. */
  from: string
  /** 'ask': nothing is kept until the person says so. */
  state: 'ask' | 'going' | 'paused' | 'done' | 'failed'
  got: number
  /** 0 when the site did not say. */
  total: number
  /** Can run programs: never opened from here, only shown in Finder. */
  risky: boolean
  /** The folder the person picked for it; without one it goes to Downloads. */
  where?: string
  /** Why it stopped, when there is more to say than that. */
  why?: string
  /** It is saved, but macOS's "from the web" mark did not take: macOS will not check it when it is opened. */
  unmarked?: boolean
  /** Not a download but the line for this many that were not started. */
  refused?: number
}

/** One page's downloads that wait or run, and everybody's: past these a new one is not started. */
export const MAX_OPEN_PER_PANE = 8
export const MAX_OPEN = 24
/** Finished rows kept in one pane's list (the files stay). */
export const MAX_FINISHED = 20

/** The browser a tab is in: one chat's tabs ("<project>::<chat>", "<project>::<chat>::t…"), or the desktop's. */
export const browserOf = (paneId: string): string =>
  paneId.startsWith('dtab-') ? 'desktop' : paneId.replace(/::t[^:]*$/, '')

const isOpen = (d: DownloadRow): boolean => d.state !== 'done' && d.state !== 'failed'

/**
 * Room for one more in a page: null, or whose downloads are in the way. What only waits for a yes in other
 * pages is never in the way of a file the person clicked, only of what a page or an agent starts.
 */
export function noRoomFor(mine: DownloadRow[], others: DownloadRow[], byPerson: boolean): 'here' | 'elsewhere' | null {
  const open = mine.filter(isOpen)
  if (open.length >= MAX_OPEN_PER_PANE) return 'here'
  const theirs = others.filter((d) => isOpen(d) && !(byPerson && d.state === 'ask'))
  return open.length + theirs.length >= MAX_OPEN ? 'elsewhere' : null
}

/** The one line a page has for all it was not allowed to start. */
export function refusedRow(old: DownloadRow | undefined, id: string, name: string, from: string, why: 'here' | 'elsewhere'): DownloadRow {
  const n = (old?.refused ?? 0) + 1
  return {
    id: old?.id ?? id,
    name: n === 1 ? name : `${n} downloads`,
    from,
    state: 'failed',
    got: 0,
    total: 0,
    risky: false,
    refused: n,
    why:
      why === 'here'
        ? 'Not started: this page has too many downloads open. Finish or cancel some, then try again'
        : 'Not started: too many downloads are open in other tabs and projects'
  }
}

/**
 * One click or key of the person's stands behind one download. The first takes it; what else the page starts
 * from the same press has to ask.
 */
export function createGestures(now: () => number = Date.now): (gesture: string | null) => boolean {
  const used = new Map<string, number>()
  const KEEP_MS = 60_000
  return (gesture) => {
    if (gesture === null) return false
    for (const [g, at] of used) if (now() - at > KEEP_MS) used.delete(g)
    if (used.has(gesture)) return false
    used.set(gesture, now())
    return true
  }
}

/** The place the person picked for one file of one page. */
export interface Choice {
  url: string
  path: string
  /** Unused by then, it is over: the site never sent the file. */
  until: number
}
export const CHOICE_MS = 60_000

/** An address as Chromium writes it, without the part after "#" (never sent). */
const plain = (url: string): string => {
  try {
    const u = new URL(url)
    if (u.protocol !== 'data:') u.hash = ''
    return u.href
  } catch {
    return url
  }
}

/** Takes the choice made for this download out of its page's list. `asked`: the address it began at, before redirects. */
export function takeChoice(choices: Choice[], asked: string | undefined, now: number): Choice | null {
  for (let i = choices.length - 1; i >= 0; i--) if (choices[i].until <= now) choices.splice(i, 1)
  const i = asked === undefined ? -1 : choices.findIndex((c) => plain(c.url) === plain(asked))
  return i < 0 ? null : choices.splice(i, 1)[0]
}

/** Files that run, install or change settings when opened, on macOS and Windows. */
const RISKY =
  /\.(app|dmg|pkg|mpkg|command|tool|sh|bash|zsh|csh|fish|terminal|scpt|scptd|applescript|workflow|action|jar|jnlp|mobileconfig|prefpane|kext|plugin|saver|qlgenerator|inetloc|webloc|fileloc|url|desktop|exe|msi|msix|appx|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|hta|cpl|lnk|reg|py|rb|pl|php|iso|img|xip|deb|rpm|crx|xpi)$/i

export const isRisky = (name: string): boolean => RISKY.test(name.replace(/[.\s]+$/, ''))

/** A site's name for a file, made safe: no folders, nothing hidden, nothing that reads as another type. */
export function safeName(raw: string): string {
  const name = raw
    // Letters that turn the writing direction round make "gpj.exe" read as "exe.jpg".
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[/\\:]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
  if (name.length <= 180) return name || 'download'
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ''
  return name.slice(0, 180 - ext.length) + ext
}

/** "report (1).pdf" when "report.pdf" is taken. */
export function freeName(name: string, taken: (name: string) => boolean): string {
  if (!taken(name)) return name
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let i = 1; ; i++) {
    const next = `${stem} (${i})${ext}`
    if (!taken(next)) return next
  }
}

/** Saved without a question only when the person just pressed something in a page they see, and it cannot run. */
export const waitsForPerson = (byPerson: boolean, risky: boolean): boolean => !byPerson || risky

export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes
  let i = -1
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000
    i++
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

export function downloadLine(d: DownloadRow): string {
  switch (d.state) {
    case 'ask': {
      const size = d.total ? ` (${sizeWords(d.total)})` : ''
      return d.risky
        ? `${d.name}${size} from ${d.from} can run programs on this Mac. Keep it?`
        : `${d.from} wants to save ${d.name}${size}`
    }
    case 'going':
    case 'paused': {
      const of = d.total ? `${sizeWords(d.got)} of ${sizeWords(d.total)}` : sizeWords(d.got)
      return d.state === 'paused' ? `Paused, ${of}` : of
    }
    case 'done':
      return d.unmarked
        ? `Saved in ${d.where ?? 'Downloads'}, but macOS will not check it: it could not be marked as from the web`
        : `Saved in ${d.where ?? 'Downloads'}, ${sizeWords(d.got)}`
    case 'failed':
      return d.why ?? 'The download stopped'
  }
}
