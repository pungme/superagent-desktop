/**
 * What a waiting agent waits on, in a form Superagent can check itself (2026-12-01: #233 read
 * "Waiting · beta.89 (being prepared by 238)" hours after beta.89 and beta.90 shipped, and #238 was
 * not even the agent cutting it). Pure: the facts (agents, releases, the installed version, a CI
 * run, the clock) are handed in; main/conductor-waits.ts gathers them and acts.
 *
 * A wait comes from the agent's `agent_status` call (`wait`, structured) or, for agents that only
 * wrote a "WAITING ON …" line, from its words (`inferWait`). `checkWait` says whether it still holds,
 * happened (`met`), or can no longer happen as written (`stale`: the agent it names is gone).
 */

export type WaitSpec =
  /** Another agent of the project finishing: "#238", "WD-299". */
  | { kind: 'agent'; agent: string }
  /** A release being published: desktop "2.1.3-beta.90" / "beta.90", iOS TestFlight build "233" or
   *  app version "1.0.5". */
  | {
      kind: 'release'
      product: 'desktop' | 'ios'
      version: string
      repository?: string
      /** The tool named no product: the wait's own words decide it (`productSaid`). */
      guessed?: true
    }
  /** Something the person does; checkable when it names a desktop version ("restart into beta.90"). */
  | { kind: 'person_action'; what: string; version?: string }
  /** Outside the Mac: Apple review, a CI run (checkable by its run id), a deploy. */
  | { kind: 'external'; what: string; ci_run?: string }
  /** Until a time: "21:00", or an ISO date-time. `at` is the exact moment (ms) once resolved with
   *  the date, zone and the moment it was said (`resolveUntil`). */
  | { kind: 'time'; until: string; at?: number }
  /** Free text, the last resort: re-asked after a while, never checked. */
  | { kind: 'other'; what: string }

const clip = (s: unknown, n: number): string =>
  typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : ''

/** A store, a review or a build service: a version in the same clause is theirs, the Mac app's too. */
const CHANNEL =
  /\b(?:test ?flight|(?:mac )?app ?stores?|play ?store|google play|review(?:s|ed|ers?|ing)?|apple|google|xcode|testers?)\b/gi
/** Another app than the desktop's. */
const DEVICE =
  /\b(?:(?:i|ipad|watch|tv|vision)os|i?phones?|ipads?|watch(?:es)?|android|mobile|companion)\b/gi
const DESKTOP = /\b(?:desktop|mac(?:s|os|book)?)\b/gi
/** Where one thing ends and the next begins; a bracket only after the version ("2.1.39 (the iPhone is done)"). */
const CLAUSE =
  /[,;]|[.!?]\s|\b(?:then|so|before|after|and|while|because|but|once|when|until)\b|\b(?:is|are|was|were) (?:out|done|ready|finished|over|live|through)\b/gi

const found = (re: RegExp, text: string): { from: number; to: number }[] =>
  [...text.matchAll(re)].map((m) => ({ from: m.index, to: m.index + m[0].length }))

/**
 * Whose version the words speak of. Only a desktop one can be proven out here, so in doubt it is not
 * the desktop's: a wrong "ios" means one question to the agent, a wrong "desktop" a false "it is out".
 */
