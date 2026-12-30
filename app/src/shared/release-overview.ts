/**
 * What is on a project's main but in no build yet (2026-12-09, the person: "Conductor should have
 * overview on stuff like this, one is not released yet, do you want to release etc. Right now it's
 * too stupid"). Pure: main/release-overview.ts reads git, this says it. Main's state block carries
 * the lines, so the Conductor itself raises "this is not released yet, release it?" once, as an ask
 * block, and never releases without a yes (the safety floor still holds).
 */

/** One repository whose main has moved past its last release. */
export interface RepoUnreleased {
  /** The repository's folder name. */
  repo: string
  /** "beta.4", "2.1.4", "TestFlight 240", "TestFlight build of 27 Dec (d86a4d5)": the last release it has. */
  since: string
  /** 'tag' (desktop-style release tags) or 'testflight' (iOS builds). */
  kind: 'tag' | 'testflight'
  /** Commits on main after it. */
  count: number
  /** Newest first, one line each, bookkeeping left out. */
  subjects: string[]
  /** Author time of the newest one, in ms. */
  newestAt?: number
  /** A build of a newer commit that runs now, or failed: not released either way. */
  build?: { sha: string; state: 'running' | 'failed' }
}

/** Release bookkeeping is not work: version bumps, notes, CI's own commits. */
export function isBookkeeping(subject: string): boolean {
  const s = subject.trim()
  return (
    /\[skip ci\]/i.test(s) ||
    /^v?\d+\.\d+\.\d+(-[\w.]+)?$/.test(s) ||
    /\bbuild \d+ for (TestFlight|App Store)/i.test(s) ||
    /^Merge (branch|pull request|remote-tracking)/i.test(s)
  )
}

/** "v2.1.4-beta.4" → "beta.4"; "v2.1.4" → "2.1.4". */
export function sinceWord(tag: string): string {
  const t = tag.replace(/^v/, '')
  const pre = /^\d+(?:\.\d+)*-(.+)$/.exec(t)
  return pre ? pre[1] : t
}

/** The kind of release a project of this repo would cut next: a beta by default. */
export function nextReleaseWord(r: RepoUnreleased): string {
  if (r.kind === 'testflight') return 'a new TestFlight build'
  return /-/.test(r.since) || /^(beta|rc|alpha)/i.test(r.since) ? 'a beta' : 'a release'
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** One repository's line. */
export function unreleasedLine(r: RepoUnreleased, max = 4): string {
  const shown = r.subjects.slice(0, max).map((s) => s.replace(/\s+/g, ' ').slice(0, 90))
  const more = r.subjects.length > max ? `; +${r.subjects.length - max} more` : ''
  const build =
    r.build?.state === 'running'
      ? ` [a build of ${r.build.sha} is running now: wait for it, do not ask yet]`
      : r.build
        ? ` [the build of ${r.build.sha} failed]`
        : ''
  return (
    `${r.repo}: ${plural(r.count, 'commit', 'commits')} on main since ${r.since}, in no build yet ` +
    `(next would be ${nextReleaseWord(r)})` +
    (shown.length ? `: ${shown.join('; ')}${more}` : '') +
    build
  )
}

/**
 * The block Main reads. Empty when nothing is waiting. It says what to do with it: ask once, with
 * an ask block, in one line; never release without the person's yes.
 */
export function unreleasedBlock(rows: RepoUnreleased[]): string {
  const real = rows.filter((r) => r.count > 0)
  if (!real.length) return ''
  return (
    'NOT RELEASED YET (on main, in no build; ask the person ONCE per set whether to release it, as an ' +
    'ask block with the line below and options like "Release a beta" / "Not yet"; never release ' +
    'without their yes, a beta unless they say stable; do not ask again until the list changes):\n' +
    real.map((r) => `- ${unreleasedLine(r)}`).join('\n')
  )
}

/** What changed: used to ask again only when the set did. */
export function unreleasedSig(rows: RepoUnreleased[]): string {
  return rows
    .filter((r) => r.count > 0)
    .map((r) => `${r.repo}:${r.since}:${r.count}${r.build ? `:${r.build.sha} ${r.build.state}` : ''}`)
    .sort()
    .join('|')
}
