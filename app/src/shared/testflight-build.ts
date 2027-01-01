/**
 * Which commits of main went out as a TestFlight build. Pure: main/testflight-builds.ts reads git and
 * GitHub, this decides. Until 2026-12-22 the only sign was a title "build N for TestFlight"; since
 * Xcode Cloud builds every push the titles carry no number ("Release … for TestFlight"), so its own
 * archive result on the commit decides, and titles are what is left when GitHub cannot be asked.
 */

/** What Xcode Cloud's archive of one commit came to. A commit it made no archive of has none. */
export type ArchiveState = 'success' | 'running' | 'failed'

export interface CheckRun {
  /** "App | Workflow | Archive - iOS" */
  name: string
  status: string
  conclusion: string | null
}

export interface TitledCommit {
  sha: string
  /** Commit time, ms. */
  at: number
  subject: string
  /** The rest of the message: "[ci skip]" may stand there. */
  body?: string
}

export interface TestflightBuild {
  sha: string
  at: number
  /** Only when the commit's title names it. GitHub does not know Xcode Cloud's build numbers. */
  number?: number
  /** Only beside `number`: the app's version, when the title names that too. */
  version?: string
  /** Xcode Cloud's archive of this very commit succeeded; absent when only a title names the build. */
  archived?: true
  /** False: only a title says so (GitHub could not be asked), nobody saw the build succeed. */
  sure: boolean
}

export interface TestflightBuilds {
  /** Newest first. */
  shipped: TestflightBuild[]
  /** A newer commit whose archive runs now, or failed (the newest such commit). */
  after?: { sha: string; state: 'running' | 'failed' }
}

/** A commit just pushed has no check yet: this long, a release title alone is not proof. */
const CHECK_COMES_MS = 30 * 60_000

/** Xcode Cloud's archive result from the check runs it left on a commit (tests and analysis are not builds). */
export function archiveState(runs: CheckRun[]): ArchiveState | null {
  const archives = runs.filter((r) => /^\s*Archive\b/i.test(r.name.split('|').pop() ?? ''))
  if (!archives.length) return null
  if (archives.some((r) => /^success$/i.test(r.conclusion ?? ''))) return 'success'
  return archives.some((r) => !/^completed$/i.test(r.status)) ? 'running' : 'failed'
}

/** The number in an old style title: "iOS 1.0.15 build 272 for TestFlight (…)". */
export function buildNumberIn(subject: string): number | null {
  const m = /\bbuild (\d+) for (?:TestFlight|App Store)/i.exec(subject)
  return m ? Number(m[1]) : null
}

/**
 * The app's version such a title names, "1.0.15" above: the one nearest before "build", else the first after it.
 * Behind a system's name it is the system's ("Fix iOS 18.2 crash, build 272"), unless "build" follows at once.
 */
export function versionNamedIn(subject: string): string | null {
  const at = subject.search(/\bbuild \d+ for\b/i)
  const named = [
    ...subject.matchAll(/\bv(?:ersion )?(\d+(?:\.\d+)*)|(?<![\d.])(\d+(?:\.\d+)+)/gi)
  ]
    .filter(
      (m) =>
        !/\b(?:iOS|iPadOS|macOS|watchOS|tvOS|visionOS|Xcode|Swift)\s+$/i.test(subject.slice(0, m.index)) ||
        /^\s+build \d/i.test(subject.slice(m.index + m[0].length))
    )
    .map((m) => ({ i: m.index, v: m[1] ?? m[2] }))
  return (named.findLast((n) => n.i < at) ?? named[0])?.v ?? null
}

const skipsCi = (c: TitledCommit): boolean =>
  /\[(?:ci skip|skip ci)\]/i.test(`${c.subject}\n${c.body ?? ''}`)

/** "Release … for TestFlight", "Merge approved five iPhone fixes for TestFlight". */
export function isReleaseTitle(c: TitledCommit): boolean {
  return (
    /^(?:Release|Merge)\b.*\bfor TestFlight\s*(?:\(.*\))?$/i.test(c.subject.trim()) && !skipsCi(c)
  )
}

export function testflightBuilds(i: {
  /** Commits of main, newest first. */
  commits: { sha: string; at: number }[]
  /** The ones whose title may name a build, newest first (may reach further back than `commits`). */
  titled: TitledCommit[]
  archives: ReadonlyMap<string, ArchiveState>
  /** GitHub answered about this main. False: missing, signed out, offline, not on GitHub. */
  asked: boolean
  now: number
}): TestflightBuilds {
  const order = new Map(i.commits.map((c, n) => [c.sha, n]))
  const place = (sha: string): number => order.get(sha) ?? Number.MAX_SAFE_INTEGER
  const found = new Map<string, TestflightBuild>()
  for (const c of i.commits)
    if (i.archives.get(c.sha) === 'success') found.set(c.sha, { ...c, sure: true })
  for (const c of i.titled) {
    const state = i.archives.get(c.sha)
    if (state === 'running' || state === 'failed') continue
    const number = buildNumberIn(c.subject)
    if (number != null) {
      // Uploaded from a Mac: no check, often [ci skip]. Where Xcode Cloud builds, a fresh one
      // without that mark is a build whose check has yet to appear.
      if (!state && i.asked && i.archives.size && !skipsCi(c) && i.now - c.at < CHECK_COMES_MS)
        continue
      const version = versionNamedIn(c.subject)
      found.set(c.sha, {
        sha: c.sha,
        at: c.at,
        number,
        ...(version ? { version } : {}),
        ...(state === 'success' ? { archived: true as const } : {}),
        sure: true
      })
    } else if (!state && !i.asked && isReleaseTitle(c)) {
      found.set(c.sha, { sha: c.sha, at: c.at, sure: false })
    }
  }
  const shipped = [...found.values()].sort((a, b) => place(a.sha) - place(b.sha))
  const last = shipped.length ? place(shipped[0].sha) : Number.MAX_SAFE_INTEGER
  for (const c of i.commits.slice(0, Math.min(last, i.commits.length))) {
    const state = i.archives.get(c.sha)
    if (state === 'running' || state === 'failed') return { shipped, after: { sha: c.sha, state } }
  }
  return { shipped }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** What follows "TestFlight": "272", else "build of 27 Dec"; "release of 27 Dec" when only a title says so. */
export function buildWord(b: TestflightBuild): string {
  if (b.number != null) return String(b.number)
  const d = new Date(b.at)
  return `${b.sure ? 'build' : 'release'} of ${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** The same, telling two builds of one day apart: "build of 27 Dec (d86a4d5)". */
export function buildWordExact(b: TestflightBuild): string {
  return b.number != null ? buildWord(b) : `${buildWord(b)} (${b.sha.slice(0, 7)})`
}
