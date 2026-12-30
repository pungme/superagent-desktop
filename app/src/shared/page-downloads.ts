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
      return `Saved in Downloads, ${sizeWords(d.got)}`
    case 'failed':
      return 'The download stopped'
  }
}
