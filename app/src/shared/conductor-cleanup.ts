import { LOAD_POLICY } from './load-policy'
/**
 * Cleaning up old finished Conductor agents: the rules, with no I/O so they can be tested
 * without a disk, a clock or git. `main/conductor-cleanup.ts` reads the facts and acts on them.
 *
 * Two layers, in this order: (a) the agent's git worktree folder and local branch, removed ONLY
 * when `judgeWorktree` says it is safe; (b) the agent's record (row, summary, transcript), after
 * one history line has gone to the Conductor's memory. An agent that fails any safety check is
 * kept whole.
 */

export const DAY_MS = 86_400_000
/** What the setting means: 0 is Off. */
export const CLEANUP_CHOICES = [0, 7, 14, 30, 60, 90] as const
export const DEFAULT_CLEANUP_DAYS = 30
/** The slow layer runs at most once a day (persisted, so a restart does not run it again). */
export const CLEANUP_EVERY_MS = DAY_MS
/** Never at start-up: the first look comes half an hour after launch. */
export const CLEANUP_FIRST_MS = 30 * 60_000
/** When a look finds the Mac busy or in use, it looks again this much later. */
export const CLEANUP_RETRY_MS = 30 * 60_000
/** "Idle": no keyboard or mouse for this long. */
export const CLEANUP_IDLE_MS = 10 * 60_000

/**
 * Whether the cleanup may run in this process at all.
 *
 * - `off`: a test or e2e instance (any test flag), and ALWAYS with COVE_PERF_DATA (a copy of the
 *   person's real stores, whose agents point at real folders). It does not measure, remove or run git.
 * - `sandbox`: the cleanup's own e2e (COVE_E2E_CLEANUP, unpackaged, no real data): it runs, but only
 *   on folders under the temp directory (`insideSandbox`).
 * - `on`: the person's own app.
 */
export type CleanupMode = 'on' | 'off' | 'sandbox'
export function cleanupMode(
  env: Record<string, string | undefined>,
  packaged: boolean
): { mode: CleanupMode; why?: string } {
  if (env.COVE_PERF_DATA) return { mode: 'off', why: 'COVE_PERF_DATA (a copy of real data)' }
  if (env.COVE_E2E_CLEANUP && !packaged) return { mode: 'sandbox', why: 'COVE_E2E_CLEANUP' }
  const flag = Object.keys(env).find(
    (k) =>
      !!env[k] &&
      (k === 'COVE_USER_DATA' ||
        k.startsWith('COVE_E2E') ||
        k === 'VITEST' ||
        k === 'PLAYWRIGHT_TEST' ||
        k.startsWith('PW_TEST') ||
        k === 'CLAUDE_LIVE' ||
        (k === 'NODE_ENV' && env[k] === 'test'))
  )
  return flag ? { mode: 'off', why: flag } : { mode: 'on' }
}

/** In sandbox mode: only paths inside the temp directory (`tmp`, already resolved) are touched. */
export function insideSandbox(path: string, tmps: readonly string[]): boolean {
  const p = path.replace(/\/+$/, '')
  return tmps.some((t) => {
    const root = t.replace(/\/+$/, '')
    return root.length > 1 && p.startsWith(root + '/')
  })
}

/**
 * Whether the scheduled slow run goes now. At most once a day, only while nobody has touched the Mac
 * for a while, and never while it is busy (the same threshold as the heavy-job gate) or a heavy job
 * (e2e, app build, xcodebuild) runs.
 */
export function scanDecision(i: {
  now: number
  lastRun: number | null
  idleMs: number
  load1: number
  cores: number
  heavyJobs: number
}): 'run' | 'not-due' | 'busy' | 'in-use' {
  if (i.lastRun != null && i.now - i.lastRun < CLEANUP_EVERY_MS) return 'not-due'
  if (i.heavyJobs > 0 || loadHigh(i)) return 'busy'
  if (i.idleMs < CLEANUP_IDLE_MS) return 'in-use'
  return 'run'
}

/**
 * Too loaded for a background chore: over load-policy.ts calmRatio (1 × the cores). Stricter
 * than the agents' "busy" on purpose: a cleanup can always wait, an agent's work should not.
 */
