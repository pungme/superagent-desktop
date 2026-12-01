import type Database from 'better-sqlite3'
import { execFile } from 'child_process'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync
} from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'
import { isRepoSet, looseEntries, setMembers } from './repo-set'
import { trackChild } from './cleanup-children'
import { recall, remember } from './conductor-store'
import {
  clockStart,
  folderDue,
  folderTakes,
  historyLine,
  isDue,
  judgeWorktree,
  summaryLine,
  commentSaysRebuildable,
  unsavedIgnored,
  type RefuseReason,
  type Verdict,
  type WorktreeFacts
} from '../shared/conductor-cleanup'
import { trackerKey } from '../shared/conductor'
import {
  flagWords,
  outcomeOf,
  selectRows,
  type BulkFilter,
  type BulkItem,
  type BulkPlan
} from '../shared/conductor-bulk-delete'

/**
 * The work of cleaning up old finished Conductor agents, free of Electron: it takes a database
 * handle and the few things that touch the machine (`Deps`), so tests run it against an
 * in-memory database, real temporary git repos and a fake clock. The wiring (settings, timer,
 * IPC, windows) is in conductor-cleanup.ts.
 *
 * Never deletes anything itself: folders go through `deps.removeCopy` (chat-copy's own guarded
 * removal) and only when `judgeWorktree` agrees, judged again at the moment of removal.
 */
type Db = Database.Database

export interface Candidate {
  chatId: string
  workspaceId: string
  project: string
  projectPath: string
  mainChatId: string
  title: string
  ticket: number | null
  summary: string
  closedAt: number | null
  updatedAt: number
  cwd: string | null
  state: 'closed' | 'done'
}

export interface Deps {
  now: () => number
  /** The agent runs, is working or waits on the person. */
  isRunning: (chatId: string) => boolean
  /** Working folders of every process on the Mac (null: could not look, which refuses). */
  cwdsInUse: () => Promise<string[] | null>
  /** Bytes a folder takes. */
  sizeOf: (path: string) => Promise<number>
  removeCopy: (projectPath: string, wtPath: string) => Promise<boolean>
  deleteChat: (chatId: string) => void
  /** After a folder went: forget what is cached about it. */
  forgetGit?: (cwd: string) => void
  /** The fast layer took this agent's folder (its work was merged then). */
  wasCleaned?: (chatId: string) => boolean
  /** The fast layer took the folder: the next message must cut a fresh one. */
  detached?: (chatId: string, info: { branch: string | null; rescued: string | null }) => void
  /**
   * Set in the cleanup's own e2e (sandbox): only an agent whose folder and project pass it is even
   * looked at; any other is refused before git runs or anything is measured.
   */
  allowPath?: (path: string) => boolean
}

/** The sandbox guard: every path the agent names must pass. */
const allowed = (c: { cwd: string | null; projectPath: string }, deps: Deps): boolean =>
  !deps.allowPath || ((!c.cwd || deps.allowPath(c.cwd)) && deps.allowPath(c.projectPath))

export interface PlanItem {
  chatId: string
  workspaceId: string
  project: string
  title: string
  ticket: number | null
  state: 'closed' | 'done'
  /** Whole days since it was closed (or last moved). */
  idleDays: number
  bytes: number
  verdict: Verdict
}

// --- Reading the machine --------------------------------------------------------------------

const GIT_TIMEOUT = 20_000

function git(cwd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((res) =>
    trackChild(
      execFile(
        'git',
        ['-C', cwd, ...args],
        { encoding: 'utf8', timeout: GIT_TIMEOUT, maxBuffer: 8 * 1024 * 1024 },
        (err, out) => {
          const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
          res({ code, out: out ?? '' })
        }
      )
    )
  )
}

const real = (p: string): string | null => {
  try {
    return realpathSync(p)
  } catch {
    return null
  }
}

/** The base ref a worktree was cut from, when Superagent noted it (read from the git dir). */
async function recordedBase(wt: string): Promise<string | null> {
  const r = await git(wt, ['rev-parse', '--git-dir'])
  if (r.code !== 0) return null
  try {
    const dir = r.out.trim()
    const marker = join(dir.startsWith('/') ? dir : join(wt, dir), 'superagent-base')
    return existsSync(marker) ? readFileSync(marker, 'utf8').trim() || null : null
  } catch {
    return null
  }
}

/** Dirty: anything uncommitted or untracked. null when git cannot say (or it is no worktree of its own). */
export async function isDirty(wt: string): Promise<boolean | null> {
  // git looks upward: a plain folder inside the project would otherwise be judged by the PROJECT's state.
  const top = await git(wt, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || real(top.out.trim()) !== real(wt)) return null
  const r = await git(wt, ['status', '--porcelain'])
  if (r.code !== 0) return null
  if (r.out.trim().length > 0) return true
  // `git status` does not show ignored files, and `worktree remove --force` deletes them: a .env or
  // local notes would go without a word. Only rebuildable ones (node_modules, build output) may.
  const ign = await git(wt, [
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory'
  ])
  if (ign.code !== 0) return null
  const left = unsavedIgnored(ign.out.split('\n').filter(Boolean))
  if (!left.length) return false
  // What the repo's own .gitignore says each is ("# compiled by build.sh"): made things may go.
  return (await undocumented(wt, left)).length > 0
}

