/**
 * Where a Done agent's work shipped, in a few words for its card (2026-12-01: "Done · in beta.87",
 * "Done · in TestFlight 233", "Done · ships next beta", "Done · live"). Pure: main reads the facts
 * from git (main/ship-facts.ts), this says them.
 */

/** One repository the agent changed, and where its newest commit there stands. */
export interface RepoShip {
  /** Its newest commit is on the up-to-date main (null: could not tell). */
  onMain: boolean | null
  /** The newest release tag that contains it ("v2.1.3-beta.87"), or null. */
  tag?: string | null
  /** The repo has release tags at all; the newest one (for "ships next beta"). */
  latestTag?: string | null
  /** The newest TestFlight build that contains it: "233", or "build of 27 Dec" when no number is known. */
  testflight?: string | null
  /** The repo has TestFlight builds at all. */
  testflightRepo?: boolean
  /** Every file it changed is the website (a GitHub Pages docs/ folder): live once on main. */
  webOnly?: boolean
}

/** "v2.1.3-beta.87" → "beta.87"; "v2.1.4" → "2.1.4"; "8.9.66" → "8.9.66". */
export function releaseWord(tag: string): string {
  const t = tag.replace(/^v/, '')
  const pre = /^\d+(?:\.\d+)*-(.+)$/.exec(t)
  return pre ? pre[1] : t
}

function prerelease(tag: string): boolean {
  return /-/.test(tag.replace(/^v/, ''))
}

/** One repository's words. */
export function repoWords(r: RepoShip): string | null {
  if (r.onMain !== true) return null
  if (r.webOnly) return 'live'
  if (r.tag) return `in ${releaseWord(r.tag)}`
  if (r.testflight != null) return `in TestFlight ${r.testflight}`
  if (r.latestTag) return prerelease(r.latestTag) ? 'ships next beta' : 'ships next release'
  if (r.testflightRepo) return 'ships next TestFlight'
  return 'on main'
}

/**
 * All of an agent's repositories in one phrase: "in beta.87 and TestFlight 233", "ships next beta",
 * "live". Null when nothing is known, or when any part is not on main (that agent is not done).
 */
export function shipWords(parts: RepoShip[]): string | null {
  if (!parts.length || parts.some((p) => p.onMain !== true)) return null
  const words = [...new Set(parts.map(repoWords).filter((w): w is string => !!w))]
  if (!words.length) return null
  const ins = words.filter((w) => w.startsWith('in '))
  const rest = words.filter((w) => !w.startsWith('in '))
  const joined = [
    ...(ins.length ? ['in ' + ins.map((w) => w.slice(3)).join(' and ')] : []),
    ...rest
  ]
  return joined.join(' · ')
}

/** Commit ids an agent named in its report ("pushed as `dc922103`", "iOS a1f8d2e"). */
export function commitIdsIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/(?<![\w/.#-])([0-9a-f]{7,12})(?![\w-])/g)) {
    const id = m[1]
    // A word of hex letters only ("deadbeef", "facade") or digits only (a number) is not a commit.
    if (/[a-f]/.test(id) && /\d/.test(id)) out.add(id)
  }
  return [...out].slice(0, 12)
}
