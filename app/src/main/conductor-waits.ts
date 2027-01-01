/**
 * Superagent re-checks what waiting agents wait on (2026-12-01: #233 sat on "Waiting · beta.89
 * (being prepared by 238)" hours after beta.89 and beta.90 shipped). Rules in shared/agent-wait.ts;
 * this keeps each worker's open wait (kv `conductor.wait:<chatId>`), checks it every few minutes
 * and on events, and acts once:
 *
 * - it happened (or can no longer happen as written): the card says so ("Waiting · already
 *   happened: …"), Main's state block lists it under STALE WAITS, and the agent is told once
 *   ("What you waited for happened: …") so it finishes or says it is done;
 * - a free-text wait nothing here can check, after 2 h: one soft "Still waiting on …?" to the agent,
 *   never to the person.
 *
 * No Electron and no conductor-tools import: the store, the facts and the send are handed in.
 */
import { execGit } from './git-read'
import { GH_CANDIDATES } from './pr-autofix'
import { buildHolding, readTestflightBuilds } from './testflight-builds'
import { buildWordExact } from '../shared/testflight-build'
import { desktopRepository, publicationReader } from './wait-publication'
import {
  checkWait,
  inferWait,
  resolveUntil,
  settleWait,
  stillWaitingText,
  waitAction,
  wakeText,
  type OpenWait,
  type WaitFacts,
  type WaitSpec
} from '../shared/agent-wait'

export const WAIT_KEY = 'conductor.wait:'
export const WAIT_TICK_MS = 3 * 60_000

export interface WaitDeps {
  kvGet: (k: string) => string | null | undefined
  kvSet: (k: string, v: string) => void
  kvDel: (k: string) => void
  kvByPrefix: (p: string) => { key: string; value: string }[]
  now: () => number
  /** The facts for this agent's project (agents, releases, installed version, CI). */
  facts: (chatId: string) => Promise<WaitFacts | null>
  /** Whether Superagent may send this agent a note now (open, not working, no hand mark, keep-going on). */
  mayTell: (chatId: string) => boolean
  /** The agent is closed or gone: its wait goes. */
  gone: (chatId: string) => boolean
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** A card changed. */
  changed: (chatId: string) => void
  log?: (chatId: string, what: string) => void
}

/** What the turn said it waits on, kept until a new message reaches the agent. */
export function noteWait(
  d: Pick<WaitDeps, 'kvGet' | 'kvSet' | 'kvDel' | 'now'>,
  chatId: string,
  w: { text: string; spec?: WaitSpec } | null
): void {
  if (!w || !w.text.trim()) {
    d.kvDel(WAIT_KEY + chatId)
    return
  }
  const spec = timed(w.spec ? settleWait(w.spec, w.text) : inferWait(w.text), w.text, d.now())
  const prev = readWait(d, chatId)
  // The same wait said again keeps its age (the 2 h soft re-check counts from the first time) and
  // its marks, so a wake or a "still waiting?" is not sent twice for one wait.
  const same = prev && JSON.stringify(prev.spec) === JSON.stringify(spec)
  const next: OpenWait = same
    ? { ...prev!, text: w.text }
    : { spec, text: w.text, since: d.now(), settled: true }
  d.kvSet(WAIT_KEY + chatId, JSON.stringify(next))
}

/** A time wait with its exact moment (date, zone and when it was said), so "08:30 UTC on 15 Dec"
 *  said on 14 Dec is not over at 08:30 on the 14th. Other waits as they are. */
function timed(spec: WaitSpec, text: string, since: number): WaitSpec {
  if (spec.kind !== 'time' || spec.at != null) return spec
  const at = resolveUntil(spec.until, text, since)
  return at == null ? spec : { ...spec, at }
}

const isIos = (s: WaitSpec): boolean => s.kind === 'release' && s.product === 'ios'

/**
 * A row from a version that did not tell iPhone versions apart ("TestFlight 1.0.5" stood as the desktop's
 * 1.0.5) is read from its words once more. What was said of the wrong product goes with it. One kept since
 * is `settled`: what the agent gave is never overruled.
 */
function readAgain(w: OpenWait): OpenWait {
  if (w.settled) return w
  const now = inferWait(w.text)
  const other =
    needsProof(w.spec) &&
    needsProof(now) &&
    now.version === w.spec.version?.replace(/^v/i, '') &&
    isIos(now) !== isIos(w.spec)
  if (!other) return { ...w, settled: true }
  const { over: _, wokeAt: __, ...rest } = w
  return { ...rest, spec: now, settled: true }
}

/** A wait on a version or a build: over only with evidence for exactly that one. */
function needsProof(s: WaitSpec): s is Extract<WaitSpec, { kind: 'release' | 'person_action' }> {
  return s.kind === 'release' || (s.kind === 'person_action' && !!s.version)
}

export function readWait(d: Pick<WaitDeps, 'kvGet'>, chatId: string): OpenWait | null {
  try {
    const raw = d.kvGet(WAIT_KEY + chatId)
    return raw ? readAgain(JSON.parse(raw) as OpenWait) : null
  } catch {
    return null
  }
}