/** The ignored paths whose ignore rule is not documented as generated / compiled / fetched. */
async function undocumented(wt: string, paths: string[]): Promise<string[]> {
  // Many paths is a folder full of somebody's things: not worth asking about one by one.
  if (paths.length > 100) return paths
  const out: string[] = []
  const files = new Map<string, string[] | null>()
  const linesOf = (f: string): string[] | null => {
    if (!files.has(f)) {
      try {
        files.set(f, readFileSync(f.startsWith('/') ? f : join(wt, f), 'utf8').split('\n'))
      } catch {
        files.set(f, null)
      }
    }
    return files.get(f)!
  }
  // git also lists a folder that holds only ignored things (public/ beside public/ort/): its
  // listed children answer for it.
  const own = paths.filter((p) => !paths.some((q) => q !== p && q.startsWith(p)))
  for (const p of own) {
    // "<source>:<line>:<pattern>\t<path>"; exit 1 = no rule matched it.
    const r = await git(wt, ['check-ignore', '-v', '--no-index', p])
    const m = /^(.*):(\d+):[^\t]*\t/.exec(r.out)
    const lines = m ? linesOf(m[1]) : null
    if (!m || !lines || !commentSaysRebuildable(lines, Number(m[2]))) out.push(p)
  }
  return out
}

/**
 * Whether every commit of HEAD is already in main (or the base the worktree was cut from).
 * true / false, null when there is no base to compare to or git failed.
 */
