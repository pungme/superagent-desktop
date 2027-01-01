/**
 * The Builds page of a project: what is out, what waits, a release that runs, builds before. Pure:
 * main/builds.ts reads git and GitHub, this decides and says it. `buildsShown` is the ONE rule for
 * whether a project has the page at all; the window, the phone and the tool all ask it.
 */
import { isBookkeeping } from './release-overview'
import { appleProblemWord, type AppleLink, type AppleStatus, type BuildStatus } from './apple-builds'
import type { TestflightBuilds } from './testflight-build'

export type BuildChannel = 'stable' | 'beta' | 'testflight' | 'release'

export interface Build {
  /** Same build, same id, from one look to the next. */
  id: string
  channel: BuildChannel
  /** "2.1.37", "Build 272"; "Build of 27 Dec" when nothing numbers it. */
  title: string
  /** What it was made for, where the title is only a day. */
  note?: string
  /** 'built': Xcode Cloud finished it, whether testers have it is not known. 'said': only a commit
   *  title says so. 'out': published. */
  state: 'out' | 'built' | 'said' | 'failed'
  at: number
  sha: string
  url?: string
  /** What its commit's title says of the build, and when it was committed. */
  titled?: { number: number; at: number; version?: string }
  /** Where it stands at Apple; only with an App Store Connect key, and never in place of `state`. */
  apple?: AppleStatus
}

export interface BuildChange {
  sha: string
  title: string
  at: number
}

export interface BuildStep {
  name: string
  state: 'done' | 'now' | 'next' | 'failed'
}

export interface RunningBuild {
  title: string
  startedAt: number
  url?: string
  /** The middle of the last five that worked; absent before there are three. */
  usualMs?: number
  steps: BuildStep[]
  /** Changes in it that no earlier build has. */
  changes: number
  /** Already published while the rest of the run goes on. */
  out?: boolean
  /** Asked for, not started: it waits for a machine or for someone's go. */
  queued?: true
}

export interface RepoBuilds {
  repo: string
  /** "Mac app", "iPhone app"; the repository's name when what it builds is not known. */
  label: string
  /** The newest of each channel. */
  out: Build[]
  running?: RunningBuild
  /** The newest try failed and nothing came out after it. */
  failed?: Build & { step?: string }
  /** Newest first, at most `MAX_WAITING`; `waitingTotal` counts all. */
  waiting: BuildChange[]
  waitingTotal: number
  /** Newest first, the ones in `out` included. */
  past: Build[]
  /** App Store Connect has no Xcode Cloud product for this repository: nothing can be matched. */
  noApp?: true
}

export interface BuildsPage {
  repos: RepoBuilds[]
  /** The last look, and whether GitHub answered it. */
  at: number
  checked: boolean
  /** The last look GitHub answered. */
  checkedAt?: number
  /** Repositories GitHub has answered about, those that ship nothing included: a later look it does
   *  not answer changes nothing about them. */
  answered?: string[]
  /** Its connection to App Store Connect; absent without a key. */
  apple?: AppleLink
}

const isApple = (r: RepoBuilds): boolean =>
  [...r.out, ...r.past, ...(r.failed ? [r.failed] : [])].some((b) => b.channel === 'testflight') ||
  r.label === 'iPhone app'

/** The repositories App Store Connect may know builds of. */
export const appleRepos = (page: BuildsPage): RepoBuilds[] => page.repos.filter(isApple)

/** Whether a project has a Builds page: only one that really ships something. */
export function buildsShown(page: BuildsPage | null | undefined): page is BuildsPage {
  return !!page && page.repos.length > 0
}

/** The only links the page opens, here and on the phone: GitHub's and App Store Connect's pages. */
export function buildLink(url: string | null | undefined): string | undefined {
  try {
    const u = new URL(url ?? '')
    const known = u.host === 'github.com' || u.host === 'appstoreconnect.apple.com'
    return known && u.protocol === 'https:' && !u.username && !u.password ? url! : undefined
  } catch {
    return undefined
  }
}

export const MAX_WAITING = 50
export const MAX_PAST = 15

