import type Database from 'better-sqlite3'
import { execGit } from './git-read'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'fs'
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'path'
import { hasLostRepos, isRepoSet, looseEntries, readSetMembers, reposBeside, setMembers } from './repo-set'
import { unreadKey } from '../shared/close-guard'
import { checkoutDirt, claudeEditedPaths } from './shared-folder'
import { trackChild } from './cleanup-children'
import { folderUse } from './folder-use'
import type { FolderUse } from '../shared/folder-stays'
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
  isRebuildable,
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
  sharedEditsOf,
  type BulkFilter,
  type BulkItem,
  type BulkPlan,
  type DirtyFile,
  type EditedPaths,
  type FolderStays,
  type SharedSnapshot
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
  /**
   * `keepBranch`: only the folder goes (`git worktree remove`), the branch and its commits stay.
   * `leaving`: the agent it goes with; any other chat in the folder keeps it (folder-use.ts).
   */
  removeCopy: (
    projectPath: string,
    wtPath: string,
    opts?: { keepBranch?: boolean; leaving?: readonly string[] }
  ) => Promise<boolean>
  deleteChat: (chatId: string) => void
  /** After a folder went: forget what is cached about it. */
  forgetGit?: (cwd: string) => void
  /**
   * Saves what a closed agent's folder still holds to a rescue branch (and settings copies) so the
   * folder can go with it. false: it could not be saved, so nothing is removed now (retried later).
   */
  rescue?: (c: Candidate) => Promise<boolean>
  /** The fast layer took this agent's folder (its work was merged then). */
  wasCleaned?: (chatId: string) => boolean
  /** The fast layer took the folder: the next message must cut a fresh one. */
  detached?: (chatId: string, info: { branch: string | null; rescued: string | null }) => void
  /**
   * Set in the cleanup's own e2e (sandbox): only an agent whose folder and project pass it is even
   * looked at; any other is refused before git runs or anything is measured.
   */
  allowPath?: (path: string) => boolean
  /**
   * The absolute paths the agent's Edit / Write calls named (Claude Code's session log); null when
   * unknown. Default: read from ~/.claude/projects.
   */
  editedPaths?: (c: Candidate & { sessionId: string | null }) => Promise<string[] | null>
}

/** The sandbox guard: every path the agent names must pass. */
export const allowed = (c: { cwd: string | null; projectPath: string }, deps: Deps): boolean =>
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
      execGit(
        'git',
        ['-C', cwd, ...args],
        {
          timeout: GIT_TIMEOUT,
          maxBuffer: 8 * 1024 * 1024,
          // Reading only: `git status` must not rewrite the index of a folder that is not ours.
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
        },
        (err, out) => {
          const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
          res({ code, out: out ?? '' })
        }
      )
    )
  )
}

export const real = (p: string): string | null => {
  try {
    // Windows: the native call expands 8.3 short names (RUNNER~1) the way git prints them.
    return process.platform === 'win32' ? realpathSync.native(p) : realpathSync(p)
  } catch {
    return null
  }
}

/** The base ref a worktree was cut from, when Superagent noted it (read from the git dir). */
export async function recordedBase(wt: string): Promise<string | null> {
  const r = await git(wt, ['rev-parse', '--git-dir'])
  if (r.code !== 0) return null
  try {
    const dir = r.out.trim()
    const marker = join(isAbsolute(dir) ? dir : join(wt, dir), 'superagent-base')
    return existsSync(marker) ? readFileSync(marker, 'utf8').trim() || null : null
  } catch {
    return null
  }
}

/** Dirty: anything uncommitted or untracked. null when git cannot say (or it is no worktree of its own). */
export async function isDirty(wt: string): Promise<boolean | null> {
  const files = await unsavedFiles(wt)
  return files === null ? null : files.length > 0
}

/**
 * What would be lost with this worktree: uncommitted and untracked paths, and ignored ones that are
 * not rebuildable (relative to it). Empty when nothing; null when git cannot say (or it is no
 * worktree of its own).
 */
export async function unsavedFiles(wt: string): Promise<string[] | null> {
  // git looks upward: a plain folder inside the project would otherwise be judged by the PROJECT's state.
  const top = await git(wt, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || real(top.out.trim()) !== real(wt)) return null
  const r = await git(wt, ['status', '--porcelain'])
  if (r.code !== 0) return null
  const changed = r.out
    .split('\n')
    .filter((l) => l.length > 3)
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop() as string)
  if (changed.length > 0) return changed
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
  if (!left.length) return []
  // What the repo's own .gitignore says each is ("# compiled by build.sh"): made things may go.
  const own = await undocumented(wt, left)
  // Settled before its agent closed (close-guard-core.ts): a copy is in the project, or it is the
  // same as the project's. Only while it is unchanged since; any change makes it unsaved again.
  const saved = await savedMarker(wt)
  return saved ? own.filter((p) => !stillSaved(wt, p, saved)) : own
}