async function isMerged(wt: string): Promise<boolean | null> {
  const bases = new Set<string>()
  const rec = await recordedBase(wt)
  if (rec) bases.add(rec)
  for (const b of ['main', 'master', 'origin/main', 'origin/master']) bases.add(b)
  let known = false
  for (const b of bases) {
    if ((await git(wt, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`])).code !== 0) continue
    known = true
    // 0 = HEAD is an ancestor of the base: all of its work is in it. 1 = it is not.
    const r = await git(wt, ['merge-base', '--is-ancestor', 'HEAD', b])
    if (r.code === 0) return true
    // Landed by a rebase or cherry-pick: every commit has an equivalent in the base ("-" lines).
    const ch = await git(wt, ['cherry', b, 'HEAD'])
    const lines = ch.out.split('\n').filter(Boolean)
    if (ch.code === 0 && lines.length > 0 && lines.every((l) => l.startsWith('-'))) return true
  }
  return known ? false : null
}

/** Is a folder (or anything in it) the working folder of a process? */
function inUse(folder: string, cwds: string[] | null): boolean | null {
  if (cwds === null) return null
  const f = folder.endsWith(sep) ? folder.slice(0, -1) : folder
  return cwds.some((c) => c === f || c.startsWith(f + sep))
}

/** Every project folder known to the app, resolved, so none of them is ever taken for a worktree. */
export function projectPaths(db: Db): string[] {
  const rows = db.prepare('SELECT path FROM workspaces').all() as { path: string | null }[]
  const out = new Set<string>()
  for (const r of rows) {
    if (!r.path) continue
    out.add(resolve(r.path))
    const rp = real(r.path)
    if (rp) out.add(rp)
  }
  return [...out]
}

/** What is known about one candidate's folder, read now. */
export async function readFacts(
  c: Candidate,
  ctx: {
    projects: string[]
    cwds: string[] | null
    stays: Set<string>
    isRunning: (chatId: string) => boolean
  }
): Promise<WorktreeFacts> {
  const path = c.cwd?.trim() ? resolve(c.cwd.trim()) : null
  const agentRunning = ctx.isRunning(c.chatId)
  if (path === null) {
    return {
      path: null,
      resolved: null,
      exists: false,
      isLink: false,
      inWorktreesDir: false,
      belongsToProject: false,
      isProjectFolder: false,
      running: agentRunning,
      dirty: false,
      merged: null,
      sharedWithOther: false
    }
  }
  let isLink = false
  let exists = false
  try {
    isLink = lstatSync(path).isSymbolicLink()
    exists = true
  } catch {
    exists = false
  }
  const resolved = exists ? real(path) : null
  const here = resolved ?? path
  // The project's folder, a folder holding a project, or one inside which a project sits.
  const isProjectFolder = ctx.projects.some(
    (p) => p === path || p === here || p.startsWith(here + sep) || p.startsWith(path + sep)
  )
  const parent = dirname(path)
  const inWorktreesDir = basename(parent) === '.worktrees'
  const projectReal = real(c.projectPath) ?? resolve(c.projectPath)
  const parentReal = real(parent)
  const belongsToProject =
    inWorktreesDir && parentReal !== null && dirname(parentReal) === projectReal
  const sharedWithOther = ctx.stays.has(path) || (resolved !== null && ctx.stays.has(resolved))
  const base: WorktreeFacts = {
    path,
    resolved,
    exists,
    isLink,
    inWorktreesDir,
    belongsToProject,
    isProjectFolder,
    running: agentRunning ? true : null,
    dirty: null,
    merged: null,
    sharedWithOther
  }
  // Nothing to read in a folder that is not ours to touch or is not there: the verdict refuses or
  // has nothing to remove without it, and git would only be pointed at someone else's folder.
  if (!exists || isLink || isProjectFolder || !inWorktreesDir || !belongsToProject) return base
  base.running = agentRunning ? true : inUse(resolved ?? path, ctx.cwds)
  if (isRepoSet(path)) {
    const members = setMembers(path)
    const dirty = await Promise.all(members.map((m) => isDirty(m.path)))
    const merged = await Promise.all(members.map((m) => isMerged(m.path)))
    // A real .superagent beside the repos is moved to the project, not lost: it does not count.
    const loose = looseEntries(path).filter((n) => n !== '.superagent')
    base.dirty = dirty.includes(null) ? null : dirty.some(Boolean) || loose.length > 0
    base.merged = merged.includes(null) ? null : merged.every(Boolean)
  } else {
    base.dirty = await isDirty(path)
    base.merged = await isMerged(path)
  }
  return base
}

// --- Candidates -------------------------------------------------------------------------------

interface Row {
  id: string
  workspaceId: string
  title: string | null
  ticketNumber: number | null
  conductorSummary: string | null
  conductorClosedAt: number | null
  updatedAt: number
  cwd: string | null
  pinned: number | null
  name: string
  path: string
  conductorChatId: string
}

/**
 * Agents that are closed, or Done (idle, reported back) and not touched since: older than `days`.
 * Not Main, not pinned, not in `exempt` (the person chose Keep).
 */
export function candidates(
  db: Db,
  days: number,
  now: number,
  isRunning: (chatId: string) => boolean,
  exempt: ReadonlySet<string> = new Set()
): Candidate[] {
  if (days <= 0) return []
  const rows = db
    .prepare(
      `SELECT c.id, c.workspaceId, c.title, c.ticketNumber, c.conductorSummary, c.conductorClosedAt,
              c.updatedAt, c.cwd, c.pinned, w.name, w.path, w.conductorChatId
       FROM chats c JOIN workspaces w ON w.id = c.workspaceId
       WHERE c.conductorParentId IS NOT NULL AND c.conductorParentId = w.conductorChatId
         AND c.id <> w.conductorChatId`
    )
    .all() as Row[]
  const out: Candidate[] = []
  for (const r of rows) {
    if (exempt.has(r.id) || r.pinned) continue
    const closed = r.conductorClosedAt != null
    const done = !closed && !!r.conductorSummary?.trim() && !isRunning(r.id)
    if (!closed && !done) continue
    if (!isDue(clockStart({ closedAt: r.conductorClosedAt, updatedAt: r.updatedAt }), days, now))
      continue
    out.push({
      chatId: r.id,
      workspaceId: r.workspaceId,
      project: r.name,
      projectPath: r.path,
      mainChatId: r.conductorChatId,
      title: r.title ?? '',
      ticket: r.ticketNumber,
      summary: r.conductorSummary ?? '',
      closedAt: r.conductorClosedAt,
      updatedAt: r.updatedAt,
      cwd: r.cwd,
      state: closed ? 'closed' : 'done'
    })
  }
  return out
}

/** Chats that are NOT going and use the same folder as one of the candidates. */
function stayingCwds(db: Db, goingIds: Set<string>): Set<string> {
  const rows = db
    .prepare("SELECT id, cwd FROM chats WHERE cwd IS NOT NULL AND cwd <> ''")
    .all() as {
    id: string
    cwd: string
  }[]
  const out = new Set<string>()
  for (const r of rows) {
    if (goingIds.has(r.id)) continue
    out.add(resolve(r.cwd))
    const rp = real(r.cwd)
    if (rp) out.add(rp)
  }
  return out
}

async function judge(
  db: Db,
  list: Candidate[],
  deps: Deps
): Promise<{ c: Candidate; verdict: Verdict }[]> {
  if (!list.length) return []
  // Sandbox: anything outside it is refused here, before lsof, git or a size.
  const outside = list.filter((c) => !allowed(c, deps))
  list = list.filter((c) => allowed(c, deps))
  const refused = outside.map((c) => ({
    c,
    verdict: { safe: false, reason: 'outside-worktrees' } as Verdict
  }))
  if (!list.length) return refused
  const projects = projectPaths(db)
  // One look at every process's folder (lsof), only when some folder is there to judge.
  const cwds = list.some((c) => c.cwd && existsSync(c.cwd)) ? await deps.cwdsInUse() : []
  const stays = stayingCwds(db, new Set(list.map((c) => c.chatId)))
  const out: { c: Candidate; verdict: Verdict }[] = []
  for (const c of list) {
    const facts = await readFacts(c, { projects, cwds, stays, isRunning: deps.isRunning })
    let verdict = judgeWorktree(facts)
    // A Done agent is only cleaned when its work is known to be merged: no folder to check, no go.
    // (Its folder already went in the fast layer, which only removes merged work: that is known.)
    if (c.state === 'done' && verdict.safe && !verdict.remove && !deps.wasCleaned?.(c.chatId))
      verdict = { safe: false, reason: 'unknown' }
    out.push({ c, verdict })
  }
  return [...refused, ...out]
}

/** What a run would do now (nothing is changed). Due agents only, with the disk each takes. */
export async function planCleanup(
  db: Db,
  days: number,
  deps: Deps,
  exempt: ReadonlySet<string> = new Set()
): Promise<PlanItem[]> {
  const now = deps.now()
  const list = candidates(db, days, now, deps.isRunning, exempt)
  const judged = await judge(db, list, deps)
  const items: PlanItem[] = []
  for (const { c, verdict } of judged) {
    // A Done agent that cannot be cleaned is simply not due: only closed ones are "kept".
    if (c.state === 'done' && !verdict.safe) continue
    const bytes = c.cwd && existsSync(c.cwd) ? await deps.sizeOf(c.cwd) : 0
    items.push({
      chatId: c.chatId,
      workspaceId: c.workspaceId,
      project: c.project,
      title: c.title,
      ticket: c.ticket,
      state: c.state,
      idleDays: Math.floor((now - clockStart(c)) / 86_400_000),
      bytes,
      verdict
    })
  }
  return items
}

// --- Acting -----------------------------------------------------------------------------------

export interface RunResult {
  days: number
  removed: { chatId: string; workspaceId: string; title: string; bytes: number }[]
  kept: { chatId: string; workspaceId: string; title: string; reason: RefuseReason }[]
  freed: number
}

const sessionKey = (chatId: string): string => `session ${chatId.slice(0, 8)}`

/** One line in the Conductor's memory about an agent that is going, before its record goes. */
function writeHistory(db: Db, c: Candidate, merged: boolean | null, now: number): void {
  const prev = recall(db, c.workspaceId, { kind: 'history', limit: 1000 }).find(
    (r) => r.key === sessionKey(c.chatId)
  )
  const line = historyLine({
    title: c.title,
    key: trackerKey(c.title),
    ticket: c.ticket,
    summary: c.summary,
    closedAt: c.closedAt,
    merged,
    removedAt: now
  })
  // The earlier record (task, branch, files) stays above the new line.
  const earlier = prev?.text
    ?.split('\n')
    .filter((l) => !l.startsWith('Cleaned-up agent:'))
    .join('\n')
  remember(
    db,
    c.workspaceId,
    sessionKey(c.chatId),
    'history',
    earlier ? `${earlier}\n${line}` : line,
    now
  )
}

/**
 * Do it, for the chats asked for. Each one is judged again right before anything is touched, so a
 * plan that was shown earlier never authorises more than is safe now. Returns what went and what
 * was kept (and why).
 */
export async function applyCleanup(
  db: Db,
  days: number,
  deps: Deps,
  only: string[] | null,
  exempt: ReadonlySet<string> = new Set()
): Promise<RunResult> {
  const now = deps.now()
  let list = candidates(db, days, now, deps.isRunning, exempt)
  if (only) list = list.filter((c) => only.includes(c.chatId))
  const result: RunResult = { days, removed: [], kept: [], freed: 0 }
  for (const c of list) {
    // One at a time, so the app never waits on a long run.
    const [{ verdict }] = await judge(db, [c], deps)
    if (!verdict.safe) {
      if (c.state === 'closed')
        result.kept.push({
          chatId: c.chatId,
          workspaceId: c.workspaceId,
          title: c.title,
          reason: verdict.reason
        })
      continue
    }
    let bytes = 0
    if (verdict.remove && c.cwd) {
      bytes = await deps.sizeOf(c.cwd)
      const rescue = rescueSuperagent(c.cwd, c.projectPath)
      if (!rescue.ok) {
        result.kept.push({
          chatId: c.chatId,
          workspaceId: c.workspaceId,
          title: c.title,
          reason: 'failed'
        })
        continue
      }
      writeHistory(db, c, true, now)
      const ok = await deps.removeCopy(c.projectPath, c.cwd)
      if (!ok || existsSync(c.cwd)) {
        result.kept.push({
          chatId: c.chatId,
          workspaceId: c.workspaceId,
          title: c.title,
          reason: 'failed'
        })
        continue
      }
      deps.forgetGit?.(c.cwd)
    } else {
      writeHistory(db, c, null, now)
    }
    deps.deleteChat(c.chatId)
    result.removed.push({
      chatId: c.chatId,
      workspaceId: c.workspaceId,
      title: c.title,
      bytes
    })
    result.freed += bytes
  }
  return result
}

/**
 * The person's own "Discard" on an agent that was kept: its folder and record go even with
 * unmerged or uncommitted work (they said so). Still never the project's own folder, a link, a
 * folder outside a `.worktrees` of its own project, or one a process is using.
 */
export async function discardAgent(
  db: Db,
  chatId: string,
  deps: Deps
): Promise<{ ok: boolean; reason?: RefuseReason }> {
  const all = candidates(db, 1, Number.MAX_SAFE_INTEGER, () => false)
  const c = all.find((x) => x.chatId === chatId)
  if (!c) return { ok: false, reason: 'unknown' }
  if (!allowed(c, deps)) return { ok: false, reason: 'outside-worktrees' }
  const facts = await readFacts(c, {
    projects: projectPaths(db),
    cwds: await deps.cwdsInUse(),
    stays: new Set(),
    isRunning: deps.isRunning
  })
  // Judge as if the work were safe: only the folder rules can still refuse.
  const v = judgeWorktree({ ...facts, dirty: false, merged: true, sharedWithOther: false })
  if (!v.safe) return { ok: false, reason: v.reason }
  const now = deps.now()
  if (v.remove && c.cwd) {
    if (!rescueSuperagent(c.cwd, c.projectPath).ok) return { ok: false, reason: 'failed' }
    writeHistory(db, c, facts.merged, now)
    const ok = await deps.removeCopy(c.projectPath, c.cwd)
    if (!ok || existsSync(c.cwd)) return { ok: false, reason: 'failed' }
    deps.forgetGit?.(c.cwd)
  } else writeHistory(db, c, null, now)
  deps.deleteChat(c.chatId)
  return { ok: true }
}

// --- Deleting several at once ------------------------------------------------------------------

interface BulkCandidate extends Candidate {
  pinned: boolean
}

/** Every numbered agent of a project, whatever its state (Main never). */
function bulkCandidates(db: Db, workspaceId: string): BulkCandidate[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.workspaceId, c.title, c.ticketNumber, c.conductorSummary, c.conductorClosedAt,
              c.updatedAt, c.cwd, c.pinned, w.name, w.path, w.conductorChatId
       FROM chats c JOIN workspaces w ON w.id = c.workspaceId
       WHERE c.workspaceId = ? AND c.conductorParentId IS NOT NULL
         AND c.conductorParentId = w.conductorChatId AND c.id <> w.conductorChatId`
    )
    .all(workspaceId) as Row[]
  return rows.map((r) => ({
    chatId: r.id,
    workspaceId: r.workspaceId,
    project: r.name,
    projectPath: r.path,
    mainChatId: r.conductorChatId,
    title: r.title ?? '',
    ticket: r.ticketNumber,
    summary: r.conductorSummary ?? '',
    closedAt: r.conductorClosedAt,
    updatedAt: r.updatedAt,
    cwd: r.cwd,
    state: r.conductorClosedAt != null ? ('closed' as const) : ('done' as const),
    pinned: !!r.pinned
  }))
}

const hasFolder = (c: Candidate): boolean => !!c.cwd?.trim() && existsSync(c.cwd.trim())

interface BulkLook {
  verdict: Verdict
  /** The facts the verdict came from; null when no folder was read. */
  facts: WorktreeFacts | null
}

/** One look at the machine for a batch: every process's folder, once, and only if some folder is there. */
async function bulkContext(
  db: Db,
  list: Candidate[],
  deps: Deps
): Promise<{ projects: string[]; cwds: string[] | null; stays: Set<string> }> {
  return {
    projects: projectPaths(db),
    cwds: list.some(hasFolder) ? await deps.cwdsInUse() : [],
    stays: stayingCwds(db, new Set(list.map((c) => c.chatId)))
  }
}

async function lookBulk(
  c: Candidate,
  ctx: { projects: string[]; cwds: string[] | null; stays: Set<string> },
  deps: Deps
): Promise<BulkLook> {
  // Running beats everything, a folder or not.
  if (deps.isRunning(c.chatId)) return { verdict: { safe: false, reason: 'running' }, facts: null }
  // Nothing on disk to lose.
  if (!hasFolder(c)) return { verdict: { safe: true, remove: false }, facts: null }
  if (!allowed(c, deps))
    return { verdict: { safe: false, reason: 'outside-worktrees' }, facts: null }
  const facts = await readFacts(c, { ...ctx, isRunning: deps.isRunning })
  return { verdict: judgeWorktree(facts), facts }
}

/**
 * What deleting these agents would do now (nothing is changed): the agents a filter names, each as
 * go / needs a tick / refused, and the numbers asked for that do not exist.
 */
export async function planBulk(
  db: Db,
  workspaceId: string,
  filter: BulkFilter,
  deps: Deps,
  exempt: ReadonlySet<string> = new Set()
): Promise<BulkPlan> {
  const all = bulkCandidates(db, workspaceId)
  const rows = all.map((c) => ({ ...c, running: deps.isRunning(c.chatId) }))
  // The bulk filters never take a pinned chat; naming one by its number does.
  const pool = filter.kind === 'numbers' ? rows : rows.filter((r) => !r.pinned)
  const { picked, missing } = selectRows(pool, filter, exempt)
  const ctx = await bulkContext(db, picked, deps)
  const items: BulkItem[] = []
  for (const c of picked) {
    const { verdict } = await lookBulk(c, ctx, deps)
    items.push({
      chatId: c.chatId,
      workspaceId: c.workspaceId,
      ticket: c.ticket,
      title: c.title,
      closedAt: c.closedAt,
      outcome: outcomeOf(verdict),
      reason: verdict.safe ? undefined : verdict.reason,
      flag: verdict.safe ? undefined : flagWords(verdict.reason),
      hasFolder: hasFolder(c)
    })
  }
  // The ones to delete safely first, then the ones that ask for a tick, then the refused.
  const order = { go: 0, tick: 1, refuse: 2 } as const
  items.sort((a, b) => order[a.outcome] - order[b.outcome] || (b.closedAt ?? 0) - (a.closedAt ?? 0))
  return { items, missing }
}

export interface BulkResult {
  removed: { chatId: string; workspaceId: string; title: string }[]
  kept: { chatId: string; workspaceId: string; title: string; reason: RefuseReason }[]
}

/** Folder, branch and a rescued .superagent go; then the history line. false: nothing was removed. */
async function removeFolderOf(
  db: Db,
  c: Candidate,
  merged: boolean | null,
  deps: Deps,
  now: number
): Promise<boolean> {
  if (!c.cwd) return false
  if (!rescueSuperagent(c.cwd, c.projectPath).ok) return false
  writeHistory(db, c, merged, now)
  const ok = await deps.removeCopy(c.projectPath, c.cwd)
  if (!ok || existsSync(c.cwd)) return false
  deps.forgetGit?.(c.cwd)
  return true
}

/**
 * Do it, for the chats the person confirmed. Judged again right before each one, so a plan shown
 * earlier never authorises more than is safe now: a running agent is never deleted, and an agent
 * whose work is not safe goes only when its id is in `force` (the person ticked it).
 * A forced agent still keeps the folder rules: its folder goes only when it is a copy of its own
 * project's, not a link, not in use; otherwise only the chat goes and the folder stays.
 */
export async function applyBulk(
  db: Db,
  workspaceId: string,
  ids: string[],
  force: ReadonlySet<string>,
  deps: Deps
): Promise<BulkResult> {
  const now = deps.now()
  const want = new Set(ids)
  const list = bulkCandidates(db, workspaceId).filter((c) => want.has(c.chatId))
  const out: BulkResult = { removed: [], kept: [] }
  const ctx = await bulkContext(db, list, deps)
  const keep = (c: Candidate, reason: RefuseReason): void => {
    out.kept.push({ chatId: c.chatId, workspaceId: c.workspaceId, title: c.title, reason })
  }
  for (const c of list) {
    const { verdict, facts } = await lookBulk(c, ctx, deps)
    if (!verdict.safe && verdict.reason === 'running') {
      keep(c, 'running')
      continue
    }
    let folder = false
    if (verdict.safe) folder = verdict.remove
    else {
      if (!force.has(c.chatId)) {
        keep(c, verdict.reason)
        continue
      }
      // The person's own tick: judged as if the work were safe, so only the folder rules can still refuse.
      const v = facts
        ? judgeWorktree({ ...facts, dirty: false, merged: true, sharedWithOther: false })
        : verdict
      if (v.safe) folder = v.remove
      else if (['project-folder', 'outside-worktrees', 'link'].includes(v.reason)) folder = false
      else {
        keep(c, v.reason)
        continue
      }
    }
    if (folder) {
      if (!(await removeFolderOf(db, c, verdict.safe ? true : (facts?.merged ?? null), deps, now))) {
        keep(c, 'failed')
        continue
      }
    } else writeHistory(db, c, null, now)
    deps.deleteChat(c.chatId)
    out.removed.push({ chatId: c.chatId, workspaceId: c.workspaceId, title: c.title })
  }
  return out
}

// --- Never lose a .superagent ------------------------------------------------------------------

/**
 * A `.superagent` folder in an agent's copy can hold the person's mockups, research and exports.
 * Before the copy goes, move every real one (at the copy's top, and at the top of each repo in a
 * copy of several) into the project: `<project>/.superagent/from-agents/<copy>/…`. Links are left
 * (they point at the project's own). Returns where it went, or ok:false when a move failed, in
 * which case nothing may be removed.
 */
export function rescueSuperagent(
  wt: string,
  projectPath: string
): { ok: boolean; moved: string | null } {
  const found: { from: string; label: string }[] = []
  const look = (dir: string, label: string): void => {
    const p = join(dir, '.superagent')
    try {
      const st = lstatSync(p)
      if (st.isSymbolicLink() || !st.isDirectory()) return
      if (readdirSync(p).filter((n) => n !== '.DS_Store').length === 0) return
      found.push({ from: p, label })
    } catch {
      // none
    }
  }
  look(wt, '')
  if (isRepoSet(wt)) for (const m of setMembers(wt)) look(m.path, m.name)
  if (!found.length) return { ok: true, moved: null }
  const holder = join(projectPath, '.superagent', 'from-agents')
  try {
    mkdirSync(holder, { recursive: true })
    keepOutOfGit(projectPath)
    let dest = join(holder, basename(wt))
    for (let i = 2; existsSync(dest); i++) dest = join(holder, `${basename(wt)}-${i}`)
    mkdirSync(dest)
    for (const f of found) renameSync(f.from, f.label ? join(dest, f.label) : join(dest, 'files'))
    return { ok: true, moved: dest }
  } catch (e) {
    console.error('[conductor-cleanup] could not move .superagent out of', wt, e)
    return { ok: false, moved: null }
  }
}

/** The project's `.superagent` stays out of git, the way the app's own folders do. */
function keepOutOfGit(projectPath: string): void {
  try {
    const exclude = join(projectPath, '.git', 'info', 'exclude')
    if (!existsSync(exclude)) return
    const cur = readFileSync(exclude, 'utf8')
    if (!/^\/?\.superagent\/?$/m.test(cur))
      appendFileSync(exclude, `${cur.endsWith('\n') ? '' : '\n'}.superagent/\n`)
  } catch {
    // best effort
  }
}

// --- The fast layer: a finished agent's folder, soon after it is done -------------------------

export interface FolderItem {
  chatId: string
  workspaceId: string
  project: string
  title: string
  ticket: number | null
  state: 'closed' | 'done'
  cwd: string
  bytes: number
  verdict: Verdict
}

export interface FolderRunResult {
  cleaned: {
    chatId: string
    workspaceId: string
    title: string
    ticket?: number | null
    bytes: number
    rescued: string | null
  }[]
  kept: { chatId: string; workspaceId: string; title: string; reason: RefuseReason }[]
  freed: number
}

interface FolderRow {
  id: string
  workspaceId: string
  title: string | null
  ticketNumber: number | null
  conductorSummary: string | null
  conductorClosedAt: number | null
  updatedAt: number
  cwd: string
  name: string
  path: string
  conductorChatId: string
}

/**
 * Finished agents that still have a folder: closed ones, and (only for the person's Clean up now,
 * `graceMs` null) Done ones (idle, reported back, not running): a scheduled run leaves an open Done
 * agent its warm folder for its next message (`folderTakes`). With `graceMs` (not null) only those
 * that waited long enough.
 */
export function folderCandidates(
  db: Db,
  graceMs: number | null,
  now: number,
  isRunning: (chatId: string) => boolean,
  exempt: ReadonlySet<string> = new Set()
): Candidate[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.workspaceId, c.title, c.ticketNumber, c.conductorSummary, c.conductorClosedAt,
              c.updatedAt, c.cwd, w.name, w.path, w.conductorChatId
       FROM chats c JOIN workspaces w ON w.id = c.workspaceId
       WHERE c.conductorParentId IS NOT NULL AND c.conductorParentId = w.conductorChatId
         AND c.id <> w.conductorChatId AND c.cwd IS NOT NULL AND c.cwd <> ''`
    )
    .all() as FolderRow[]
  const out: Candidate[] = []
  for (const r of rows) {
    if (exempt.has(r.id)) continue
    const closed = r.conductorClosedAt != null
    const done = !closed && !!r.conductorSummary?.trim() && !isRunning(r.id)
    if (!closed && !done) continue
    const c: Candidate = {
      chatId: r.id,
      workspaceId: r.workspaceId,
      project: r.name,
      projectPath: r.path,
      mainChatId: r.conductorChatId,
      title: r.title ?? '',
      ticket: r.ticketNumber,
      summary: r.conductorSummary ?? '',
      closedAt: r.conductorClosedAt,
      updatedAt: r.updatedAt,
      cwd: r.cwd,
      state: closed ? 'closed' : 'done'
    }
    // An open Done agent keeps its warm folder; only the person's Clean up now (graceMs null) takes it.
    if (!folderTakes(c.state, graceMs == null)) continue
    if (graceMs != null && !folderDue(c, graceMs, now)) continue
    out.push(c)
  }
  return out
}

/** Every Conductor agent's folder that is there now, for the "Folders" line (no git). */
export function agentFolders(db: Db): { chatId: string; workspaceId: string; cwd: string }[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.workspaceId, c.cwd FROM chats c JOIN workspaces w ON w.id = c.workspaceId
       WHERE c.conductorParentId IS NOT NULL AND c.conductorParentId = w.conductorChatId
         AND c.cwd IS NOT NULL AND c.cwd LIKE '%/.worktrees/%'`
    )
    .all() as { id: string; workspaceId: string; cwd: string }[]
  return rows
    .filter((r) => existsSync(r.cwd))
    .map((r) => ({ chatId: r.id, workspaceId: r.workspaceId, cwd: r.cwd }))
}

/** What the fast layer would do (nothing is changed): each finished agent's folder, safe or why not. */
export async function planFolders(
  db: Db,
  graceMs: number | null,
  deps: Deps,
  exempt: ReadonlySet<string> = new Set()
): Promise<FolderItem[]> {
  const list = folderCandidates(db, graceMs, deps.now(), deps.isRunning, exempt)
  const judged = await judge(db, list, deps)
  const out: FolderItem[] = []
  for (const { c, verdict } of judged) {
    out.push({
      chatId: c.chatId,
      workspaceId: c.workspaceId,
      project: c.project,
      title: c.title,
      ticket: c.ticket,
      state: c.state,
      cwd: c.cwd!,
      bytes: existsSync(c.cwd!) ? await deps.sizeOf(c.cwd!) : 0,
      verdict
    })
  }
  return out
}

const branchOf = async (wt: string): Promise<string | null> => {
  const target = isRepoSet(wt) ? setMembers(wt)[0]?.path : wt
  if (!target) return null
  const r = await git(target, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return r.code === 0 && r.out.trim() !== 'HEAD' ? r.out.trim() : null
}

/** Note on the agent's own memory record that its folder went, so it is clear later. */
function noteFolderGone(
  db: Db,
  c: Candidate,
  branch: string | null,
  rescued: string | null,
  now: number
): void {
  const key = sessionKey(c.chatId)
  const prev = recall(db, c.workspaceId, { kind: 'history', limit: 1000 }).find(
    (r) => r.key === key
  )
  const day = new Date(now).toISOString().slice(0, 10)
  const line =
    `Folder cleaned up ${day}${branch ? ` (branch ${branch}, its work was merged)` : ''}; ` +
    `its next message gets a fresh folder from main.${rescued ? ` Its .superagent files were moved to ${rescued}.` : ''}`
  const earlier = (prev?.text ?? `Title: ${c.title}`)
    .split('\n')
    .filter((l) => !l.startsWith('Folder cleaned up'))
    .join('\n')
  remember(db, c.workspaceId, key, 'history', `${earlier}\n${line}`, now)
}

/**
 * Take the folders of finished agents that are safe: the worktree and its branch go (through
 * chat-copy's guarded removal), the agent stays: chat, summary, ticket. Its cwd is cleared so the
 * next message cuts a fresh folder from main. Each is judged again right before it is touched.
 */
export async function applyFolderCleanup(
  db: Db,
  graceMs: number | null,
  deps: Deps,
  only: string[] | null,
  exempt: ReadonlySet<string> = new Set()
): Promise<FolderRunResult> {
  let list = folderCandidates(db, graceMs, deps.now(), deps.isRunning, exempt)
  if (only) list = list.filter((c) => only.includes(c.chatId))
  const result: FolderRunResult = { cleaned: [], kept: [], freed: 0 }
  for (const c of list) {
    const [{ verdict }] = await judge(db, [c], deps)
    const keep = (reason: RefuseReason): void =>
      void result.kept.push({
        chatId: c.chatId,
        workspaceId: c.workspaceId,
        title: c.title,
        reason
      })
    if (!verdict.safe) {
      keep(verdict.reason)
      continue
    }
    let bytes = 0
    let branch: string | null = null
    let rescued: string | null = null
    if (verdict.remove && c.cwd) {
      bytes = await deps.sizeOf(c.cwd)
      branch = await branchOf(c.cwd)
      const r = rescueSuperagent(c.cwd, c.projectPath)
      if (!r.ok) {
        keep('failed')
        continue
      }
      rescued = r.moved
      const ok = await deps.removeCopy(c.projectPath, c.cwd)
      if (!ok || existsSync(c.cwd)) {
        keep('failed')
        continue
      }
      deps.forgetGit?.(c.cwd)
    }
    // The agent stays; only where it worked is gone. A gone folder (removed by hand) is the same.
    db.prepare('UPDATE chats SET cwd = NULL WHERE id = ?').run(c.chatId)
    noteFolderGone(db, c, branch, rescued, deps.now())
    deps.detached?.(c.chatId, { branch, rescued })
    result.cleaned.push({
      chatId: c.chatId,
      workspaceId: c.workspaceId,
      title: c.title,
      ticket: (c as { ticketNumber?: number | null }).ticketNumber ?? null,
      bytes,
      rescued
    })
    result.freed += bytes
  }
  return result
}

/** The line a run leaves in a project's Conductor chat. */
export function lineFor(r: RunResult, workspaceId: string): string | null {
  const removed = r.removed.filter((x) => x.workspaceId === workspaceId)
  const kept = r.kept.filter((x) => x.workspaceId === workspaceId)
  if (!removed.length && !kept.length) return null
  if (!removed.length) return null
  return summaryLine({
    removed: removed.length,
    days: r.days,
    freed: removed.reduce((n, x) => n + x.bytes, 0),
    kept: kept.map((k) => k.reason)
  })
}

// --- The schedule -----------------------------------------------------------------------------

/**
 * Run `fn` once after `first` ms and then every `every` ms, never two at once, and never
 * letting a failed run stop the schedule. Returns a stop function. Uses the global timers, so a
 * test drives it with fake timers.
 */
export function startSchedule(
  fn: () => Promise<unknown>,
  opts: { first: number; every: number }
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let busy = false
  let stopped = false
  const tick = async (): Promise<void> => {
    if (!busy) {
      busy = true
      try {
        await fn()
      } catch (e) {
        console.error('[conductor-cleanup] run failed', e)
      } finally {
        busy = false
      }
    }
    if (stopped) return
    timer = setTimeout(() => void tick(), opts.every)
    timer.unref?.()
  }
  timer = setTimeout(() => void tick(), opts.first)
  timer.unref?.()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}