export function loadHigh(s: { load1: number; cores: number }): boolean {
  return s.cores > 0 && s.load1 > s.cores * LOAD_POLICY.calmRatio
}

/**
 * Folders a size never walks: what is rebuilt or fetched (it is most of a worktree's files) and git's
 * own data. A size is shown only on demand and is the agent's own work, not its dependencies.
 */
export const SIZE_SKIPS = [
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  'Pods',
  'DerivedData',
  '.build',
  'build',
  'dist',
  'out',
  'target',
  '.gradle'
] as const
/** Longest a size may take; past it the size is unknown (0). */
export const SIZE_TIMEOUT_MS = 15_000

/** The one command a size is measured with: lowest priority, skipping the heavy folders. */
export function sizeCommand(path: string): { cmd: string; args: string[] } {
  return {
    cmd: '/usr/bin/nice',
    args: ['-n', '19', '/usr/bin/du', '-sk', ...SIZE_SKIPS.flatMap((d) => ['-I', d]), path]
  }
}

/** The setting as stored (a string) or typed (a number): one of the choices, else the default. */
export function normalizeDays(raw: unknown): number {
  if (raw == null || raw === '') return DEFAULT_CLEANUP_DAYS
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  return (CLEANUP_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_CLEANUP_DAYS
}

export const daysLabel = (d: number): string => (d === 0 ? 'Off' : `${d} days`)

/** When the clock of a candidate started: when it was closed, or when a Done agent last moved. */
export function clockStart(c: { closedAt: number | null; updatedAt: number }): number {
  return c.closedAt ?? c.updatedAt
}

/** Due once it has been closed (or idle) for MORE than `days`. Off (0) is never due. */
export function isDue(start: number, days: number, now: number): boolean {
  return days > 0 && now - start > days * DAY_MS
}

/** Whole days left before it goes ("removes in 3 days"); 0 means at the next run. */
export function daysLeft(start: number, days: number, now: number): number {
  return Math.max(0, Math.ceil((start + days * DAY_MS - now) / DAY_MS))
}

export const removesIn = (n: number): string =>
  n <= 0 ? 'removes soon' : `removes in ${n} day${n === 1 ? '' : 's'}`

/**
 * When a closed agent becomes due: the moment `isDue` turns true. The daily run deletes it at its
 * first look after that (only while the Mac is idle), so the label never promises an earlier time.
 */
export const deletesAt = (start: number, days: number): number => start + days * DAY_MS

/** Calendar days from `now`'s day to `at`'s day, in local time (DST-safe). */
function calendarDays(at: number, now: number): number {
  const a = new Date(at)
  const b = new Date(now)
  const da = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())
  const db = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())
  return Math.round((da - db) / DAY_MS)
}

/**
 * The quiet line on a closed card: "deletes in 5 days", "deletes tomorrow", "deletes today", and
 * "deletes soon" once due (the next daily run takes it; "waits for your OK" before the first OK). The iPhone app mirrors this word for word
 * (ConductorCleanupWords.swift).
 */
export function deletesLabel(at: number, now: number, asks = false): string {
  // Due. Before the person's first OK the run only asks (`first: 'ask'`), it deletes nothing.
  if (at <= now) return asks ? 'waits for your OK' : 'deletes soon'
  const n = calendarDays(at, now)
  if (n <= 0) return 'deletes today'
  if (n === 1) return 'deletes tomorrow'
  return `deletes in ${n} days`
}

/** The line at the top of Closed: the rule, or that nothing is deleted by itself. */
export const closedRuleLine = (days: number, asks = false): string =>
  days > 0
    ? `Closed agents are deleted after ${days} days${asks ? ' (asks first)' : ''}`
    : 'Kept until you delete them'

// --- The fast layer: a finished agent's folder ----------------------------------------------------

/**
 * How soon a finished (Done or closed) agent's worktree folder and branch go once they are safe.
 * The agent itself (chat, summary, ticket) stays; its next message cuts a fresh folder from main.
 */