function productSaid(text: string, version: string): 'desktop' | 'ios' {
  // Apple takes no "-beta.N" version.
  if (/\bbeta[. ]?\d/i.test(version)) return 'desktop'
  // "Mac App Store" is the store, not a Mac.
  const channels = found(CHANNEL, text)
  const others = [...channels, ...found(DEVICE, text)]
  if (!others.length) return 'desktop'
  const macs = found(DESKTOP, text).filter(
    (m) => !channels.some((c) => m.from >= c.from && m.to <= c.to)
  )
  const at = text.indexOf(version)
  if (!macs.length || at < 0) return 'ios'
  const end = at + version.length
  const left = Math.max(0, ...found(CLAUSE, text.slice(0, at)).map((c) => c.to))
  const after = text.slice(end)
  const right =
    end + Math.min(after.length, ...[CLAUSE, /\(/g].flatMap((re) => found(re, after).map((c) => c.from)))
  if (channels.some((c) => c.from >= left && c.to <= right)) return 'ios'
  const near = (all: { from: number; to: number }[]): number =>
    Math.min(...all.map((w) => (w.to <= at ? at - w.to : w.from - end)))
  return near(macs) < near(others) ? 'desktop' : 'ios'
}

/** The build number an iOS wait names ("233", "build 233"); null for an app version like "1.0.5". */
function iosBuild(version: string): number | null {
  const m = /^(?:test ?flight\s+)?(?:build\s*)?#?(\d+)$/i.exec(version.trim())
  return m ? Number(m[1]) || null : null
}

/** A `wait` input from the tool, checked; null when it is not one. */
export function parseWait(input: unknown): WaitSpec | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  switch (o.kind) {
    case 'agent': {
      const agent = clip(o.agent ?? o.ticket, 40)
      return agent ? { kind: 'agent', agent } : null
    }
    case 'release': {
      const version = clip(o.version, 40)
      const said = clip(o.product, 40)
      const product = /build/i.test(said)
        ? 'ios'
        : productSaid(`${said} ${said ? '' : clip(o.what, 200)} ${version}`, version)
      const repository = clip(o.repository, 200)
      return version
        ? {
            kind: 'release',
            product,
            version,
            ...(repository ? { repository } : {}),
            ...(said || product === 'ios' ? {} : { guessed: true as const })
          }
        : null
    }
    case 'person_action': {
      const what = clip(o.what, 200)
      // The version of an iPhone app says nothing about the app on this Mac.
      const given = clip(o.version, 40)
      const version = productSaid(what, given) === 'desktop' ? given : ''
      return what || version
        ? {
            kind: 'person_action',
            what: what || `install ${version}`,
            ...(version ? { version } : {})
          }
        : null
    }
    case 'external': {
      const what = clip(o.what, 200)
      const ci = clip(o.ci_run, 40)
      return what || ci
        ? { kind: 'external', what: what || `CI run ${ci}`, ...(ci ? { ci_run: ci } : {}) }
        : null
    }
    case 'time': {
      const until = clip(o.until, 40)
      return until ? { kind: 'time', until } : null
    }
    case 'other': {
      const what = clip(o.what, 200)
      return what ? { kind: 'other', what } : null
    }
  }
  return null
}

/** One line for the person / Main: "#238 to finish", "desktop beta.90 to be published". */
export function describeWait(w: WaitSpec): string {
  switch (w.kind) {
    case 'agent':
      return `${/^\d+$/.test(w.agent) ? '#' + w.agent : w.agent} to finish`
    case 'release':
      return w.product === 'ios'
        ? iosBuild(w.version) != null
          ? `TestFlight build ${w.version}`
          : `iOS ${w.version} to be published`
        : `${w.guessed ? '' : 'desktop '}${w.version} to be published`
    case 'person_action':
      return w.what
    case 'external':
      return w.what
    case 'time':
      return `until ${w.until}`
    case 'other':
      return w.what
  }
}

/** Full desktop versions only; a bare beta does not identify a unique deliverable. */
export function desktopVersion(value: string): string | null {
  const version = value.trim().replace(/^v/i, '').toLowerCase()
  return /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(version) ? version : null
}

/** Exact installed version; a newer build does not prove the requested install happened. */
export function installedExactly(version: string, installed: string | null): boolean | null {
  const have = installed && desktopVersion(installed)
  const want = desktopVersion(version)
  return have && want ? have === want : null
}

/** Whether the installed app is past `version`: the person skipped it, so it may never be installed. */
function installedPast(version: string, installed: string | null): boolean {
  const key = (v: string | null): number[] | null => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec((v && desktopVersion(v)) || '')
    // A stable sorts after its betas.
    return m && [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : Infinity]
  }
  const want = key(version)
  const have = key(installed)
  if (!want || !have) return false
  const at = want.findIndex((n, i) => n !== have[i])
  return at >= 0 && have[at] > want[at]
}

export interface DesktopPublication {
  repository: string
  version: string
  checkedAt: number
  state: 'draft' | 'published' | 'unavailable'
  publishedAt?: string
  artifact?: string
}

/** A desktop version named in prose: "2.1.3-beta.90", "v2.1.3", "beta.89", "beta 89". */
function versionIn(text: string): string | null {
  const m = /\bv?(\d+\.\d+\.\d+(?:-beta\.\d+)?)\b/i.exec(text) ?? /\b(beta[. ]\d+)\b/i.exec(text)
  return m ? m[1].replace(/\s/, '.') : null
}

/**
 * A wait read from an agent's own words ("WAITING ON beta.89 (being prepared by #238) to reach your
 * Mac, …"). A version wins over an agent named beside it: what it really waits for is the release
 * (or the person installing it), the agent is a guess of who makes it.
 */