// --- what main reads ----------------------------------------------------------

export interface GitCommit {
  sha: string
  parents: string[]
  at: number
  title: string
}
export interface GithubRelease {
  tag: string
  prerelease: boolean
  at: number
  sha: string
  url?: string
  assets: string[]
}
export interface GithubRun {
  id: number
  status: string
  conclusion: string | null
  sha: string
  title: string
  startedAt: number
  updatedAt: number
  url: string
}
export interface GithubJob {
  name: string
  status: string
  conclusion: string | null
  steps: { name: string; status: string; conclusion: string | null }[]
}
export interface ArchiveRun {
  startedAt?: number
  completedAt?: number
  url?: string
  /** "Archive - iOS" */
  name?: string
  queued?: true
}

export interface RepoFacts {
  repo: string
  /** Newest first. */
  commits: GitCommit[]
  releases: GithubRelease[]
  /** Of the release workflows, newest first. */
  runs: GithubRun[]
  /** Of the run that goes on, or of the failed one that is newest. */
  jobs?: GithubJob[]
  testflight?: TestflightBuilds
  archives?: ReadonlyMap<string, ArchiveRun>
}

const VERSION = /v?(\d+\.\d+(?:\.\d+)*(?:-[0-9A-Za-z][\w.]*)?)/
const versionIn = (s: string): string | null => VERSION.exec(s)?.[1]?.replace(/\.$/, '') ?? null

const isRunning = (r: GithubRun): boolean => r.status !== 'completed'
/** GitHub's words for a run or check that has not started. */
export const isQueued = (status: string): boolean =>
  /^(queued|waiting|pending|requested)$/i.test(status)
/** The run under way. One that has not started counts only as the newest: newer ones went past it. */
const goingRun = (runs: GithubRun[]): GithubRun | undefined =>
  runs.find((r) => isRunning(r) && !isQueued(r.status)) ?? runs.slice(0, 1).find(isRunning)
const isFailed = (r: GithubRun): boolean =>
  /^(failure|timed_out|startup_failure)$/.test(r.conclusion ?? '')

/** The middle of the last five; undefined before there are three. */
export function usual(times: number[]): number | undefined {
  const five = times.filter((t) => t > 0).slice(0, 5)
  if (five.length < 3) return undefined
  five.sort((a, b) => a - b)
  const mid = five.length >> 1
  return five.length % 2 ? five[mid] : (five[mid - 1] + five[mid]) / 2
}

/** Everything these commits hold, themselves included, as far back as `commits` goes. */
function heldBy(commits: GitCommit[], from: string[]): Set<string> {
  const byId = new Map(commits.map((c) => [c.sha, c]))
  const held = new Set<string>()
  const todo = [...from]
  while (todo.length) {
    const sha = todo.pop()!
    if (held.has(sha)) continue
    held.add(sha)
    todo.push(...(byId.get(sha)?.parents ?? []))
  }
  return held
}

const isWork = (c: GitCommit): boolean =>
  c.parents.length < 2 &&
  !isBookkeeping(c.title) &&
  !/^Release v?\d+\.\d+/i.test(c.title) &&
  !/^Release\b.*\bfor (?:TestFlight|the App Store|App Store)\b/i.test(c.title)