export const FOLDER_CHOICES = ['off', 'now', '30m', '1d'] as const
export type FolderChoice = (typeof FOLDER_CHOICES)[number]
export const DEFAULT_FOLDER_CHOICE: FolderChoice = '30m'
export const FOLDER_LABEL: Record<FolderChoice, string> = {
  off: 'Off',
  now: 'Right away',
  '30m': 'After 30 minutes',
  '1d': 'After 1 day'
}
const FOLDER_MS: Record<FolderChoice, number | null> = {
  off: null,
  now: 0,
  '30m': 30 * 60_000,
  '1d': DAY_MS
}
/**
 * A Done agent (not closed) is given at least this long even with "Right away": the Conductor may
 * still send it on (keep-going waits seconds), and an idle chat's process is let go after 2 minutes.
 */
export const DONE_FLOOR_MS = 3 * 60_000
/** How often the fast layer looks (it is also poked when an agent is closed or finishes). */
export const FOLDER_EVERY_MS = 30 * 60_000
/** Its first look after launch: never at start-up. */
export const FOLDER_FIRST_MS = 10 * 60_000

export function normalizeFolderChoice(raw: unknown): FolderChoice {
  return (FOLDER_CHOICES as readonly string[]).includes(String(raw))
    ? (String(raw) as FolderChoice)
    : DEFAULT_FOLDER_CHOICE
}

/** The grace in ms, or null when Off. */
export const folderGraceMs = (c: FolderChoice): number | null => FOLDER_MS[c]

/**
 * A Done agent that is still open keeps its warm folder for a while (dependencies linked, caches
 * built, DerivedData warm): a follow-up goes to the same agent and would otherwise start in a fresh,
 * cold copy that recompiles everything (an iOS agent's first xcodebuild ran ~18 swift-frontends,
 * 2026-12-01). But not for ever: 2026-12-22 the disk filled up with ~80 GB of clean worktrees of
 * Done agents nobody went back to ("Superagent should have automatic worktree clean"). So a Done
 * agent's folder goes once it has been idle DONE_IDLE_MS, or DONE_SEEN_IDLE_MS when the person has
 * looked at it since it finished. Only a clean folder whose commits are on main goes (the strict
 * `judgeWorktree`); anything else stays and is listed as kept.
 */
export const DONE_IDLE_MS = DAY_MS
export const DONE_SEEN_IDLE_MS = 6 * 3_600_000

/**
 * Which finished agents the fast layer takes a folder from. A CLOSED agent's, once due. A Done agent
 * that is still open: the person's own "Clean up now" (`manual`) at once, a scheduled run once it has
 * idled long enough (`doneIdleEnough`). A kept folder is brought up to date before its next message
 * (`fastForwardDecision`).
 */
export function folderTakes(
  state: 'closed' | 'done',
  manual: boolean,
  idle?: { updatedAt: number; seenAt: number | null; now: number }
): boolean {
  if (state === 'closed' || manual) return true
  return !!idle && doneIdleEnough(idle)
}

/** A Done (open) agent has been left alone long enough for its folder to go. */
export function doneIdleEnough(i: { updatedAt: number; seenAt: number | null; now: number }): boolean {
  const idle = i.now - i.updatedAt
  const seen = i.seenAt != null && i.seenAt >= i.updatedAt
  return idle >= (seen ? DONE_SEEN_IDLE_MS : DONE_IDLE_MS)
}

/**
 * Bring a kept agent folder up to date before its next message? Only when it is clean, on a branch,
 * and every commit of that branch is already in the up-to-date main (HEAD an ancestor of it): then
 * `git merge --ff-only` moves it to main and nothing can be lost. Anything else is left as it is
 * (never a rebase, a merge commit or a force).
 */
export function fastForwardDecision(f: {
  dirty: boolean | null
  onBranch: boolean
  /** HEAD is an ancestor of the up-to-date main. */
  headInMain: boolean | null
  /** HEAD already equals the up-to-date main. */
  current: boolean
}): 'ff' | 'current' | 'keep' {
  if (f.current) return 'current'
  if (f.dirty !== false || !f.onBranch || f.headInMain !== true) return 'keep'
  return 'ff'
}

/** Has a finished agent waited long enough? Closed: from its close; Done: from its last move. */
export function folderDue(
  c: { state: 'closed' | 'done'; closedAt: number | null; updatedAt: number },
  graceMs: number,
  now: number
): boolean {
  const wait = c.state === 'done' ? Math.max(graceMs, DONE_FLOOR_MS) : graceMs
  return now - clockStart(c) >= wait
}