export function inferWait(text: string): WaitSpec {
  const t = clip(text, 300)
  // The agent named the kind itself ("time: 2026-12-18 08:30 UTC, then check … v2.1.75 answers 200"):
  // a clock time after "time:" is a time wait, whatever version number the rest of it mentions.
  const timed = /^\s*time\s*:\s*(?:[^,;]*?\b)?(\d{1,2}:\d{2})\b/i.exec(t)
  if (timed) return { kind: 'time', until: timed[1] }
  const tf =
    /\btestflight\b[^.]{0,30}?\b(?:build\s*)?(\d{2,5})\b(?!\.\d)|\bbuild\s*(\d{2,5})\b[^.]{0,30}\btestflight\b/i.exec(
      t
    )
  if (tf) return { kind: 'release', product: 'ios', version: tf[1] ?? tf[2] }
  const version = versionIn(t)
  if (version) {
    if (productSaid(t, version) === 'ios') return { kind: 'release', product: 'ios', version }
    if (
      /\b(?:reach(?:es)? (?:your|the) mac|restart|relaunch|install|update|on your mac|you (?:run|are on)|your mac (?:is|runs))\b/i.test(
        t
      )
    )
      return { kind: 'person_action', what: t, version }
    return { kind: 'release', product: 'desktop', version }
  }
  const run = /\b(?:ci|workflow|actions?) run\s*#?(\d{6,})\b|\bactions\/runs\/(\d{6,})\b/i.exec(t)
  if (run) return { kind: 'external', what: t, ci_run: run[1] ?? run[2] }
  const agent = /(?:^|[\s(])#(\d{2,5})\b|\bagent (\d{2,5})\b|\bby (\d{3})\b/i.exec(t)
  if (agent) return { kind: 'agent', agent: agent[1] ?? agent[2] ?? agent[3] }
  const at = /\b(?:until|at|after)\s+(\d{1,2}:\d{2})\b/i.exec(t)
  if (at) return { kind: 'time', until: at[1] }
  if (/\b(?:apple|app store|review|ci\b|github actions|deploy|pipeline|notari[sz]ation)\b/i.test(t))
    return { kind: 'external', what: t }
  return { kind: 'other', what: t }
}

/** A wait as it is kept: a product the tool left open is settled by the wait's words. */
export function settleWait(w: WaitSpec, text: string): WaitSpec {
  if (w.kind !== 'release' || !w.guessed) return w
  const { guessed: _, ...rest } = w
  return { ...rest, product: productSaid(text, w.version) }
}

export interface WaitFacts {
  now: number
  /** Where another agent of the project stands; 'gone' when no agent has that number or key. */
  agent: (ref: string) => 'working' | 'waiting' | 'done' | 'closed' | 'gone' | 'unknown'
  /** Legacy tags accepted as input but never treated as publication evidence. */
  desktopTags?: string[] | null
  /** Exact publication in the selected repository; absent/offline means unknown. */
  desktopRelease?: DesktopPublication | null
  desktopRepository?: string | null
  /** The newest TestFlight build number published (a number its repo's titles name). */
  testflight: number | null
  /** Numbers of builds Xcode Cloud finished: the title named the number, its archive succeeded. */
  testflightBuilt?: number[]
  /** A newer build is out whose number is not known: a higher number may be out already. */
  testflightUnnumbered?: boolean
  /** The desktop app the person runs now. */
  installed: string | null
  /** A CI run's state, when it can be asked. */
  ciRun?: (id: string) => 'running' | 'success' | 'failure' | null
  /**
   * A build of a commit of main: `build` when a TestFlight build contains it, `newer` (the
   * tip's short id) when main moved on and the build now carries the newer commit (a build of
   * that exact commit may never exist: Xcode Cloud builds the tip), null while it is the tip.
   */
  builtIn?: (sha: string) => { build: number | string } | { newer: string } | null
}

/**
 * The commit of main a wait on an iOS build names: "Xcode Cloud build of main 871de8d",
 * "TestFlight build of commit 871de8d". Null when the words name none (2026-12-15: #268 sat in
 * Waiting on such a build long after a newer build had shipped it; nothing could check it).
 */
export function buildCommitIn(text: string): string | null {
  if (!/\b(?:xcode cloud|testflight)\b/i.test(text)) return null
  const m = /\b(?:main|commit|head|of)\s+([0-9a-f]{7,40})\b/i.exec(text)
  return m ? m[1].toLowerCase() : null
}

export type WaitCheck =
  | { status: 'open' }
  /** It happened: the agent can go on. */
  | { status: 'met'; what: string }
  /** It cannot happen as written (the agent it names is closed or gone). */
  | { status: 'stale'; what: string }
  /** Nothing here can check it (free text, Apple review): re-asked after a while. */
  | { status: 'unknown' }

/** A wait on a build of a commit of main: over when a build holds it, stale once main moved on. */
function buildWait(text: string, f: WaitFacts): WaitCheck | null {
  const sha = buildCommitIn(text)
  if (!sha || !f.builtIn) return null
  const b = f.builtIn(sha)
  if (!b) return { status: 'open' }
  if ('build' in b) return { status: 'met', what: `TestFlight build ${b.build} already contains ${sha}` }
  return {
    status: 'stale',
    what: `main moved on to ${b.newer}, so the build now carries ${sha} inside the newer one (no build of ${sha} alone is coming)`
  }
}

/** Is this wait over? */
export function checkWait(w: WaitSpec, f: WaitFacts): WaitCheck {
  switch (w.kind) {
    case 'agent': {
      const s = f.agent(w.agent)
      const name = /^\d+$/.test(w.agent) ? `#${w.agent}` : w.agent
      if (s === 'done') return { status: 'met', what: `${name} is done` }
      if (s === 'closed') return { status: 'stale', what: `${name} is closed` }
      if (s === 'gone') return { status: 'stale', what: `there is no agent ${name}` }
      return s === 'unknown' ? { status: 'unknown' } : { status: 'open' }
    }
    case 'release': {
      if (w.product === 'ios') {
        // An app version ("1.0.5") is not a build number, and nothing here can prove it is out.
        const n = iosBuild(w.version)
        if (!n) return { status: 'unknown' }
        if (f.testflightBuilt?.includes(n))
          return { status: 'met', what: `Xcode Cloud finished TestFlight build ${n}` }
        // This number or a higher one in a commit's title proves no publication.
        if (f.testflight == null || f.testflight >= n || f.testflightUnnumbered)
          return { status: 'unknown' }
        return { status: 'open' }
      }
      const release = f.desktopRelease
      const repository = w.repository ?? f.desktopRepository
      const version = desktopVersion(w.version)
      if (
        !repository ||
        !release ||
        release.repository.toLowerCase() !== repository.toLowerCase() ||
        release.version !== version ||
        !version ||
        !Number.isFinite(release.checkedAt) ||
        release.checkedAt > f.now ||
        f.now - release.checkedAt >= 3 * 60_000
      )
        return { status: 'unknown' }
      if (release.state === 'published' && release.artifact && release.publishedAt)
        return {
          status: 'met',
          what: `${release.version} was published in ${release.repository} (verified ${new Date(release.checkedAt).toISOString()}; ${release.artifact})`
        }
      return { status: 'open' }
    }
    case 'person_action': {
      if (!w.version) return { status: 'unknown' }
      const have = installedExactly(w.version, f.installed)
      if (have) return { status: 'met', what: `this Mac runs ${f.installed}` }
      // Past it is no proof it was installed, nor that it still will be: the agent is asked once.
      return have === false && !installedPast(w.version, f.installed)
        ? { status: 'open' }
        : { status: 'unknown' }
    }
    case 'external': {
      const built = buildWait(w.what, f)
      if (built) return built
      if (!w.ci_run || !f.ciRun) return { status: 'unknown' }
      const s = f.ciRun(w.ci_run)
      if (s === 'success' || s === 'failure')
        return { status: 'met', what: `CI run ${w.ci_run} finished (${s})` }
      return s === 'running' ? { status: 'open' } : { status: 'unknown' }
    }
    case 'time': {
      const at = w.at ?? untilMs(w.until, f.now)
      if (at == null) return { status: 'unknown' }
      return f.now >= at ? { status: 'met', what: `it is past ${w.until}` } : { status: 'open' }
    }
    case 'other': {
      return buildWait(w.what, f) ?? { status: 'unknown' }
    }
  }
}

/** "21:00" today (or an ISO time) in ms; null when it cannot be read. */
export function untilMs(until: string, now: number): number | null {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(until.trim())
  if (hm) {
    const d = new Date(now)
    d.setHours(Number(hm[1]), Number(hm[2]), 0, 0)
    return d.getTime()
  }
  const t = Date.parse(until)
  return Number.isNaN(t) ? null : t
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?'

/** Minutes east of UTC a wait's words name ("UTC" 0, "CET" 60, "CEST" 120); null = this Mac's. */
function zoneOf(text: string): number | null {
  if (/\b(?:utc|gmt)\b|\d{1,2}:\d{2}\s*z\b/i.test(text)) return 0
  if (/\bcest\b/i.test(text)) return 120
  if (/\bcet\b/i.test(text)) return 60
  return null
}

/** The day a wait's words name: "15 Dec", "Dec 15", "2026-12-15", "tomorrow"; null when none. */
function dayOf(text: string, since: number, zone: number | null): { y: number; m: number; d: number } | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text)
  if (iso) return { y: Number(iso[1]), m: Number(iso[2]) - 1, d: Number(iso[3]) }
  const a = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}(?![a-z])`, 'i').exec(text)
  const b = a ? null : new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i').exec(text)
  // The day as it is where the wait's clock is.
  const shift = (zone ?? -new Date(since).getTimezoneOffset()) * 60_000
  const here = new Date(since + shift)
  const today = { y: here.getUTCFullYear(), m: here.getUTCMonth(), d: here.getUTCDate() }
  if (a || b) {
    const d = Number(a ? a[1] : b![2])
    const m = MONTHS.indexOf((a ? a[2] : b![1]).slice(0, 3).toLowerCase())
    if (m < 0 || d < 1 || d > 31) return null
    // A month well behind the one it was said in is next year's ("2 Jan" said on 30 Dec).
    const y = m < today.m - 6 ? today.y + 1 : m > today.m + 6 ? today.y - 1 : today.y
    return { y, m, d }
  }
  if (/\btomorrow\b/i.test(text)) {
    const t = new Date(Date.UTC(today.y, today.m, today.d + 1))
    return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate() }
  }
  return null
}

/**
 * The exact moment a time wait ends (2026-12-14, WD-374: "wake me after 08:30 UTC on 15 Dec" was
 * read as 08:30 today, so on 14 Dec it was "already happened" and the agent was woken a day
 * early). The date and zone in its words count; with no date, the first such time after it was
 * said (an "until 01:00" said at 23:00 is tomorrow's). Null when it cannot be read.
 */
export function resolveUntil(until: string, text: string, since: number): number | null {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(until.trim())
  if (!hm) {
    const t = Date.parse(until)
    return Number.isNaN(t) ? null : t
  }
  const zone = zoneOf(text)
  const day = dayOf(text, since, zone)
  const h = Number(hm[1])
  const min = Number(hm[2])
  const at = (y: number, m: number, d: number): number =>
    zone == null
      ? new Date(y, m, d, h, min, 0, 0).getTime()
      : Date.UTC(y, m, d, h, min) - zone * 60_000
  if (day) return at(day.y, day.m, day.d)
  const shift = (zone ?? -new Date(since).getTimezoneOffset()) * 60_000
  const here = new Date(since + shift)
  let t = at(here.getUTCFullYear(), here.getUTCMonth(), here.getUTCDate())
  if (zone == null) {
    const l = new Date(since)
    t = at(l.getFullYear(), l.getMonth(), l.getDate())
  }
  return t > since ? t : t + 24 * 60 * 60_000
}

/** An open wait as Superagent keeps it (kv), from the turn that said it. */
export interface OpenWait {
  spec: WaitSpec
  /** The agent's own words for it. */
  text: string
  since: number
  /** Its product was told apart when it was kept; a row without it is from an older version. */
  settled?: true
  /** Set once it happened (met) or can no longer happen (stale). */
  over?: { what: string; stale: boolean; at: number; exactEvidence?: true }
  /** When the agent was told it happened (once). */
  wokeAt?: number
  /** When it was asked "still waiting?" (free text, once). */
  askedAt?: number
}

/** Free-text waits are re-asked after this long with no way to check them. */
export const SOFT_RECHECK_MS = 2 * 60 * 60_000

/** What to do about one open wait now. */
export function waitAction(w: OpenWait, check: WaitCheck, now: number): 'wake' | 'ask' | 'none' {
  if (check.status === 'met' || check.status === 'stale') return w.wokeAt ? 'none' : 'wake'
  if (check.status === 'unknown' && !w.askedAt && now - w.since >= SOFT_RECHECK_MS) return 'ask'
  return 'none'
}

/** The note an agent gets when its wait is over. Words for the agent only (a notice in the chat). */
export function wakeText(w: OpenWait): string {
  const what = w.over?.what ?? 'it happened'
  return w.over?.stale
    ? `[Conductor] What you were waiting on can no longer happen as you wrote it: ${what} (you waited on: ${clip(w.text, 160)}). Check where your task stands now and carry on; if nothing is left for you, say so with agent_status (done or ready_to_check).`
    : `[Conductor] What you waited for happened: ${what} (you waited on: ${clip(w.text, 160)}). Pick up from there and finish; if nothing is left for you, say so with agent_status (done or ready_to_check).`
}

/** The soft re-check of a free-text wait, to the agent (never the person). */
export function stillWaitingText(w: OpenWait): string {
  return `[Conductor] Still waiting on ${clip(w.text, 160)}? If it already happened or no longer matters, carry on with your task. If you still wait, call agent_status waiting_on again with a wait Superagent can check (agent, release, person_action, external with a CI run id, or time).`
}