/** A commit title without the marks meant for the build machine. */
export const plainTitle = (s: string): string =>
  s
    .replace(/\s*\[(?:ci skip|skip ci|no ci)\]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** A step of GitHub's in words; null: housekeeping nobody needs to see. */
export function stepWord(name: string): string | null {
  const n = name.trim()
  if (/^(set up job|complete job|post |pre |initialize containers|stop containers|skip )/i.test(n))
    return null
  if (
    /actions\/|checkout|\bset ?up\b|xcode|\bcache\b|\bnpm ci\b|\binstall\b|\bdependenc/i.test(n) &&
    !/installer/i.test(n)
  )
    return 'Get ready'
  if (/typecheck|type check|\blint\b/i.test(n)) return 'Check the code'
  if (/\btests?\b/i.test(n)) return 'Run the tests'
  return n.replace(/^Run /, '').replace(/^./, (c) => c.toUpperCase())
}

function stateOf(s: { status: string; conclusion: string | null }): BuildStep['state'] {
  if (s.status === 'in_progress') return 'now'
  if (s.status !== 'completed') return 'next'
  return /^(failure|timed_out|cancelled)$/.test(s.conclusion ?? '') ? 'failed' : 'done'
}

/** The main job step by step, every other job as one line. */
export function stepsOf(jobs: GithubJob[]): BuildStep[] {
  const real = jobs.filter((j) => j.conclusion !== 'skipped')
  const main = [...real].sort((a, b) => b.steps.length - a.steps.length)[0]
  const out: BuildStep[] = []
  for (const j of real) {
    if (j !== main) {
      const name = j.name.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
      out.push({ name, state: stateOf(j) })
      continue
    }
    for (const s of j.steps) {
      const name = s.conclusion === 'skipped' ? null : stepWord(s.name)
      if (!name) continue
      const state = stateOf(s)
      const last = out.at(-1)
      if (last?.name !== name) out.push({ name, state })
      else if (last.state !== state)
        // Two halves of one step: a failure shows, else it is under way until both are done.
        last.state = [last.state, state].includes('failed') ? 'failed' : 'now'
    }
  }
  return out
}

/** What a repository builds, from the files it published or Xcode Cloud's archive. */
export function labelOf(f: Pick<RepoFacts, 'repo' | 'releases' | 'archives'>): string {
  const files = f.releases.flatMap((r) => r.assets)
  const has = (re: RegExp): boolean => files.some((n) => re.test(n))
  const mac = has(/\.(dmg|pkg)$/i)
  const win = has(/\.(exe|msi|msix)$/i)
  if (mac && win) return 'Mac and Windows app'
  if (mac) return 'Mac app'
  if (win) return 'Windows app'
  if (has(/\.(apk|aab)$/i)) return 'Android app'
  const archives = [...(f.archives?.values() ?? [])].map((a) => a.name ?? '')
  if (archives.some((n) => /\biOS\b/.test(n))) return 'iPhone app'
  if (archives.some((n) => /\bmacOS\b/.test(n))) return 'Mac app'
  return f.repo
}

const link = (url?: string): { url?: string } => {
  const ok = buildLink(url)
  return ok ? { url: ok } : {}
}

/** One repository's part of the page, or null when it ships nothing. */
export function repoBuilds(f: RepoFacts): RepoBuilds | null {
  // A tag that names no version ("windows-beta", a place for downloads) is no release beside ones that do.
  const versioned = f.releases.filter((r) => versionIn(r.tag))
  const releases = (versioned.length ? versioned : f.releases).toSorted((a, b) => b.at - a.at)
  const apart = releases.some((r) => r.prerelease)
  const bySha = new Map(releases.map((r) => [r.sha, r]))
  const titles = new Map(f.commits.map((c) => [c.sha, c.title]))
  const runName = (r: GithubRun): string =>
    versionIn(r.title) ?? versionIn(titles.get(r.sha) ?? '') ?? 'New release'

  const published: Build[] = releases.map((r) => ({
    id: `tag:${r.tag}`,
    channel: r.prerelease ? 'beta' : apart ? 'stable' : 'release',
    title: versionIn(r.tag) ?? r.tag,
    state: 'out',
    at: r.at,
    sha: r.sha,
    ...link(r.url)
  }))
  const worked = f.runs.filter((r) => !isRunning(r) && r.conclusion === 'success')
  if (!releases.length)
    for (const r of worked)
      published.push({
        id: `run:${r.id}`,
        channel: 'release',
        title: versionIn(r.title) ?? versionIn(titles.get(r.sha) ?? '') ?? 'Release',
        state: 'out',
        at: r.updatedAt,
        sha: r.sha,
        ...link(r.url)
      })
  // A failed run whose release came out all the same (a later part failed) is that release.
  const failedRuns: Build[] = f.runs
    .filter((r) => isFailed(r) && !bySha.has(r.sha))
    .map((r) => ({
      id: `run:${r.id}`,
      channel: 'release',
      title: runName(r),
      state: 'failed',
      at: r.updatedAt,
      sha: r.sha,
      ...link(r.url)
    }))

  // GitHub knows no build numbers, so the day names one, and its commit says which of that day.
  const buildName = (sha: string, at: number, number?: number): Pick<Build, 'title' | 'note'> => {
    if (number != null) return { title: `Build ${number}` }
    const note = plainTitle(titles.get(sha) ?? '')
      .replace(/^(?:Release|Merge)\s+/i, '')
      .replace(/\s+for TestFlight$/i, '')
      .replace(/^./, (c) => c.toUpperCase())
    return { title: `Build of ${dayOf(at)}`, ...(note ? { note } : {}) }
  }
  const archived: Build[] = (f.testflight?.shipped ?? []).map((b) => {
    const a = f.archives?.get(b.sha)
    return {
      id: `tf:${b.sha}`,
      channel: 'testflight',
      ...buildName(b.sha, b.at, b.number),
      state: b.sure ? 'built' : 'said',
      ...(b.number != null
        ? { titled: { number: b.number, at: b.at, ...(b.version ? { version: b.version } : {}) } }
        : {}),
      at: a?.completedAt ?? b.at,
      sha: b.sha,
      ...link(a?.url)
    }
  })
  const after = f.testflight?.after
  const afterRun = after ? f.archives?.get(after.sha) : undefined
  const afterAt = after ? (f.commits.find((c) => c.sha === after.sha)?.at ?? 0) : 0
  const failedBuild: Build | undefined =
    after?.state === 'failed'
      ? {
          id: `tf:${after.sha}`,
          channel: 'testflight',
          ...buildName(after.sha, afterRun?.completedAt ?? afterAt),
          state: 'failed',
          at: afterRun?.completedAt ?? afterAt,
          sha: after.sha,
          ...link(afterRun?.url)
        }
      : undefined
  if (failedBuild) failedRuns.push(failedBuild)

  const good = [...published, ...archived].sort((a, b) => b.at - a.at)
  const run = goingRun(f.runs)
  if (!good.length && !run && after?.state !== 'running' && !failedRuns.length) return null
  const past = [...good, ...failedRuns].sort((a, b) => b.at - a.at)
  const out = (['stable', 'release', 'beta', 'testflight'] as const).flatMap((ch) => {
    const b = good.find((x) => x.channel === ch)
    return b ? [b] : []
  })

  const known = heldBy(
    f.commits,
    good.map((b) => b.sha)
  )
  const open = f.commits.filter((c) => !known.has(c.sha))
  let running: RunningBuild | undefined
  let inRun = new Set<string>()
  if (run) {
    inRun = heldBy(open, [run.sha])
    const real = worked.filter((r) => bySha.has(r.sha))
    const usualMs = usual(
      (real.length >= 3 || releases.length ? real : worked).map((r) => r.updatedAt - r.startedAt)
    )
    running = {
      title: bySha.has(run.sha)
        ? (versionIn(bySha.get(run.sha)!.tag) ?? runName(run))
        : runName(run),
      startedAt: run.startedAt,
      ...link(run.url),
      ...(usualMs ? { usualMs } : {}),
      steps: stepsOf(f.jobs ?? []),
      changes: 0,
      ...(bySha.has(run.sha) ? { out: true } : {}),
      ...(isQueued(run.status) ? { queued: true } : {})
    }
  } else if (after?.state === 'running') {
    inRun = heldBy(open, [after.sha])
    const usualMs = usual(
      (f.testflight?.shipped ?? []).flatMap((b) => {
        const a = f.archives?.get(b.sha)
        return a?.startedAt && a.completedAt ? [a.completedAt - a.startedAt] : []
      })
    )
    running = {
      title: 'TestFlight build',
      startedAt: afterRun?.startedAt ?? afterAt,
      ...link(afterRun?.url),
      ...(usualMs ? { usualMs } : {}),
      steps: [],
      changes: 0,
      ...(afterRun?.queued ? { queued: true } : {})
    }
  }
  if (running) running.changes = open.filter((c) => inRun.has(c.sha) && isWork(c)).length
  const waiting = open.filter((c) => !inRun.has(c.sha) && isWork(c))

  // Only the newest try counts: once anything came out after it, or runs, a failure is history.
  // For Xcode Cloud "after" is the newer commit, whichever of two builds ended first.
  const last = past[0]?.state === 'failed' ? past[0] : (failedBuild ?? past[0])
  const step =
    last?.state === 'failed' ? stepsOf(f.jobs ?? []).find((s) => s.state === 'failed') : undefined
  return {
    repo: f.repo,
    label: labelOf(f),
    out,
    ...(running ? { running } : {}),
    ...(last?.state === 'failed' && !running
      ? {
          failed: { ...last, ...(step && last.channel !== 'testflight' ? { step: step.name } : {}) }
        }
      : {}),
    waiting: waiting
      .slice(0, MAX_WAITING)
      .map((c) => ({ sha: c.sha, title: plainTitle(c.title), at: c.at })),
    waitingTotal: waiting.length,
    past: past.slice(0, MAX_PAST)
  }
}

/** The run whose jobs the page needs: the one that goes on, else the newest when it failed. */
export function runToOpen(runs: GithubRun[]): GithubRun | null {
  const going = goingRun(runs)
  if (going) return going
  const last = runs[0]
  return last && isFailed(last) ? last : null
}

// --- words ----------------------------------------------------------------------

export const CHANNEL_WORD: Record<BuildChannel, string> = {
  stable: 'Stable',
  beta: 'Beta',
  testflight: 'TestFlight',
  release: 'Latest'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number): string => String(n).padStart(2, '0')

const dayOf = (at: number): string => {
  const d = new Date(at)
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** "today 09:24", "yesterday 21:20", "22 Dec", "22 Dec 2025". */
export function dayWord(at: number, now: number): string {
  const d = new Date(at)
  const n = new Date(now)
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`
  const days = Math.round(
    (new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86_400_000
  )
  if (days <= 0) return `today ${time}`
  if (days === 1) return `yesterday ${time}`
  const day = dayOf(at)
  return d.getFullYear() === n.getFullYear() ? day : `${day} ${d.getFullYear()}`
}

/** What became of a build, before its date: "Released today 09:24". */
export function stateWord(b: Build): string {
  if (b.state === 'failed') return 'Failed'
  if (b.state === 'built') return 'Built'
  return b.state === 'said' ? 'Release commit' : 'Released'
}

/**
 * The status on a row: Apple's word where it is known, else what GitHub says, which is "Built" at most.
 * Nothing seen it built: only a commit's title says there was one.
 */
export function rowStatus(b: Build): BuildStatus {
  if (b.apple) return b.apple
  if (b.state === 'failed') return { word: 'Failed', tone: 'bad' }
  if (b.state === 'built') return { word: 'Built', tone: 'off' }
  if (b.state === 'said') return { word: 'Not confirmed', tone: 'off' }
  return { word: 'Released', tone: 'good' }
}

/** "1.0.7 (231)" where Apple named it. */
export const rowName = (b: Build): string => b.apple?.name ?? b.title

/** Why the statuses at Apple are missing or old; null when they are fresh, or there is no key. */
export function appleWord(page: BuildsPage, now: number): string | null {
  const a = page.apple
  if (!a || a.ok) return null
  return appleProblemWord(a.problem ?? 'silent', a.checkedAt ? dayWord(a.checkedAt, now) : '')
}

/** How long a running build still takes; how long it has run when the usual time is not known. */
export function leftWord(
  r: Pick<RunningBuild, 'startedAt' | 'usualMs' | 'queued'>,
  now: number
): string {
  if (r.queued) return 'waiting to start'
  const ran = Math.max(0, now - r.startedAt)
  if (!r.usualMs) {
    const m = Math.floor(ran / 60_000)
    return m < 1 ? 'just started' : `running for ${m} min`
  }
  const left = Math.round((r.usualMs - ran) / 60_000)
  if (left >= 1) return `about ${left} min left`
  return ran < r.usualMs * 1.15 ? 'almost done' : 'taking longer than usual'
}

/** What waits. `checked` is the page's: without GitHub's whole answer nothing is said to be complete. */
export function waitingWord(
  r: Pick<RepoBuilds, 'waitingTotal' | 'running' | 'out'>,
  checked: boolean
): string {
  const n = r.waitingTotal
  if (!checked)
    return n
      ? `${n} ${n === 1 ? 'change' : 'changes'} not in a build, as far as is known`
      : 'Not known whether changes are waiting'
  if (n) return `${n} ${n === 1 ? 'change' : 'changes'} not in a build yet`
  if (r.running) return 'Nothing else is waiting'
  return r.out.length ? 'Everything is in the last build' : 'Nothing is waiting'
}

export const NO_APP_WORD =
  'App Store Connect has no Xcode Cloud app for this repository, so its builds can’t be matched.'

/** What an unchecked page says about itself. */
export function uncheckedWord(page: BuildsPage, now: number): string {
  return page.checkedAt
    ? `GitHub couldn't be fully checked. Last checked ${dayWord(page.checkedAt, now)}.`
    : "GitHub couldn't be fully checked, so newer builds may be missing."
}

/** The page as text, for an agent. */
export function buildsText(page: BuildsPage | null, project: string, now: number): string {
  if (!buildsShown(page)) return `${project} has no builds or releases Superagent knows of.`
  const lines = page.repos.flatMap((r) => [
    `${r.label} (${r.repo})`,
    ...r.out.map(
      (b) =>
        `  ${CHANNEL_WORD[b.channel]}: ${rowName(b)}${b.note ? ` (${b.note})` : ''}, ${stateWord(b).toLowerCase()} ${dayWord(b.at, now)} (${b.sha.slice(0, 7)})` +
        (b.apple?.found
          ? `; at Apple: ${b.apple.word}${b.apple.detail ? ` (${b.apple.detail.replaceAll('\n', '; ')})` : ''}`
          : b.apple
            ? `; ${b.apple.word}`
            : b.state === 'built'
              ? '; whether testers have it is not known'
              : '')
    ),
    ...r.past
      .filter((b) => b.channel === 'testflight' && !r.out.some((o) => o.id === b.id))
      .slice(0, 5)
      .map(
        (b) => `  Earlier: ${rowName(b)}, ${dayWord(b.at, now)}, ${rowStatus(b).word} (${b.sha.slice(0, 7)})`
      ),
    ...(r.noApp ? [`  ${NO_APP_WORD}`] : []),
    ...(r.running
      ? [
          `  ${r.running.queued ? 'Asked for' : 'Running now'}: ${r.running.title}, ${leftWord(r.running, now)}, ${r.running.changes} new changes in it` +
            (r.running.out ? ', already published while the rest finishes' : ''),
          ...r.running.steps.map((s) => `    ${s.state}: ${s.name}`)
        ]
      : []),
    ...(r.failed
      ? [
          `  Failed: ${r.failed.title}, ${dayWord(r.failed.at, now)}` +
            (r.failed.step ? `, at "${r.failed.step}"` : '') +
            (buildLink(r.failed.url) ? ` ${r.failed.url}` : '')
        ]
      : []),
    `  ${waitingWord(r, page.checked)}`,
    ...r.waiting.map((c) => `    ${c.title} (${c.sha.slice(0, 7)})`),
    ...(r.waitingTotal > r.waiting.length
      ? [`    and ${r.waitingTotal - r.waiting.length} more`]
      : [])
  ])
  if (!page.checked) lines.push(uncheckedWord(page, now))
  const apple = appleWord(page, now)
  if (apple) lines.push(apple)
  else if (page.apple?.asking) lines.push('Apple is being asked for the statuses; they are not known yet.')
  else if (page.apple) lines.push(`Status at Apple checked ${dayWord(page.apple.at, now)}.`)
  else if (appleRepos(page).length)
    lines.push(
      'Status at Apple is not known: no App Store Connect key is connected. Only the person can connect one, on the Builds page.'
    )
  return lines.join('\n')
}