/**
 * Ignored files a worktree may hold that are safe to lose: they are rebuilt (dependencies, build
 * output, caches). Anything else ignored (a .env, local settings, notes) is somebody's unsaved work.
 * `.superagent` is not on it: it is moved to the project, never deleted.
 */
const REBUILDABLE = new Set([
  '.angular',
  '.nx',
  '.expo',
  '.dart_tool',
  'node_modules',
  'out',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.vite',
  '.parcel-cache',
  '.svelte-kit',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  'target',
  '.gradle',
  'DerivedData',
  // SwiftPM's build output (`swift build`, `--scratch-path .build-rel`): rebuilt from the source.
  '.build',
  'Pods',
  '.DS_Store',
  '.eslintcache',
  '.worktrees'
])

/**
 * A second build output kept beside the usual one for a before/after comparison: `out-before`,
 * `out-after`, `dist-old`, `.p83-before-out` (the repo's own instructions say to build an old version
 * with `--outDir out-before`). Rebuilt from the source like `out`.
 */
const OUTPUT_VARIANT = /^(?:(?:out|dist|build)[-_][\w.-]+|\.[\w.-]+-out|\.build[-_][\w.-]+)$/

/** Is an ignored path (as git lists it, dirs end in /) rebuildable? */
export function isRebuildable(path: string): boolean {
  const parts = path.replace(/\/+$/, '').split('/').filter(Boolean)
  if (parts.some((p) => REBUILDABLE.has(p) || OUTPUT_VARIANT.test(p))) return true
  const base = parts[parts.length - 1] ?? ''
  return /\.(log|tsbuildinfo|pyc)$/.test(base)
}

const MAKES =
  /\b(generated|regenerated|compiled|copied|fetched|downloaded|built|builds?|caches?|output|artifacts?|rebuil\w*|xcodegen)\b/i
const PRECIOUS =
  /(never commit|secrets?|credentials?|passwords?|tokens?|private|\bkeys?\b|keychain|\.env\b|personal|\bnotes?\b)/i

/**
 * What the repo itself says about an ignore rule: the comment block it sits under in its
 * .gitignore ("# compiled by native/build.sh", "# fetched by scripts/…", "# generated by xcodegen").
 * Rebuildable only when that comment says it is made, and says nothing of secrets or notes.
 * `lines` is the ignore file, `lineNo` the rule's line (1-based), as `git check-ignore -v` gives.
 */
export function commentSaysRebuildable(lines: string[], lineNo: number): boolean {
  let i = lineNo - 2
  // Up over the rules of the same block to the comment above them.
  while (i >= 0 && lines[i].trim() && !lines[i].trim().startsWith('#')) i--
  const comment: string[] = []
  while (i >= 0 && lines[i].trim().startsWith('#')) comment.unshift(lines[i--])
  const text = comment.join(' ')
  return !!text && MAKES.test(text) && !PRECIOUS.test(text)
}

/**
 * The ignored paths that are NOT safe to lose. A `.superagent` folder at any depth (`app/.superagent/`
 * as well as the top one) is handled apart: it is moved into the project before a copy goes
 * (`rescueSuperagent`), never deleted.
 */
export function unsavedIgnored(paths: string[]): string[] {
  return paths.filter((p) => !p.split('/').includes('.superagent') && !isRebuildable(p))
}

// --- The safety decision -----------------------------------------------------------------------

/** What is known about an agent's folder. `null` is "could not tell", and always refuses. */
export interface WorktreeFacts {
  /** The agent's own folder; null when it has none (it never got a copy). */
  path: string | null
  /** Where path really is (links resolved); null when it is gone or unreadable. */
  resolved: string | null
  exists: boolean
  /** The folder itself is a symbolic link. */
  isLink: boolean
  /** The folder's parent is a folder named `.worktrees`. */
  inWorktreesDir: boolean
  /** That `.worktrees` belongs to this agent's own project (its parent is the project folder). */
  belongsToProject: boolean
  /** The folder is, holds or sits inside the folder some project lives in. */
  isProjectFolder: boolean
  /** A process runs in it, or the agent itself is running. */
  running: boolean | null
  /** Uncommitted or untracked changes (or loose files, for a set of repos). */
  dirty: boolean | null
  /** What makes it dirty, relative to the folder ("app/e2e/zz-check.spec.ts"), when known. */
  unsaved?: string[]
  /** Every commit of the branch is in main / its base. */
  merged: boolean | null
  /** Another chat that stays uses the same folder. */
  sharedWithOther: boolean
  /** The Mac could not tell whether another chat uses it; `running` is null then. */
  useUnknown?: boolean
}