/** Legacy version-order claims must not leak to a card before the first async recheck. */
function trustedOver(w: OpenWait): boolean {
  return !!w.over && (!needsProof(w.spec) || !!w.over.exactEvidence)
}

/** The happened / stale note for a card, when its wait is over. */
export function waitOverOf(
  d: Pick<WaitDeps, 'kvGet'>,
  chatId: string
): OpenWait['over'] | undefined {
  const w = readWait(d, chatId)
  return w && trustedOver(w) ? w.over : undefined
}

/** One look at every open wait. Returns what it did, for tests and the log. */
export async function checkWaits(d: WaitDeps): Promise<{ chatId: string; did: string }[]> {
  const out: { chatId: string; did: string }[] = []
  for (const row of d.kvByPrefix(WAIT_KEY)) {
    const chatId = row.key.slice(WAIT_KEY.length)
    let w: OpenWait
    let old: OpenWait
    try {
      old = JSON.parse(row.value) as OpenWait
      w = readAgain(old)
    } catch {
      d.kvDel(row.key)
      continue
    }
    if (d.gone(chatId)) {
      d.kvDel(row.key)
      out.push({ chatId, did: 'gone' })
      continue
    }
    const facts = await d.facts(chatId).catch(() => null)
    if (!facts) continue
    // Changed while the facts were read (a turn ended, the start-up seed replaced it): the next
    // look takes the new one; writing this copy back would undo it.
    if (d.kvGet(row.key) !== row.value) continue
    const now = d.now()
    if (w !== old) {
      d.kvSet(row.key, JSON.stringify(w))
      if (old.over && !w.over) d.changed(chatId)
    }
    // A time wait kept before its exact moment was worked out (it was read as "today"): work it
    // out now from its words and when it was said, and take back an "already happened" that was
    // given before that moment (WD-374, 2026-12-14).
    if (w.spec.kind === 'time' && w.spec.at == null) {
      const spec = timed(w.spec, w.text, w.since)
      if (spec !== w.spec) {
        w = { ...w, spec }
        if (w.over && !w.over.stale && now < (spec as { at: number }).at) {
          delete w.over
          delete w.wokeAt
          d.changed(chatId)
          d.log?.(chatId, 'wait was marked over before its time: open again')
        }
        d.kvSet(row.key, JSON.stringify(w))
      }
    }
    // Old records inferred publication/installation from tags or a higher version. Retract
    // those labels even when offline; never keep presenting the old unsupported claim.
    const proven = needsProof(w.spec)
    const c = checkWait(w.spec, facts)
    if (proven && w.over && !w.over.exactEvidence) {
      delete w.over
      // Told, and true by today's proof too: not told a second time.
      if (c.status !== 'met') delete w.wokeAt
      d.kvSet(row.key, JSON.stringify(w))
      d.changed(chatId)
    }
    if ((c.status === 'met' || c.status === 'stale') && !w.over) {
      w.over = {
        what: c.what,
        stale: c.status === 'stale',
        at: now,
        ...(proven ? { exactEvidence: true as const } : {})
      }
      d.kvSet(row.key, JSON.stringify(w))
      d.changed(chatId)
      d.log?.(chatId, `wait over (${c.status}): ${c.what}`)
      out.push({ chatId, did: c.status })
    }
    // A verified event remains fulfilled if the next network check is offline. The stored
    // wording names when it was verified, rather than claiming current availability.
    const confirmed =
      proven && w.over?.exactEvidence ? { status: 'met' as const, what: w.over.what } : c
    const act = waitAction(w, confirmed, now)
    if (act === 'none' || !d.mayTell(chatId)) continue
    const text = act === 'wake' ? wakeText(w) : stillWaitingText(w)
    const sent = await d.send(chatId, text).catch(() => ({ ok: false }))
    if (!sent.ok) continue
    // The message starts a new turn, which clears the wait (noteWait on its turn end) unless it is
    // said again; mark it in case it is.
    const fresh = readWait(d, chatId) ?? w
    if (act === 'wake') fresh.wokeAt = now
    else fresh.askedAt = now
    d.kvSet(row.key, JSON.stringify(fresh))
    d.log?.(chatId, act === 'wake' ? 'told it its wait is over' : 'asked whether it still waits')
    out.push({ chatId, did: act })
  }
  return out
}

/** Lines for Main's state block: every wait that already happened, so it never relays it as one. */
export function staleWaitLines(
  d: Pick<WaitDeps, 'kvByPrefix'>,
  nameOf: (chatId: string) => string | null
): string[] {
  const lines: string[] = []
  for (const row of d.kvByPrefix(WAIT_KEY)) {
    try {
      const w = readAgain(JSON.parse(row.value) as OpenWait)
      if (!w.over || !trustedOver(w)) continue
      const name = nameOf(row.key.slice(WAIT_KEY.length))
      if (!name) continue
      lines.push(
        `- ${name} waits on "${w.text.slice(0, 120)}", but ${w.over.stale ? 'that can no longer happen' : 'it already happened'}: ${w.over.what}.${w.wokeAt ? ' Superagent told it.' : ''}`
      )
    } catch {
      // skip
    }
  }
  return lines
}

