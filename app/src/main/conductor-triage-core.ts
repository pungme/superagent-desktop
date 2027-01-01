import { linkPathAsync } from './platform-shell'
import type Database from 'better-sqlite3'
import { execGit } from './git-read'
import { copyFile, lstat, mkdir, readdir, readFile, readlink, rm, writeFile } from 'fs/promises'
import { basename, dirname, join, relative, resolve, isAbsolute } from 'path'
import { isRepoSet, readSetMembers } from './repo-set'
import { trackChild } from './cleanup-children'
import {
  bulkCandidates,
  bulkContext,
  isMerged,
  ignoreFromAgents,
  keepOutOfGit,
  lookBulk,
  looseUnsaved,
  real,
  recordedBase,
  undocumented,
  type BulkCandidate,
  type Deps
} from './conductor-cleanup-core'
import type { FolderStays } from '../shared/conductor-bulk-delete'
import { isRebuildable, unsavedIgnored } from '../shared/conductor-cleanup'
import {
  askWords,
  keepWords,
  lostWords,
  rescueName,
  savedWhere,
  type TriageItem
} from '../shared/conductor-triage'

/**
 * "Sort these out for me": settles every agent the delete dialog flagged, so the person never has
 * to judge a commit or a .env. Free of Electron (tests run it on real temp repos).
 *
 * What it does, and never does:
 *  - Already on main (an ancestor, a cherry-pick, or a SQUASH merge: the branch merged into main
 *    changes nothing) → nothing to save.
 *  - Work that never reached main → saved FIRST: a `rescue/…` branch in the project's repo for the
 *    commits, a patch plus copies in `<project>/.superagent/from-agents/<copy>-unsaved/` for
 *    uncommitted files. Only then it is a question for the person ("still want this agent?").
 *  - Ignored files (.env, data…) → compared with the project's own checkout: identical → nothing
 *    to save; different or missing → copied to the same folder. Never printed, only named.
 *  - Never deletes anything, never merges, never changes the project's checkout. Git runs niced,
 *    children are tracked (killed on quit), one agent at a time. Every doubt keeps the agent.
 *  - `write: false` (a test instance on a copy of the real stores) saves nothing at all; the
 *    verdicts are the same, so what the person would see can be checked on real data.
 */

export interface TriageOptions {
  /** False: nothing is created anywhere (no branch, no copy). */
  write: boolean
  signal?: { aborted: boolean }
  onProgress?: (done: number, total: number) => void
  /** A pause after each agent (a real-data check that wants to see the progress); never set in a release. */
  pauseMs?: number
}

const GIT_TIMEOUT = 30_000
/** One agent's copies: more than this is somebody's data folder, not a settings file. */
const MAX_FILES = 5_000
const MAX_BYTES = 200 * 1024 * 1024
const SAME_COMPARE_MAX = 32 * 1024 * 1024