export type RefuseReason =
  | 'project-folder'
  | 'outside-worktrees'
  | 'link'
  | 'running'
  | 'dirty'
  | 'edited-shared'
  | 'unmerged'
  | 'shared'
  | 'unknown'
  | 'failed'

export type Verdict =
  | {
      safe: true
      /** There is a folder to remove (false: only the record goes). */ remove: boolean
      /**
       * Closed agents only (2026-12-09): its folder still holds work, so it is saved to a rescue
       * branch first, then the folder goes with the agent. Nothing in Closed is ever "kept".
       */
      rescue?: boolean
    }
  | { safe: false; reason: RefuseReason }

export const REFUSE_LABEL: Record<RefuseReason, string> = {
  'project-folder': 'works in your project folder',
  'outside-worktrees': 'its folder is not a Superagent worktree',
  link: 'its folder is a link',
  running: 'still in use',
  dirty: 'unsaved work',
  'edited-shared': 'changed files in your project folder',
  unmerged: 'unmerged work',
  shared: 'its folder is shared with another chat',
  unknown: 'could not check its folder',
  failed: 'its folder could not be removed'
}

/** The label on a kept agent's card: "kept: unmerged work". */
export const keptLabel = (r: RefuseReason): string =>
  // 2026-12-09: "kept: unsaved work" on a Closed card read as "closed with unsaved work". It only says
  // the clean-up kept the agent's FOLDER; the agent itself is a closed record (Reopen brings it back).
  r === 'dirty' || r === 'unmerged' || r === 'edited-shared'
    ? `folder kept: ${REFUSE_LABEL[r]}`
    : `kept: ${REFUSE_LABEL[r]}`

/**
 * May this agent's folder and branch be removed? Every doubt refuses. The order is the order of
 * seriousness, so the reason shown is the worst one.
 */
export function judgeWorktree(f: WorktreeFacts, closed = false): Verdict {
  // 2026-12-09, "the one in closed should all be automatically deleted, no kept state is allowed in
  // closed": a closed agent always goes at its countdown. What it still holds is saved to a rescue
  // branch first (`rescue`); a folder that is not its own copy is never touched (only the record goes).
  if (closed) {
    if (f.isProjectFolder || f.path == null) return { safe: true, remove: false }
    if (!f.exists) return f.running ? { safe: false, reason: 'running' } : { safe: true, remove: false }
    if (!f.inWorktreesDir || !f.belongsToProject || f.isLink || f.resolved == null)
      return { safe: true, remove: false }
    if (f.running !== false) return { safe: false, reason: f.running ? 'running' : 'unknown' }
    if (f.sharedWithOther) return { safe: true, remove: false }
    // Could not be read: nobody knows what would go. It waits, and a delete by hand says so.
    if (f.dirty === null || f.merged === null) return { safe: false, reason: 'unknown' }
    return { safe: true, remove: true, ...(f.dirty === false && f.merged === true ? {} : { rescue: true }) }
  }
  // The user's own folder: never removed, whatever else is true of it.
  if (f.isProjectFolder) return { safe: false, reason: 'project-folder' }
  if (f.path == null) return { safe: true, remove: false }
  // Nothing on disk to lose. (A branch left in the repo is never deleted without its folder.)
  if (!f.exists)
    return f.running ? { safe: false, reason: 'running' } : { safe: true, remove: false }
  if (!f.inWorktreesDir || !f.belongsToProject) return { safe: false, reason: 'outside-worktrees' }
  if (f.isLink || f.resolved == null) return { safe: false, reason: f.isLink ? 'link' : 'unknown' }
  if (f.running !== false) return { safe: false, reason: f.running ? 'running' : 'unknown' }
  // Before what is in it: a folder that stays loses nothing, so nobody is warned about its files.
  if (f.sharedWithOther) return { safe: false, reason: 'shared' }
  if (f.dirty !== false) return { safe: false, reason: f.dirty ? 'dirty' : 'unknown' }
  if (f.merged !== true) return { safe: false, reason: f.merged === false ? 'unmerged' : 'unknown' }
  return { safe: true, remove: true }
}