// ---- facts from git and gh, cached (cheap: at most one look per project every few minutes) ----

function start(cmd: string, args: string[], cwd?: string): Promise<{ out: string | null; missing: boolean }> {
  // Read at each call: an app started from Finder gets its PATH after this file is loaded.
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
  return new Promise((resolve) => {
    execGit(cmd, args, { cwd, timeout: 8000, maxBuffer: 2 << 20, env }, (err, out) =>
      resolve({ out: err ? null : out, missing: err?.code === 'ENOENT' })
    )
  })
}
/** A read with git or gh; null when it failed. `gh` is looked for where it is installed, not only on PATH. */
async function run(cmd: string, args: string[], cwd?: string): Promise<string | null> {
  for (const bin of cmd === 'gh' ? GH_CANDIDATES : [cmd]) {
    const r = await start(bin, args, cwd)
    if (!r.missing) return r.out
  }
  return null
}

export const desktopPublication = publicationReader(run)

interface ReleaseFacts {
  repository: string | null
  testflight: number | null
  /** Numbers Xcode Cloud's own success stands behind. */
  built: number[]
  unnumbered: boolean
}
const releaseCache = new Map<string, ReleaseFacts & { at: number }>()

/**
 * The project's publication destination and newest numbered TestFlight build, from its repositories
 * (cached 3 min). `unnumbered`: a newer build is out whose number nothing here knows.
 */
export async function releaseFacts(
  repos: string[],
  now = Date.now()
): Promise<ReleaseFacts> {
  const key = repos.join('|')
  const hit = releaseCache.get(key)
  if (hit && now - hit.at < WAIT_TICK_MS) return hit
  const repository = await desktopRepository(repos, run)
  let testflight: number | null = null
  const built: number[] = []
  let unnumbered = false
  for (const repo of repos) {
    for (const base of ['origin/main', 'main']) {
      if ((await run('git', ['-C', repo, 'rev-parse', '--verify', '-q', base])) == null) continue
      const { shipped } = await readTestflightBuilds(repo, base, now)
      const numbered = shipped.find((b) => b.number != null)
      if (numbered) testflight = Math.max(testflight ?? 0, numbered.number!)
      for (const b of shipped) if (b.archived && b.number != null) built.push(b.number)
      if (shipped.length && shipped[0].number == null) unnumbered = true
      break
    }
  }
  const entry = { at: now, repository, testflight, built, unnumbered }
  releaseCache.set(key, entry)
  return entry
}

/**
 * A build of a commit of main, from the project's repos: the TestFlight build that holds
 * `sha` when there is one (its number, else "of 27 Dec (d86a4d5)"); else the tip's short id when main moved past `sha` (Xcode Cloud builds
 * the tip, so a build of `sha` alone never comes); null while `sha` is the tip.
 */
export async function buildOfCommit(
  repos: string[],
  sha: string
): Promise<{ build: number | string } | { newer: string } | null> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return null
  for (const repo of repos) {
    if ((await run('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`])) === null) continue
    for (const base of ['origin/main', 'main']) {
      if ((await run('git', ['-C', repo, 'rev-parse', '--verify', '-q', base])) == null) continue
      const builds = await readTestflightBuilds(repo, base)
      // A title nobody could check against its build does not end a wait.
      const held = await buildHolding(repo, { shipped: builds.shipped.filter((b) => b.sure) }, sha)
      if (held) return { build: held.number ?? buildWordExact(held).replace(/^build /, '') }
      break
    }
    for (const base of ['origin/main', 'main']) {
      const tip = (await run('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', base]))?.trim()
      if (!tip) continue
      const full = (await run('git', ['-C', repo, 'rev-parse', sha]))?.trim()
      if (full && full !== tip && (await run('git', ['-C', repo, 'merge-base', '--is-ancestor', full, tip])) !== null)
        return { newer: tip.slice(0, 7) }
      break
    }
  }
  return null
}

const ciCache = new Map<string, { at: number; state: 'running' | 'success' | 'failure' | null }>()
/** A GitHub Actions run's state through `gh` (absent on most Macs: then unknown). */
export async function ciRunState(
  id: string,
  cwd: string | undefined,
  now = Date.now()
): Promise<'running' | 'success' | 'failure' | null> {
  const hit = ciCache.get(id)
  if (hit && now - hit.at < WAIT_TICK_MS) return hit.state
  let state: 'running' | 'success' | 'failure' | null = null
  const out = await run('gh', ['run', 'view', id, '--json', 'status,conclusion'], cwd)
  if (out != null) {
    try {
      const j = JSON.parse(out) as { status?: string; conclusion?: string }
      state =
        j.status !== 'completed' ? 'running' : j.conclusion === 'success' ? 'success' : 'failure'
    } catch {
      state = null
    }
  }
  ciCache.set(id, { at: now, state })
  return state
}