// --- Ignored files already saved before a close ---------------------------------------------

/** What a file or folder looks like now: count, bytes and newest change (bounded walk). */
export function fingerprint(path: string): string | null {
  let n = 0
  let bytes = 0
  let newest = 0
  const walk = (p: string): boolean => {
    let st
    try {
      st = lstatSync(p)
    } catch {
      return false
    }
    if (++n > 5_000) return false
    bytes += st.size
    newest = Math.max(newest, Math.floor(st.mtimeMs))
    if (st.isDirectory()) {
      for (const e of readdirSync(p)) if (!walk(join(p, e))) return false
    }
    return true
  }
  return walk(path) ? `${n}:${bytes}:${newest}` : null
}

async function markerPath(wt: string): Promise<string | null> {
  const r = await git(wt, ['rev-parse', '--git-dir'])
  if (r.code !== 0) return null
  const dir = r.out.trim()
  return join(isAbsolute(dir) ? dir : join(wt, dir), 'superagent-saved.json')
}

/** The ignored paths saved before a close, with how they looked then; null when none. */
export async function savedMarker(wt: string): Promise<Record<string, string> | null> {
  const f = await markerPath(wt)
  if (!f || !existsSync(f)) return null
  try {
    const v = JSON.parse(readFileSync(f, 'utf8')) as Record<string, string>
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

/** Notes that these ignored paths are saved (as they look now). */
export async function writeSavedMarker(wt: string, rels: string[]): Promise<boolean> {
  const f = await markerPath(wt)
  if (!f) return false
  const cur = (await savedMarker(wt)) ?? {}
  for (const rel of rels) {
    const fp = fingerprint(join(wt, rel.replace(/\/+$/, '')))
    if (fp) cur[rel.replace(/\/+$/, '')] = fp
  }
  try {
    writeFileSync(f, JSON.stringify(cur, null, 1))
    return true
  } catch {
    return false
  }
}

const stillSaved = (wt: string, rel: string, saved: Record<string, string>): boolean => {
  const key = rel.replace(/\/+$/, '')
  return !!saved[key] && fingerprint(join(wt, key)) === saved[key]
}

/**
 * Loose things at the top of a copy of several repos that would be lost with it. Not: links, the
 * `.superagent` (moved, not lost), rebuildable output (`test-results`), and empty files or folders
 * (a 0-byte `cove.db` a tool touched by mistake holds nothing).
 */
export function looseUnsaved(setPath: string): string[] {
  return looseEntries(setPath).filter((n) => {
    if (n === '.superagent' || isRebuildable(n)) return false
    try {
      const p = join(setPath, n)
      const st = lstatSync(p)
      if (st.isDirectory()) return readdirSync(p).some((x) => x !== '.DS_Store')
      return st.size > 0
    } catch {
      return true
    }
  })
}

/** The ignored paths whose ignore rule is not documented as generated / compiled / fetched. */
export async function undocumented(wt: string, paths: string[]): Promise<string[]> {
  // Many paths is a folder full of somebody's things: not worth asking about one by one.
  if (paths.length > 100) return paths
  const out: string[] = []
  const files = new Map<string, string[] | null>()
  const linesOf = (f: string): string[] | null => {
    if (!files.has(f)) {
      try {
        files.set(f, readFileSync(isAbsolute(f) ? f : join(wt, f), 'utf8').split('\n'))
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

// origin/development: work of a project whose main is the prod snapshot is cut from it (wepush).
const BASES = ['main', 'master', 'origin/main', 'origin/master', 'origin/development']

/**
 * The main lines to compare this worktree with: the base it was cut from, and the usual names. None of those
 * (a repository whose main line is called `trunk`, in a worktree the agent cut itself): the remote's default
 * branch, else the branch the project's own checkout stands on. Empty: there is none. null: git failed.
 */
export async function basesOf(wt: string): Promise<string[] | null> {
  const rec = await recordedBase(wt)
  const out: string[] = []
  const add = async (b: string): Promise<boolean> => {
    const r = await git(wt, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`])
    if (r.code === 0) out.push(b)
    return r.code !== null
  }
  for (const b of new Set([...(rec ? [rec] : []), ...BASES]))
    if (!(await add(b))) return null
  if (out.length) return out
  const head = await git(wt, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const list = await git(wt, ['worktree', 'list', '--porcelain'])
  const own = await git(wt, ['symbolic-ref', '--quiet', 'HEAD'])
  if (head.code === null || list.code !== 0 || own.code === null) return null
  const checkout = /^branch (.+)$/m.exec(list.out.split('\n\n')[0])?.[1]
  for (const b of [head.out.trim(), checkout])
    if (b && b !== own.out.trim() && !(await add(b))) return null
  return out
}

/**
 * Whether every commit of HEAD is already in main (or the base the worktree was cut from). false too when
 * there is no main line at all: nobody can say its commits landed. null only when git failed.
 */
export async function isMerged(wt: string): Promise<boolean | null> {
  const bases = await basesOf(wt)
  if (!bases || (await git(wt, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).code !== 0) return null
  for (const b of bases) {
    // 0 = HEAD is an ancestor of the base: all of its work is in it. 1 = it is not.
    const r = await git(wt, ['merge-base', '--is-ancestor', 'HEAD', b])
    if (r.code === 0) return true
    // Landed by a rebase or cherry-pick: every commit has an equivalent in the base ("-" lines).
    const ch = await git(wt, ['cherry', b, 'HEAD'])
    const lines = ch.out.split('\n').filter(Boolean)
    if (ch.code === 0 && lines.length > 0 && lines.every((l) => l.startsWith('-'))) return true
  }
  return false
}

/**
 * Is every commit of HEAD on some remote (pushed to its branch, or landed)? true / false, null when git
 * failed. With the branch kept, a folder whose work is pushed loses nothing when it goes.
 */
export async function isPushed(wt: string): Promise<boolean | null> {
  const r = await git(wt, ['log', '-1', '--format=%H', 'HEAD', '--not', '--remotes'])
  if (r.code !== 0) return null
  return r.out.trim() === ''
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
    /** Another chat than this one works in its folder (folder-use.ts). */
    use: (path: string, chatId: string) => FolderUse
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
  const use: FolderUse = exists ? ctx.use(path, c.chatId) : { state: 'free' }
  const sharedWithOther = use.state === 'used'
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
  // A folder that stays for another chat may well have that chat's agent in it.
  if (agentRunning) base.running = true
  else if (sharedWithOther) base.running = false
  // Could not tell whether another chat is there: like a process that could not be looked up.
  else if (use.state === 'unknown') {
    base.useUnknown = true
    base.running = null
  } else base.running = inUse(resolved ?? path, ctx.cwds)
  if (isRepoSet(path)) {
    const members = readSetMembers(path)
    // Not listed is not empty, and a repository nobody can read is not loose files: dirty and merged stay
    // unknown, so the folder stays whatever else is in it.
    if (!members || hasLostRepos(path)) return base
    const beside = await Promise.all(reposBeside(path).map((r) => unsavedFiles(r.path)))
    if (beside.includes(null)) return base
    const unsaved = await Promise.all(members.map((m) => unsavedFiles(m.path)))
    const merged = await Promise.all(members.map((m) => isMerged(m.path)))
    // Only what would really be lost: not a .superagent (moved to the project), build output or an
    // empty file. Links into the project's own checkout are never the copy's: they stay.
    const loose = looseUnsaved(path)
    const files = [
      ...unsaved.flatMap((u, i) => (u ?? []).map((f) => `${members[i].name}/${f}`)),
      ...loose
    ]
    base.dirty = unsaved.includes(null) ? null : files.length > 0
    if (files.length) base.unsaved = files
    base.merged = merged.includes(null) ? null : merged.every(Boolean)
  } else {
    const files = await unsavedFiles(path)
    base.dirty = files === null ? null : files.length > 0
    if (files?.length) base.unsaved = files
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
    const closed = r.conductorClosedAt != null
    // Closed agents are never exempt (2026-12-09): no pin, no "keep" holds one back.
    if (!closed && (exempt.has(r.id) || r.pinned)) continue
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

/**
 * Who else works in a folder, for one pass over a list. An agent that is going too still counts until its
 * record is gone: it may yet be kept. So of two in one folder the first leaves it and the last takes it.
 */
function othersIn(db: Db): (path: string, chatId: string) => FolderUse {
  const seen = new Map<string, string>()
  return (path, chatId) => folderUse(db, path, [chatId], seen)
}

/**
 * It closed while its folder could not be read (shared/close-guard.ts), so nobody was told what it holds.
 * It is judged like an open agent: the folder goes by itself only once it is read and found clean.
 */
function closedUnread(db: Db, chatId: string): boolean {
  try {
    return !!db.prepare('SELECT 1 FROM kv WHERE key = ?').get(unreadKey(chatId))
  } catch {
    return false // no kv table (a bare test database)
  }
}
function forgetUnread(db: Db, chatId: string): void {
  try {
    db.prepare('DELETE FROM kv WHERE key = ?').run(unreadKey(chatId))
  } catch {
    // no kv table (a bare test database)
  }
}

/**
 * Before the folder of an agent that closed unread goes on the person's word: what it turned out to hold is
 * saved, as for every other closed agent. false: it could not be, so the folder stays.
 */
async function savedFirst(db: Db, c: Candidate, f: WorktreeFacts | null, deps: Deps): Promise<boolean> {
  if (!closedUnread(db, c.chatId) || (f?.dirty === false && f.merged === true)) return true
  return (await deps.rescue?.(c)) === true
}

/** Asked again right before a folder is touched. */
const stillFree = (db: Db, c: Candidate): boolean =>
  !!c.cwd && folderUse(db, c.cwd, [c.chatId]).state === 'free'

async function judge(
  db: Db,
  list: Candidate[],
  deps: Deps,
  folderLayer = false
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
  const use = othersIn(db)
  const out: { c: Candidate; verdict: Verdict }[] = []
  for (const c of list) {
    const facts = await readFacts(c, { projects, cwds, use, isRunning: deps.isRunning })
    let verdict = judgeWorktree(facts, c.state === 'closed' && !closedUnread(db, c.chatId))
    // A Done agent is only cleaned when its work is known to be merged: no folder to check, no go.
    // (Its folder already went in the fast layer, which only removes merged work: that is known.)
    if (c.state === 'done' && verdict.safe && !verdict.remove && !deps.wasCleaned?.(c.chatId))
      verdict = { safe: false, reason: 'unknown' }
    // The fast layer keeps a Done agent's branch, so work that is pushed (not yet on main) is safe too.
    if (
      folderLayer &&
      c.state === 'done' &&
      !verdict.safe &&
      verdict.reason === 'unmerged' &&
      c.cwd
    ) {
      const repos = isRepoSet(c.cwd) ? setMembers(c.cwd).map((m) => m.path) : [c.cwd]
      const pushed = await Promise.all(repos.map((r) => isPushed(r)))
      if (repos.length && pushed.every((p) => p === true)) verdict = { safe: true, remove: true }
    }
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
    // A closed agent is never shown as kept: what stops it now (a process in its folder, a failed
    // save) is retried by the next run, and its card keeps reading its countdown.
    if (!verdict.safe) continue
    let bytes = 0
    if (verdict.remove && c.cwd) {
      if (verdict.rescue && !(await deps.rescue?.(c))) continue
      bytes = await deps.sizeOf(c.cwd)
      if (!stillFree(db, c)) continue
      const rescue = rescueSuperagent(c.cwd, c.projectPath)
      if (!rescue.ok) continue
      writeHistory(db, c, true, now)
      const ok = await deps.removeCopy(c.projectPath, c.cwd, { leaving: [c.chatId] })
      if (!ok || existsSync(c.cwd)) continue
      deps.forgetGit?.(c.cwd)
    } else {
      writeHistory(db, c, null, now)
    }
    deps.deleteChat(c.chatId)
    forgetUnread(db, c.chatId)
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
    use: othersIn(db),
    isRunning: deps.isRunning
  })
  // Judge as if the work were safe: only the folder rules can still refuse.
  const judged = judgeWorktree({ ...facts, dirty: false, merged: true })
  // Another chat works in its folder, or it could not be read: that stays, and only the agent goes.
  const v: Verdict =
    (!judged.safe && judged.reason === 'shared') || (judged.safe && unread(facts))
      ? { safe: true, remove: false }
      : judged
  if (!v.safe) return { ok: false, reason: v.reason }
  const now = deps.now()
  // It closed unread, so nobody was told what it holds: that is saved first, or the folder stays.
  const saved = !v.remove || (await savedFirst(db, c, facts, deps))
  if (v.remove && saved && c.cwd && stillFree(db, c)) {
    if (!rescueSuperagent(c.cwd, c.projectPath).ok) return { ok: false, reason: 'failed' }
    writeHistory(db, c, facts.merged, now)
    const ok = await deps.removeCopy(c.projectPath, c.cwd, { leaving: [c.chatId] })
    if (!ok || existsSync(c.cwd)) return { ok: false, reason: 'failed' }
    deps.forgetGit?.(c.cwd)
  } else writeHistory(db, c, null, now)
  deps.deleteChat(c.chatId)
  forgetUnread(db, c.chatId)
  return { ok: true }
}

// --- Deleting several at once ------------------------------------------------------------------

export interface BulkCandidate extends Candidate {
  pinned: boolean
  sessionId: string | null
}

/** Every numbered agent of a project, whatever its state (Main never). */
export function bulkCandidates(db: Db, workspaceId: string): BulkCandidate[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.workspaceId, c.title, c.ticketNumber, c.conductorSummary, c.conductorClosedAt,
              c.updatedAt, c.cwd, c.pinned, c.claudeSessionId, w.name, w.path, w.conductorChatId
       FROM chats c JOIN workspaces w ON w.id = c.workspaceId
       WHERE c.workspaceId = ? AND c.conductorParentId IS NOT NULL
         AND c.conductorParentId = w.conductorChatId AND c.id <> w.conductorChatId`
    )
    .all(workspaceId) as (Row & { claudeSessionId: string | null })[]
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
    pinned: !!r.pinned,
    sessionId: r.claudeSessionId
  }))
}

export const hasFolder = (c: Candidate): boolean => !!c.cwd?.trim() && existsSync(c.cwd.trim())

export interface BulkLook {
  verdict: Verdict
  /** The facts the verdict came from; null when no folder was read. */
  facts: WorktreeFacts | null
  /** The files behind a dirty / edited-shared verdict. */
  files?: string[]
}

export interface BulkCtx {
  projects: string[]
  cwds: string[] | null
  use: (path: string, chatId: string) => FolderUse
  /** The project folder's own uncommitted files (null: none known / not looked at). */
  dirt: DirtyFile[] | null
}

/** One look at the machine for a batch: every process's folder, once, and only if some folder is there. */
export async function bulkContext(db: Db, list: Candidate[], deps: Deps): Promise<BulkCtx> {
  const project = list[0]?.projectPath
  // The project's own checkout is read (never changed) only where the sandbox allows it.
  const dirt =
    project && (!deps.allowPath || deps.allowPath(project)) ? await checkoutDirt(project) : null
  return {
    projects: projectPaths(db),
    cwds: list.some(hasFolder) ? await deps.cwdsInUse() : [],
    use: othersIn(db),
    dirt
  }
}

/**
 * Does this agent have no folder of its own: it never got one (a read-only agent works in the
 * project's checkout until it writes), or its folder IS the project folder? Then deleting it never
 * removes, resets or cleans any folder: only the chat goes.
 */
function sharesProjectFolder(c: Candidate, projects: string[]): boolean {
  if (!hasFolder(c)) return true
  const p = resolve(c.cwd!.trim())
  const here = real(p) ?? p
  return projects.some((x) => x === p || x === here)
}

const SHARED_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** What Superagent's own record says the agent edited, by file name, and when it was around. */
function recordedEdits(db: Db, chatId: string): { names: string[]; from: number; to: number } {
  try {
    return readRecordedEdits(db, chatId)
  } catch {
    return { names: [], from: 0, to: 0 }
  }
}
function readRecordedEdits(db: Db, chatId: string): { names: string[]; from: number; to: number } {
  const span = db
    .prepare('SELECT MIN(ts) AS a, MAX(ts) AS b FROM chat_events WHERE chatId = ?')
    .get(chatId) as { a: number | null; b: number | null } | undefined
  const rows = db
    .prepare(
      `SELECT kind, data FROM chat_events WHERE chatId = ? AND (kind = 'diff' OR (kind = 'tool' AND
        (data LIKE '%"name":"Edit"%' OR data LIKE '%"name":"Write"%' OR data LIKE '%"name":"MultiEdit"%'
         OR data LIKE '%"name":"NotebookEdit"%')))`
    )
    .all(chatId) as { kind: string; data: string }[]
  const names = new Set<string>()
  for (const r of rows) {
    try {
      const d = JSON.parse(r.data)
      const f = r.kind === 'diff' ? d.file : SHARED_EDIT_TOOLS.has(d.name) ? d.detail : null
      if (typeof f === 'string' && f.trim()) names.add(f.trim().split('/').pop()!)
    } catch {
      // a broken row
    }
  }
  return { names: [...names], from: span?.a ?? 0, to: span?.b ?? 0 }
}

/** The snapshot of the project folder's uncommitted files taken when the agent started there. */
export function sharedSnapshotOf(db: Db, chatId: string): SharedSnapshot | null {
  try {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(`sharedSnap:${chatId}`) as
      { value: string } | undefined
    const v = row ? JSON.parse(row.value) : null
    return v && typeof v.at === 'number' && v.files && typeof v.files === 'object' ? v : null
  } catch {
    return null
  }
}

/** Which of the project folder's uncommitted files this agent (with no folder of its own) changed. */
async function sharedEditsOfAgent(
  db: Db,
  c: BulkCandidate,
  dirt: DirtyFile[],
  deps: Deps
): Promise<string[]> {
  if (!dirt.length) return []
  const snapshot = sharedSnapshotOf(db, c.chatId)
  const rec = recordedEdits(db, c.chatId)
  const window = { from: snapshot?.at ?? rec.from, to: Math.max(rec.to, c.closedAt ?? 0) }
  let edited: EditedPaths | null = null
  if (!snapshot) {
    const full = await (deps.editedPaths
      ? deps.editedPaths(c)
      : claudeEditedPaths(c.sessionId ? [c.sessionId] : []))
    edited = full || rec.names.length ? { full: full ?? [], names: rec.names } : null
  }
  return sharedEditsOf({ dirty: dirt, snapshot, edited, window })
}

export async function lookBulk(
  db: Db,
  c: BulkCandidate,
  ctx: BulkCtx,
  deps: Deps,
  /** The triage (conductor_triage) saves work itself and needs to SEE it: judged as an open agent. */
  plain = false
): Promise<BulkLook> {
  // Running beats everything, a folder or not.
  if (deps.isRunning(c.chatId)) return { verdict: { safe: false, reason: 'running' }, facts: null }
  // No folder of its own: nothing of a folder goes, whatever is in it. Only edits the agent itself
  // made to the shared checkout ask for a tick (and they stay either way).
  if (sharesProjectFolder(c, ctx.projects)) {
    const mine = ctx.dirt ? await sharedEditsOfAgent(db, c, ctx.dirt, deps) : []
    if (mine.length)
      return {
        verdict: { safe: false, reason: 'edited-shared' },
        facts: null,
        files: mine.map((f) => relative(c.projectPath, f) || f)
      }
    return { verdict: { safe: true, remove: false }, facts: null }
  }
  if (!allowed(c, deps))
    return { verdict: { safe: false, reason: 'outside-worktrees' }, facts: null }
  const facts = await readFacts(c, { ...ctx, isRunning: deps.isRunning })
  const verdict = judgeWorktree(facts, c.closedAt != null && !plain && !closedUnread(db, c.chatId))
  return {
    verdict,
    facts,
    files: !verdict.safe && verdict.reason === 'dirty' ? facts.unsaved : undefined
  }
}

/** The project folder's uncommitted edits, for the card's one calm line. */
function projectEditsOf(db: Db, picked: BulkCandidate[], ctx: BulkCtx): BulkPlan['projectEdits'] {
  if (!ctx.dirt?.length || !picked.length) return undefined
  const starts = picked
    .map((c) => sharedSnapshotOf(db, c.chatId)?.at ?? recordedEdits(db, c.chatId).from)
    .filter((t) => t > 0)
  const oldest = starts.length ? Math.min(...starts) : 0
  const root = picked[0].projectPath
  return {
    files: ctx.dirt.map((f) => relative(root, f.path) || f.path),
    beforeAgents: oldest > 0 && ctx.dirt.every((f) => f.mtime != null && f.mtime < oldest)
  }
}

/** Git could not say what is in the folder, or whether it is on main (null facts: nothing was read). */
export const unread = (f: WorktreeFacts | null): boolean =>
  !!f && f.running === false && !f.sharedWithOther && (f.dirty === null || f.merged === null)

/** Deleting such an agent never takes a folder, ticked or not. */
const CHAT_ONLY = new Set<RefuseReason>(['shared', 'project-folder', 'outside-worktrees', 'link'])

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
  const pool =
    filter.kind === 'numbers' || filter.kind === 'chats' ? rows : rows.filter((r) => !r.pinned)
  const { picked, missing } = selectRows(pool, filter, exempt)
  const ctx = await bulkContext(db, picked, deps)
  const items: BulkItem[] = []
  for (const c of picked) {
    const { verdict, files, facts } = await lookBulk(db, c, ctx, deps)
    // Not known who or what is in it: applyBulk leaves it, ticked or not.
    const unsure = !verdict.safe && (verdict.reason === 'unknown' || unread(facts))
    const goes =
      hasFolder(c) &&
      !unsure &&
      !sharesProjectFolder(c, ctx.projects) &&
      (verdict.safe ? verdict.remove : !CHAT_ONLY.has(verdict.reason))
    const folderStays: FolderStays | undefined = goes
      ? undefined
      : facts?.sharedWithOther
        ? 'shared'
        : unsure
          ? 'unknown'
          : 'other'
    items.push({
      chatId: c.chatId,
      workspaceId: c.workspaceId,
      ticket: c.ticket,
      title: c.title,
      closedAt: c.closedAt,
      outcome: outcomeOf(verdict),
      reason: verdict.safe ? undefined : verdict.reason,
      flag: verdict.safe
        ? undefined
        : `${flagWords(verdict.reason, undefined, files)}${unsure ? ' (only the chat goes)' : ''}`,
      hasFolder: goes,
      ...(folderStays ? { folderStays } : {}),
      ...(files?.length ? { files } : {})
    })
  }
  // The ones to delete safely first, then the ones that ask for a tick, then the refused.
  const order = { go: 0, tick: 1, refuse: 2 } as const
  items.sort((a, b) => order[a.outcome] - order[b.outcome] || (b.closedAt ?? 0) - (a.closedAt ?? 0))
  const projectEdits = projectEditsOf(db, picked, ctx)
  return { items, missing, ...(projectEdits ? { projectEdits } : {}) }
}

export interface BulkResult {
  removed: { chatId: string; workspaceId: string; title: string }[]
  kept: { chatId: string; workspaceId: string; title: string; reason: RefuseReason }[]
  /** Of the removed: whose folder is still there. `refused`: git would not remove it, `gone`: but these repos of it went. */
  stays?: { chatId: string; refused: boolean; gone?: string[] }[]
}

/** Folder, branch and a rescued .superagent go; then the history line. 'refused': git would not remove it. */
async function removeFolderOf(
  db: Db,
  c: Candidate,
  merged: boolean | null,
  deps: Deps,
  now: number
): Promise<'gone' | 'stays' | 'refused'> {
  if (!c.cwd || !stillFree(db, c)) return 'stays'
  if (!rescueSuperagent(c.cwd, c.projectPath).ok) return 'stays'
  writeHistory(db, c, merged, now)
  const ok = await deps.removeCopy(c.projectPath, c.cwd, { leaving: [c.chatId] })
  // Kept by removeCopy for a chat that came just now, or by git.
  if (!ok || existsSync(c.cwd)) return stillFree(db, c) ? 'refused' : 'stays'
  deps.forgetGit?.(c.cwd)
  return 'gone'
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
  deps: Deps,
  /**
   * Only the chat goes for these: their folder and branch stay (the card's "Delete, Keep Branch", and
   * everyone whose folder was said to stay).
   */
  keepFolder: ReadonlySet<string> = new Set()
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
    const { verdict, facts } = await lookBulk(db, c, ctx, deps)
    if (!verdict.safe && verdict.reason === 'running') {
      keep(c, 'running')
      continue
    }
    let folder = false
    if (verdict.safe) folder = verdict.remove
    else {
      // Nothing is lost when only the chat goes, so a folder that another chat uses needs no tick.
      if (!force.has(c.chatId) && verdict.reason !== 'shared') {
        keep(c, verdict.reason)
        continue
      }
      // The person's own tick: the agent goes (2026-12-15, "if i want to delete something i should
      // let me delete"). Its work was saved first where it could be; the folder rules only decide
      // whether its folder goes too. A folder another chat uses, or one that could not be read,
      // stays where it is and only the chat goes.
      const v =
        facts && !facts.sharedWithOther && !unread(facts)
          ? judgeWorktree({ ...facts, dirty: false, merged: true, sharedWithOther: false })
          : null
      folder = !!v && v.safe && v.remove
    }
    // A folder that is not the agent's own (the project's checkout, shared by every read-only agent)
    // is never removed, reset or cleaned, whatever the verdict said.
    if (sharesProjectFolder(c, ctx.projects) || keepFolder.has(c.chatId)) folder = false
    if (folder && verdict.safe && verdict.rescue && !(await deps.rescue?.(c))) {
      // Its work could not be saved: the folder stays on disk. Ticked, the chat still goes.
      if (!force.has(c.chatId)) {
        keep(c, 'failed')
        continue
      }
      folder = false
    }
    if (folder && !verdict.safe && !(await savedFirst(db, c, facts, deps))) folder = false
    let refused = false
    const repos = (): string[] => (c.cwd && isRepoSet(c.cwd) ? setMembers(c.cwd).map((m) => m.name) : [])
    const had = folder ? repos() : []
    if (folder) {
      const went = await removeFolderOf(db, c, verdict.safe ? true : (facts?.merged ?? null), deps, now)
      refused = went === 'refused'
      if (went !== 'gone') {
        // The person said delete: the chat goes, the folder that would not go stays on disk. So does
        // one another chat came to work in meanwhile, ticked or not.
        if (!force.has(c.chatId) && ctx.use(c.cwd!, c.chatId).state !== 'used') {
          keep(c, 'failed')
          continue
        }
        writeHistory(db, c, null, now)
      }
    } else writeHistory(db, c, null, now)
    deps.deleteChat(c.chatId)
    forgetUnread(db, c.chatId)
    try {
      db.prepare('DELETE FROM kv WHERE key = ?').run(`sharedSnap:${c.chatId}`)
    } catch {
      // no kv table (a bare test database)
    }
    out.removed.push({ chatId: c.chatId, workspaceId: c.workspaceId, title: c.title })
    // A folder of its own that is still there: said to the person, who may have had no question at all.
    if (hasFolder(c) && !sharesProjectFolder(c, ctx.projects) && allowed(c, deps)) {
      const still = refused ? repos() : had
      const gone = had.filter((r) => !still.includes(r))
      ;(out.stays ??= []).push({ chatId: c.chatId, refused, ...(gone.length ? { gone } : {}) })
    }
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
  projectPath: string,
  opts: {
    /** Folders in the copy that hold one, beside those found here: deeper than this looks. */
    also?: string[]
    /** Only from these folders: the copy stays, and so do the others in it. */
    only?: string[]
  } = {}
): { ok: boolean; moved: string | null } {
  const found: { from: string; label: string }[] = []
  const look = (dir: string, label: string): void => {
    const p = join(dir, '.superagent')
    try {
      const st = lstatSync(p)
      if (st.isSymbolicLink() || !st.isDirectory()) return
      if (readdirSync(p).filter((n) => n !== '.DS_Store').length === 0) return
      if (found.some((f) => f.from === p)) return
      let free = label
      for (let i = 2; found.some((f) => f.label === free); i++) free = `${label || 'files'}-${i}`
      found.push({ from: p, label: free })
    } catch {
      // none
    }
  }
  if (!opts.only) look(wt, '')
  const roots = opts.only
    ? []
    : isRepoSet(wt) ? setMembers(wt).map((m) => ({ dir: m.path, label: m.name })) : []
  for (const r of roots) look(r.dir, r.label)
  // Deeper ones too (`app/.superagent/` beside an app's own package.json): screenshots an agent
  // saved where it was working.
  for (const r of opts.only ? [] : [{ dir: wt, label: '' }, ...roots]) {
    for (const rel of nestedSuperagents(r.dir)) {
      look(join(r.dir, rel), [r.label, rel.split('/').join('-')].filter(Boolean).join('-'))
    }
  }
  for (const rel of opts.only ?? opts.also ?? []) look(join(wt, rel), rel.split('/').join('-'))
  if (!found.length) return { ok: true, moved: null }
  const holder = join(projectPath, '.superagent', 'from-agents')
  try {
    ignoreFromAgents(projectPath)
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

/**
 * Folders (relative, at most 3 deep) below `root` that hold a `.superagent` of their own. Never
 * follows a link, a repo's `.git`, or rebuildable trees (node_modules, build output).
 */
function nestedSuperagents(root: string, depth = 3): string[] {
  const out: string[] = []
  const walk = (rel: string, left: number): void => {
    if (left === 0) return
    let entries: import('fs').Dirent[]
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === '.git' || e.name === '.superagent') continue
      if (e.name === '.worktrees' || isRebuildable(e.name)) continue
      const sub = rel ? join(rel, e.name) : e.name
      try {
        const st = lstatSync(join(root, sub, '.superagent'))
        if (!st.isSymbolicLink() && st.isDirectory()) out.push(sub)
      } catch {
        // none here
      }
      walk(sub, left - 1)
    }
  }
  walk('', depth)
  return out
}

/**
 * What was saved from agents' copies (settings with secrets in them) never shows up in git. keepOutOfGit
 * cannot promise that: a project that is a linked worktree has no `.git/info/exclude`, and others may lack
 * the file. A rule in the folder itself always holds. Throws when it cannot be written.
 */
export function ignoreFromAgents(projectPath: string): void {
  const holder = join(projectPath, '.superagent', 'from-agents')
  const rules = join(holder, '.gitignore')
  mkdirSync(holder, { recursive: true })
  const cur = existsSync(rules) ? readFileSync(rules, 'utf8') : ''
  if (!/^\*\s*$/m.test(cur)) appendFileSync(rules, `${!cur || cur.endsWith('\n') ? '' : '\n'}*\n`)
}

/** The project's `.superagent` stays out of git, the way the app's own folders do. */
export function keepOutOfGit(projectPath: string): void {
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
  conductorSeenAt: number | null
  updatedAt: number
  cwd: string
  name: string
  path: string
  conductorChatId: string
}

/**
 * Finished agents that still have a folder: closed ones, and Done ones (reported back, not running):
 * the person's Clean up now (`graceMs` null) takes them at once, a scheduled run once they idled a day
 * (sooner when the person has seen them: `folderTakes`). With `graceMs` (not null) only those that
 * waited long enough.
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
              c.conductorSeenAt, c.updatedAt, c.cwd, w.name, w.path, w.conductorChatId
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
    // An open Done agent keeps its warm folder for a day (less once seen); Clean up now takes it at once.
    const idle = { updatedAt: r.updatedAt, seenAt: r.conductorSeenAt ?? null, now }
    if (!folderTakes(c.state, graceMs == null, idle)) continue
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
         AND c.cwd IS NOT NULL AND (c.cwd LIKE '%/.worktrees/%' OR c.cwd LIKE '%\\.worktrees\\%')`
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
  const judged = await judge(db, list, deps, true)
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
    `Folder cleaned up ${day}${branch ? (c.state === 'done' ? ` (branch ${branch} kept)` : ` (branch ${branch}, its work was merged)`) : ''}; ` +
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
    const [{ verdict }] = await judge(db, [c], deps, true)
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
      // A closed agent's folder that still holds work: saved to a rescue branch first, else it stays now.
      if (verdict.rescue && !(await deps.rescue?.(c))) continue
      bytes = await deps.sizeOf(c.cwd)
      branch = await branchOf(c.cwd)
      if (!stillFree(db, c)) {
        keep('shared')
        continue
      }
      const r = rescueSuperagent(c.cwd, c.projectPath)
      if (!r.ok) {
        keep('failed')
        continue
      }
      rescued = r.moved
      // A Done agent's branch stays (its commits are on main, but nothing of it is deleted unasked).
      const ok = await deps.removeCopy(c.projectPath, c.cwd, {
        keepBranch: c.state === 'done',
        leaving: [c.chatId]
      })
      if (!ok || existsSync(c.cwd)) {
        keep('failed')
        continue
      }
      deps.forgetGit?.(c.cwd)
    }
    // The agent stays; only where it worked is gone. A gone folder (removed by hand) is the same.
    db.prepare('UPDATE chats SET cwd = NULL WHERE id = ?').run(c.chatId)
    // A closed agent let go of a folder that is still there (another chat's too): not one cleaned up.
    if (!verdict.remove && existsSync(c.cwd!)) {
      deps.detached?.(c.chatId, { branch: null, rescued: null })
      continue
    }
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