function git(
  cwd: string,
  args: string[],
  maxBuffer = 16 * 1024 * 1024
): Promise<{ code: number | null; out: string }> {
  return new Promise((res) =>
    trackChild(
      execGit(
        // Low priority where `nice` exists; Windows has none, so git runs as is there.
        process.platform === 'win32' ? 'git' : 'nice',
        process.platform === 'win32'
          ? ['-C', cwd, ...args]
          : ['-n', '19', 'git', '-C', cwd, ...args],
        {
          timeout: GIT_TIMEOUT,
          maxBuffer,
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

// origin/development: work of a project whose main is the prod snapshot is cut from it (wepush).
const BASES = ['main', 'master', 'origin/main', 'origin/master', 'origin/development']

export async function basesOf(path: string): Promise<string[]> {
  const out: string[] = []
  const rec = await recordedBase(path)
  for (const b of [...(rec ? [rec] : []), ...BASES]) {
    if (out.includes(b)) continue
    if ((await git(path, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`])).code === 0)
      out.push(b)
  }
  return out
}

/** Pictures and notes agents keep beside their work; never product work (2026-12-15). */
export const BOOKKEEPING_PATHS = /^(?:\.preview|\.superagent)\//

/**
 * Does the branch differ from main ONLY in `.preview/` and `.superagent/` files (screenshots, summary,
 * user-flow notes)? Then no work of its own is left: 2026-12-15, WD-534 / #243 / #249 were "Not
 * finished: unmerged work" and "Waiting" for days, the person asked "this is done?" four times, and
 * what sat off main was their preview pictures.
 */
export async function bookkeepingOnly(path: string): Promise<boolean> {
  for (const b of await basesOf(path)) {
    const mb = (await git(path, ['merge-base', b, 'HEAD'])).out.trim()
    if (!mb) continue
    const d = await git(path, ['diff', '--name-only', '-z', mb, 'HEAD'])
    if (d.code !== 0) continue
    const files = d.out.split('\0').filter(Boolean)
    if (files.length > 0 && files.every((f) => BOOKKEEPING_PATHS.test(f))) return true
  }
  return false
}

/**
 * Is everything this branch changed already in main, even when main got it by a squash merge or a
 * rebase? Merging the branch into main would change nothing: the merge's tree IS main's tree.
 */
export async function contentOnMain(path: string): Promise<boolean> {
  if (await bookkeepingOnly(path)) return true
  for (const b of await basesOf(path)) {
    const want = await git(path, ['rev-parse', `${b}^{tree}`])
    const got = await git(path, ['merge-tree', '--write-tree', '--no-messages', b, 'HEAD'])
    if (want.code === 0 && got.code === 0 && got.out.split('\n')[0].trim() === want.out.trim())
      return true
  }
  return false
}

/** A branch at HEAD that outlives the agent's own: the same name when it already points there. */
export async function rescueBranch(path: string, name: string): Promise<string | null> {
  const head = (await git(path, ['rev-parse', 'HEAD'])).out.trim()
  if (!head) return null
  for (let i = 0; i < 20; i++) {
    const n = i ? `${name}-${i + 1}` : name
    const have = await git(path, ['rev-parse', '--verify', '--quiet', `refs/heads/${n}`])
    if (have.code === 0) {
      if (have.out.trim() === head) return n
      continue
    }
    return (await git(path, ['branch', n, 'HEAD'])).code === 0 ? n : null
  }
  return null
}

interface Found {
  /** Files that never reached main (commits and uncommitted work). */
  files: number
  changes: number
  /** Real work (commits, edits, new source files) was found: the person is asked. */
  work: boolean
  /** Its work was already in main. */
  onMain: boolean
  /** Settings / data files compared with the project's: how many were identical / copied. */
  same: number
  copied: number
  details: string[]
  budget: { files: number; bytes: number }
  /**
   * What could not be saved, each in plain words with where it is ("fe-release/data/: 6,000
   * files, too many to copy"). Never a reason to keep the agent: the person's Delete deletes.
   */
  lost: string[]
  /** Rescue branches made (or that would be made, `write: false`), with the repo they are in. */
  branches: string[]
  /** Files were copied (or would be) to the project's `.superagent/from-agents/…` folder. */
  folder: string | null
}

class CannotSave extends Error {}
/** One path was too big to copy: skipped (said in `lost`), the rest is still saved. */
class TooBig extends Error {}

const safeRel = (rel: string): boolean =>
  !!rel && !rel.startsWith('/') && !isAbsolute(rel) && !rel.split(/[\\/]/).includes('..')

const hasSegment = (rel: string, seg: string): boolean => rel.split('/').includes(seg)

async function same(a: string, b: string, size: number): Promise<boolean> {
  try {
    const sb = await lstat(b)
    if (!sb.isFile() || sb.size !== size || size > SAME_COMPARE_MAX) return false
    const [x, y] = await Promise.all([readFile(a), readFile(b)])
    return x.equals(y)
  } catch {
    return false
  }
}

interface Ctx {
  write: boolean
  found: Found
  /** Where this member's copies go. */
  dest: string
  /** The project's own checkout of this repo (null: unknown, so nothing counts as already there). */
  main: string | null
  /** A copy of this entry was made (for the details). */
  noteDest: () => Promise<void>
  /** The repo's folder name in a copy of several ("wepush-admin"); '' for the copy itself. */
  label?: string
}

/** Where a path is, for the person: "wepush-admin/data/", "fe-release/". */
const where = (ctx: { label?: string }, name: string): string =>
  ctx.label ? `${ctx.label}/${name}` : name

/** One file or folder the agent has and git does not keep: identical in the project, or saved. */
async function savePath(ctx: Ctx, root: string, rel: string, source: boolean): Promise<void> {
  if (!safeRel(rel.replace(/\/+$/, '')) || hasSegment(rel, '.superagent')) return
  const clean = rel.replace(/\/+$/, '')
  const src = join(root, clean)
  const top = clean.split('/')[0]
  let st
  try {
    st = await lstat(src)
  } catch {
    return
  }
  const f = ctx.found
  const before = { ...f.budget }
  const walk = async (path: string, relPath: string): Promise<'same' | 'copied'> => {
    const s = await lstat(path)
    if (s.isDirectory()) {
      let any: 'same' | 'copied' = 'same'
      for (const e of await readdir(path)) {
        if (e === '.DS_Store' || e === '.git') continue
        // node_modules, dist, build… inside a loose folder: rebuilt, never somebody's work.
        if (isRebuildable(e) && (await lstat(join(path, e))).isDirectory()) continue
        if ((await walk(join(path, e), `${relPath}/${e}`)) === 'copied') any = 'copied'
      }
      return any
    }
    f.budget.files++
    f.budget.bytes += s.size
    if (f.budget.files > MAX_FILES || f.budget.bytes > MAX_BYTES) throw new TooBig()
    const there = ctx.main ? join(ctx.main, relPath) : null
    if (s.isSymbolicLink()) {
      const target = await readlink(path)
      try {
        if (there && (await readlink(there)) === target) return 'same'
      } catch {
        // not a link there
      }
      if (ctx.write) {
        const to = join(ctx.dest, relPath)
        await mkdir(dirname(to), { recursive: true, mode: 0o700 })
        await linkPathAsync(target, to).catch(() => undefined)
      }
      return 'copied'
    }
    if (!s.isFile()) throw new CannotSave('not a plain file')
    if (there && (await same(path, there, s.size))) return 'same'
    if (ctx.write) {
      const to = join(ctx.dest, relPath)
      await mkdir(dirname(to), { recursive: true, mode: 0o700 })
      await copyFile(path, to)
    }
    return 'copied'
  }
  const name = st.isDirectory() ? `${top}/` : clean
  let r: 'same' | 'copied'
  try {
    r = await walk(src, clean)
  } catch (e) {
    if (!(e instanceof TooBig)) throw e
    // Too much to copy (somebody's data folder): skipped and said, the rest is still saved.
    const files = f.budget.files - before.files
    const mb = Math.round((f.budget.bytes - before.bytes) / 1e6)
    f.budget = before
    // No half copy: what was copied of it before the count ran over goes (our own rescue folder).
    if (ctx.write)
      await rm(join(ctx.dest, clean), { recursive: true, force: true }).catch(() => undefined)
    f.lost.push(
      `${where(ctx, name)}: too big to copy (over ${files.toLocaleString('en-US')} files, ${mb} MB)`
    )
    return
  }
  if (r === 'same') {
    f.same++
    f.details.push(`${name}: the same as in your project folder`)
  } else {
    f.copied++
    f.details.push(`${name}: saved a copy`)
    if (source && !st.isSymbolicLink()) {
      f.work = true
      f.files++
    }
    await ctx.noteDest()
  }
}

/** The checkout this worktree belongs to (its repo's own folder), or null. */
export async function mainCheckoutOf(wt: string): Promise<string | null> {
  const r = await git(wt, ['rev-parse', '--git-common-dir'])
  if (r.code !== 0) return null
  const common = resolve(wt, r.out.trim())
  return basename(common) === '.git' ? dirname(common) : null
}

async function saveMember(
  c: BulkCandidate,
  label: string,
  path: string,
  rescueDir: string,
  opts: TriageOptions,
  found: Found
): Promise<void> {
  const top = await git(path, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || real(top.out.trim()) !== real(path)) throw new CannotSave('not a copy')
  const main = await mainCheckoutOf(path)
  const dest = join(rescueDir, label)
  let noted = false
  const noteDest = async (): Promise<void> => {
    found.folder = rescueDir
    if (noted || !opts.write) return
    noted = true
    ignoreFromAgents(c.projectPath)
    await mkdir(rescueDir, { recursive: true, mode: 0o700 })
    keepOutOfGit(c.projectPath)
    await writeFile(
      join(rescueDir, 'README.txt'),
      `Saved by Superagent when the agent "${c.title}"${c.ticket != null ? ` (#${c.ticket})` : ''} was cleared.\nFiles keep their folder layout. Nothing here is needed unless you want it back.\n`
    )
  }
  const ctx: Ctx = { write: opts.write, found, dest, main, noteDest, label }

  // 1. Commits: on main already (also squash-merged), or saved on a branch of their own.
  const merged = await isMerged(path)
  if (merged === null) throw new CannotSave('no main to compare with')
  if (merged || (await contentOnMain(path))) {
    found.onMain = true
    found.details.push(`${label ? `${label}: ` : ''}its commits are already in main`)
  } else {
    const bases = await basesOf(path)
    const base = bases[0]
    const count = (await git(path, ['rev-list', '--count', `${base}..HEAD`])).out.trim()
    const subj = await git(path, ['log', '--format=%s', '-n', '5', `${base}..HEAD`])
    const names = await git(path, ['diff', '--name-only', `${base}...HEAD`])
    const n = Number(count) || 1
    found.changes += n
    found.files += names.out.split('\n').filter(Boolean).length
    found.work = true
    for (const s of subj.out.split('\n').filter(Boolean)) found.details.push(`Change: ${s}`)
    for (const f of names.out.split('\n').filter(Boolean).slice(0, 12))
      found.details.push(`File: ${f}`)
    const name = rescueName(c.ticket, c.title) + (label ? `-${label}` : '')
    if (opts.write) {
      const made = await rescueBranch(path, name)
      if (!made) throw new CannotSave('could not save the commits')
      found.branches.push(made)
      found.details.push(`Saved on the branch ${made} in ${label || 'your project'}`)
    } else {
      found.branches.push(name)
      found.details.push(`Would be saved on the branch ${name} in ${label || 'your project'}`)
    }
  }

  // 2. Uncommitted work: a patch for what git tracks, copies for the rest.
  const st = await git(path, ['status', '--porcelain=v1', '-z', '-uall'])
  if (st.code !== 0) throw new CannotSave('git could not say')
  const parts = st.out.split('\0').filter(Boolean)
  const tracked: string[] = []
  const untracked: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    const xy = line.slice(0, 2)
    const rel = line.slice(3)
    if (/[RC]/.test(xy)) i++
    if (xy === '??') untracked.push(rel)
    else if (xy !== '!!') tracked.push(rel)
  }
  if (tracked.length) {
    found.work = true
    found.files += tracked.length
    for (const t of tracked.slice(0, 12)) found.details.push(`Unsaved edit: ${t}`)
    found.folder = rescueDir
    if (opts.write) {
      const diff = await git(path, ['diff', 'HEAD', '--binary'], 128 * 1024 * 1024)
      if (diff.code !== 0) throw new CannotSave('could not read its edits')
      await ctx.noteDest()
      await mkdir(dest, { recursive: true, mode: 0o700 })
      await writeFile(join(dest, 'unsaved-edits.patch'), diff.out)
    }
  }
  // A link or build output git lists as new (a symlinked node_modules) is not somebody's work.
  for (const u of unsavedIgnored(untracked)) await savePath(ctx, path, u, true)

  // 3. Ignored files (settings, local data): the same as in the project, or saved.
  const ign = await git(path, [
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory'
  ])
  if (ign.code !== 0) throw new CannotSave('git could not say')
  const listed = unsavedIgnored(ign.out.split('\0').filter(Boolean))
  const left = listed.length ? await undocumented(path, listed) : []
  for (const rel of left) await savePath(ctx, path, rel, false)
}

async function saveAgent(c: BulkCandidate, opts: TriageOptions): Promise<{ found: Found }> {
  const wt = resolve(c.cwd!.trim())
  const found: Found = {
    files: 0,
    changes: 0,
    work: false,
    onMain: false,
    same: 0,
    copied: 0,
    details: [],
    budget: { files: 0, bytes: 0 },
    lost: [],
    branches: [],
    folder: null
  }
  const rescueDir = join(c.projectPath, '.superagent', 'from-agents', `${basename(wt)}-unsaved`)
  // Each part on its own: one that cannot be saved is said in `lost`, the others are still saved.
  const part = async (what: string, f: () => Promise<void>): Promise<void> => {
    try {
      await f()
    } catch (e) {
      found.lost.push(`${what}: ${e instanceof CannotSave ? e.message : 'could not be read'}`)
    }
  }
  const set = isRepoSet(wt)
  const listed = set ? readSetMembers(wt) : [{ name: '', path: wt }]
  if (!listed) found.lost.push('its folder: could not be read')
  const members = listed ?? []
  if (!members.length && !set) found.lost.push('its folder: no repo in it')
  for (const m of members)
    await part(m.name || 'its folder', () => saveMember(c, m.name, m.path, rescueDir, opts, found))
  if (set) {
    // Loose things at the top of a copy of several repos: compared with the project's own top.
    const ctx: Ctx = {
      write: opts.write,
      found,
      dest: rescueDir,
      main: c.projectPath,
      noteDest: async () => {
        found.folder = rescueDir
        if (!opts.write) return
        ignoreFromAgents(c.projectPath)
        await mkdir(rescueDir, { recursive: true, mode: 0o700 })
        keepOutOfGit(c.projectPath)
      }
    }
    for (const rel of looseUnsaved(wt)) {
      const name = rel.replace(/\/+$/, '')
      // A worktree the agent made itself (fe-release of songpush-frontend, #109): a repo of its
      // own, saved as one (commits on a rescue branch, edits as a patch), never walked file by file.
      if (await isWorktree(join(wt, name)))
        await part(name, () => saveMember(c, name, join(wt, name), rescueDir, opts, found))
      else await part(name, () => savePath(ctx, wt, rel, false))
    }
  }
  return { found }
}

/** A folder that is a git worktree (its `.git` is a file pointing at its repo). */
async function isWorktree(path: string): Promise<boolean> {
  try {
    return (await lstat(join(path, '.git'))).isFile()
  } catch {
    return false
  }
}

const item = (
  c: { chatId: string },
  verdict: TriageItem['verdict'],
  words: string,
  details: string[] = [],
  recommend?: TriageItem['recommend']
): TriageItem => ({
  chatId: c.chatId,
  verdict,
  words,
  details,
  ...(recommend ? { recommend } : {})
})

/** Said to stay, so it does (conductor-bulk-flow.ts hands it to the delete). */
const staying = (i: TriageItem, folderStays: FolderStays): TriageItem => ({ ...i, folderStays })

/** An agent the check did not get through: nothing of it was saved, so its folder stays. */
export const unchecked = (chatId: string): TriageItem =>
  staying(
    item({ chatId }, 'clear', lostWords(['its folder: could not be checked, so it stays on disk'])),
    'unknown'
  )

/** Only the chat goes, the folders stay: nothing for the person to decide. */
const CHAT_ONLY = ['edited-shared', 'project-folder', 'outside-worktrees', 'link']

async function triageOne(
  db: Database.Database,
  c: BulkCandidate,
  ctx: Awaited<ReturnType<typeof bulkContext>>,
  deps: Deps,
  opts: TriageOptions
): Promise<TriageItem> {
  const look = await lookBulk(db, c, ctx, deps, true)
  const v = look.verdict
  if (v.safe) return item(c, 'clear', 'Nothing is lost.')
  // Only an agent working right now stays: anything else goes when the person says Delete
  // (2026-12-15). What could be saved is saved first; what could not is said in one line.
  if (v.reason === 'running') return item(c, 'keep', keepWords('running'))
  if (CHAT_ONLY.includes(v.reason))
    return staying(item(c, 'clear', 'Only the chat goes; your folders are not touched.'), 'other')
  if (v.reason === 'shared')
    return staying(
      item(c, 'clear', 'Only the chat goes; another chat still uses its folder, so it stays.'),
      'shared'
    )
  if (look.facts?.useUnknown)
    return staying(
      item(
        c,
        'clear',
        "Only the chat goes; its folder stays: the Mac couldn't tell whether another chat works there."
      ),
      'unknown'
    )
  if (v.reason !== 'dirty' && v.reason !== 'unmerged')
    return staying(
      item(c, 'clear', lostWords(['its folder: could not be read, so it stays on disk']), [
        `Folder: ${c.cwd ?? 'none'}`
      ]),
      'unknown'
    )
  const f = (await saveAgent(c, opts)).found
  const details = [...f.lost.map((l) => `Not saved: ${l}`), ...f.details]
  if (f.work) {
    const words = askWords(
      { files: f.files, changes: f.changes },
      savedWhere(f.branches, f.folder && relative(c.projectPath, f.folder))
    )
    return item(
      c,
      'ask',
      f.lost.length ? `${words} ${lostWords(f.lost)}` : words,
      details,
      'delete'
    )
  }
  if (f.lost.length) return item(c, 'clear', lostWords(f.lost), details)
  const words = f.copied
    ? 'Its settings files were saved first.'
    : f.same
      ? 'Its files are already in your project folder.'
      : 'Its work is already on main.'
  return item(c, 'clear', words, details)
}

/**
 * Settles the agents a delete dialog flagged. One at a time, niced git, yielding between agents so
 * the app never freezes. Nothing is deleted here.
 */
export async function triageAgents(
  db: Database.Database,
  workspaceId: string,
  chatIds: string[],
  deps: Deps,
  opts: TriageOptions
): Promise<TriageItem[]> {
  const want = new Set(chatIds)
  const list = bulkCandidates(db, workspaceId).filter((c) => want.has(c.chatId))
  const ctx = await bulkContext(db, list, deps)
  const out: TriageItem[] = []
  for (const c of list) {
    if (opts.signal?.aborted) break
    let it: TriageItem
    try {
      it = await triageOne(db, c, ctx, deps, opts)
    } catch {
      it = unchecked(c.chatId)
    }
    out.push(it)
    opts.onProgress?.(out.length, list.length)
    await new Promise((r) => (opts.pauseMs ? setTimeout(r, opts.pauseMs) : setImmediate(r)))
  }
  return out
}