// --- Words -------------------------------------------------------------------------------------

export function formatBytes(n: number): string {
  if (!(n > 0)) return '0 KB'
  const u = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  const s = v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)
  return `${s.replace(/\.0$/, '')} ${u[i]}`
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What was kept, in words: "1 with unmerged work", "2 with uncommitted changes". */
export function keptWords(kept: RefuseReason[]): string {
  const by = (r: RefuseReason[]): number => kept.filter((k) => r.includes(k)).length
  const parts: string[] = []
  const unmerged = by(['unmerged'])
  const dirty = by(['dirty'])
  const other = kept.length - unmerged - dirty
  if (unmerged) parts.push(`${unmerged} with unmerged work`)
  if (dirty) parts.push(`${dirty} with unsaved work`)
  if (other) parts.push(`${other} that could not be removed safely`)
  return parts.join(', ')
}

/** The one line the Conductor chat gets after a run. */
export function summaryLine(r: {
  removed: number
  days: number
  freed: number
  kept: RefuseReason[]
}): string {
  const head =
    r.removed > 0
      ? `Cleaned up ${plural(r.removed, 'agent')} older than ${r.days} days${
          r.freed > 0 ? `, freed ${formatBytes(r.freed)}` : ''
        }`
      : `Cleaned up nothing older than ${r.days} days`
  return r.kept.length ? `${head}; kept ${keptWords(r.kept)}` : head
}

/** One line for the Conductor's memory, so "which agent did X?" still works after the record goes. */
export function historyLine(h: {
  title: string
  key: string | null
  ticket: number | null
  summary: string
  closedAt: number | null
  merged: boolean | null
  removedAt: number
}): string {
  const ids = [h.key, h.ticket != null ? `#${h.ticket}` : null].filter(Boolean).join(' ')
  const day = (t: number): string => new Date(t).toISOString().slice(0, 10)
  const did = h.summary.replace(/\s+/g, ' ').trim().slice(0, 240)
  const state =
    h.merged === true ? 'merged' : h.merged === false ? 'not merged' : 'no folder to check'
  return (
    `Cleaned-up agent: ${h.title || 'untitled'}${ids ? ` (${ids})` : ''}. ` +
    `${did ? `Did: ${did}. ` : ''}` +
    `${h.closedAt != null ? `Closed ${day(h.closedAt)}. ` : 'Idle and done. '}` +
    `Work: ${state}. Record removed ${day(h.removedAt)}.`
  )
}

// --- What the windows are shown ----------------------------------------------------------------

export interface ConductorCleanupPreviewItem {
  chatId: string
  workspaceId: string
  project: string
  title: string
  ticket: number | null
  state: 'closed' | 'done'
  idleDays: number
  bytes: number
  safe: boolean
  /** Why it is kept, when it is not safe. */
  label?: string
}

/** What the first-run question shows: what would go, how much room it frees, what stays. */
export interface ConductorCleanupProposal {
  at: number
  days: number
  bytes: number
  items: { chatId: string; title: string; project: string; bytes: number }[]
  kept: { chatId: string; title: string; label: string }[]
}

export interface ConductorCleanupView {
  days: number
  first: 'ask' | 'ok' | 'keep'
  proposal: ConductorCleanupProposal | null
  /** Kept for unmerged or uncommitted work and not yet seen by the person. */
  keptNotice: { chatId: string; workspaceId: string; title: string; label: string }[]
  /** The last run's line for this project, until dismissed. */
  line: string | null
  running: boolean
}

/** A finished agent's folder in the "Folders" dry run. */
export interface ConductorFolderItem {
  chatId: string
  workspaceId: string
  project: string
  title: string
  ticket: number | null
  state: 'closed' | 'done'
  bytes: number
  safe: boolean
  label?: string
}

/** The "Folders" line: how many agent folders there are and what they take (null: measuring). */
export interface ConductorFoldersView {
  choice: FolderChoice
  count: number
  bytes: number | null
  running: boolean
}
