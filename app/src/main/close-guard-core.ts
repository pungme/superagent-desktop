import { linkPathAsync } from './platform-shell'
import { execGit } from './git-read'
import { existsSync, lstatSync, readdirSync } from 'fs'
import { setTimeout as sleep } from 'timers/promises'
import { copyFile, mkdir, readlink, rename, rm, writeFile, readFile } from 'fs/promises'
import { basename, dirname, join, resolve, sep, isAbsolute } from 'path'
import { isRepoSet, readSetMembers, setMembers } from './repo-set'
import { trackChild } from './cleanup-children'
import {
  isMerged,
  isPushed,
  ignoreFromAgents,
  keepOutOfGit,
  looseUnsaved,
  rescueSuperagent,
  real,
  savedMarker,
  undocumented,
  writeSavedMarker,
  fingerprint
} from './conductor-cleanup-core'
import { basesOf, contentOnMain, mainCheckoutOf, rescueBranch } from './conductor-triage-core'
import { hasOwnCommits } from './own-commits'
import { unsavedIgnored } from '../shared/conductor-cleanup'
import { rescueName } from '../shared/conductor-triage'
import {
  askWords,
  keptReason,
  notFinishedWords,
  leftoverKind,
  saveCommitMessage,
  settledWords,
  type AskWhy,
  type CloseSettle,
  type KeptKind
} from '../shared/close-guard'

/**
 * Settles an agent's folder before anything automatic closes it (shared/close-guard.ts has the rules
 * and words). Free of Electron: tests run it on real temp repos.
 *
 * Only a copy of the agent's own (`<project>/.worktrees/<copy>`) is ever written to; the project's
 * own folder, a link, or anything outside its `.worktrees` is never touched (closing does not touch
 * it either, so the close may go). Nothing is merged, pushed or discarded. Junk is only what running
 * things makes (logs, temp files, test output). `write: false` reads and answers what it would do:
 * an instance that may not write keeps the agent open when anything needs saving.
 */

export interface CloseTarget {
  cwd: string | null
  projectPath: string
  title: string
  ticket: number | null
  reviewer: boolean
}

export interface CloseOptions {
  write: boolean
  /**
   * Never close over work of the agent's own (2026-12-09): edits not saved anywhere, or commits not on
   * main, in any repo of its folder, answers 'keep' (kept: 'unsaved' | 'unmerged') and writes nothing.
   * Only junk, pictures and what the project's own checkout has too are settled as before.
   */
  strict?: boolean
}

const GIT_TIMEOUT = 30_000
const MAX_FILES = 5_000
const MAX_BYTES = 200 * 1024 * 1024

function git(
  cwd: string,
  args: string[],
  maxBuffer = 16 * 1024 * 1024
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((res) =>
    trackChild(
      execGit(
        // Low priority where `nice` exists; Windows has none, so git runs as is there.
        process.platform === 'win32' ? 'git' : 'nice',
        process.platform === 'win32'
          ? ['-C', cwd, ...args]
          : ['-n', '19', 'git', '-C', cwd, ...args],
        { timeout: GIT_TIMEOUT, maxBuffer },
        (err, out, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
          res({ code, out: out ?? '', err: String(stderr ?? '').trim().split('\n').slice(-2).join(' ') })
        }
      )
    )
  )
}

class CannotTell extends Error {
  constructor(
    public why: AskWhy,
    public detail = ''
  ) {
    super(why)
  }
}

/** One repo's leftovers, as git sees them now. */
interface Look {
  tracked: string[]
  untracked: string[]
  /** Ignored, not rebuildable, not yet saved. */
  ignored: string[]
  merged: boolean
}

async function gitDir(path: string): Promise<string | null> {
  const r = await git(path, ['rev-parse', '--git-dir'])
  if (r.code !== 0) return null
  const d = r.out.trim()
  return isAbsolute(d) ? d : join(path, d)
}

/** Submodules that are checked out here: git answers for them only from inside. */
async function submodulesOf(path: string): Promise<string[]> {
  const index = await git(path, ['ls-files', '-s', '-z'])
  if (index.code !== 0) throw new CannotTell('unreadable')
  return index.out
    .split('\0')
    .filter((l) => l.startsWith('160000 '))
    .map((l) => l.slice(l.indexOf('\t') + 1))
    .filter((p) => existsSync(join(path, p, '.git')))
}

/** Ignored files that are not rebuildable, also those inside submodules (`lib/local.env`). */
async function allIgnored(path: string): Promise<string[]> {
  const ign = await git(path, [
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory'
  ])
  if (ign.code !== 0) throw new CannotTell('unreadable')
  const listed = unsavedIgnored(ign.out.split('\0').filter(Boolean))
  const out = listed.length ? await undocumented(path, listed) : []
  for (const sub of await submodulesOf(path))
    out.push(...(await allIgnored(join(path, sub))).map((p) => `${sub}/${p}`))
  return out
}

/** Ignored files that are not rebuildable and not saved yet. */
async function ignoredOf(path: string): Promise<string[]> {
  const ignored = await allIgnored(path)
  const saved = await savedMarker(path)
  if (!saved) return ignored
  return ignored.filter((p) => {
    const k = p.replace(/\/+$/, '')
    return !saved[k] || fingerprint(join(path, k)) !== saved[k]
  })
}

/** The uncommitted edits and new files git sees; ignored ones are not among them. */
async function changesOf(path: string): Promise<Pick<Look, 'tracked' | 'untracked'>> {
  const top = await git(path, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || real(top.out.trim()) !== real(path)) throw new CannotTell('unreadable')
  const gd = await gitDir(path)
  if (!gd) throw new CannotTell('unreadable')
  // Half way through a merge, rebase or cherry-pick: not ours to finish or to commit.
  for (const f of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'])
    if (existsSync(join(gd, f))) throw new CannotTell('conflict')
  const st = await git(path, ['status', '--porcelain=v1', '-z', '-uall'])
  if (st.code !== 0) throw new CannotTell('unreadable')
  const parts = st.out.split('\0').filter(Boolean)
  const tracked: string[] = []
  const untracked: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    const xy = line.slice(0, 2)
    const rel = line.slice(3)
    if (/[RC]/.test(xy)) i++
    if (/U|AA|DD/.test(xy)) throw new CannotTell('conflict')
    if (xy === '??') untracked.push(rel)
    else if (xy !== '!!') tracked.push(rel)
  }
  return { tracked, untracked }
}

/**
 * `reviewer`: commits the copy only stands on (its author's) are not its work (own-commits.ts), so
 * `merged` then means "no commits of its own are off main".
 */
async function look(path: string, reviewer = false): Promise<Look> {
  const { tracked, untracked } = await changesOf(path)
  const ignored = await ignoredOf(path)
  const m = await isMerged(path)
  if (m === null) throw new CannotTell('unreadable')
  const merged =
    m || (reviewer && !(await hasOwnCommits(path, await basesOf(path)))) || (await contentOnMain(path))
  return { tracked, untracked, ignored, merged }
}

const safeRel = (rel: string): boolean =>
  !!rel && !rel.startsWith('/') && !isAbsolute(rel) && !rel.split(/[\\/]/).includes('..')

async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const sa = lstatSync(a)
    const sb = lstatSync(b)
    if (sa.isSymbolicLink() || sb.isSymbolicLink())
      return sa.isSymbolicLink() && sb.isSymbolicLink() && (await readlink(a)) === (await readlink(b))
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size || sa.size > 32 * 1024 * 1024) return false
    const [x, y] = await Promise.all([readFile(a), readFile(b)])
    return x.equals(y)
  } catch {
    return false
  }
}

/** Copies `rel` from `root` into `dest`, unless it is the same in `main`. 'same' | 'copied'. */
async function saveIgnored(
  root: string,
  rel: string,
  main: string | null,
  dest: string,
  write: boolean,
  budget: { files: number; bytes: number },
  onFirstCopy: () => Promise<void>,
  /** Refuse a git repository in there, whose history this copy leaves out. */
  wholeOnly = false
): Promise<'same' | 'copied'> {
  const walk = async (p: string, r: string): Promise<'same' | 'copied'> => {
    const s = lstatSync(p)
    if (s.isDirectory()) {
      let any: 'same' | 'copied' = 'same'
      for (const e of readdirSync(p)) {
        if (e === '.git' && wholeOnly) throw new CannotTell('save-failed', `a repository in ${r}`)
        if (e === '.DS_Store' || e === '.git') continue
        if ((await walk(join(p, e), `${r}/${e}`)) === 'copied') any = 'copied'
      }
      return any
    }
    budget.files++
    budget.bytes += s.size
    if (budget.files > MAX_FILES || budget.bytes > MAX_BYTES) throw new CannotTell('too-big')
    if (main && (await sameFile(p, join(main, r)))) return 'same'
    if (!s.isFile() && !s.isSymbolicLink()) throw new CannotTell('save-failed')
    if (write) {
      await onFirstCopy()
      const to = join(dest, r)
      await mkdir(dirname(to), { recursive: true, mode: 0o700 })
      if (s.isSymbolicLink()) await linkPathAsync(await readlink(p), to).catch(() => undefined)
      else await copyFile(p, to)
    }
    return 'copied'
  }
  return walk(join(root, rel), rel)
}

/** Moves `rel` into `<root>/.superagent/left-behind/<rel>` (moved to the project with the folder). */
async function keepInSuperagent(root: string, rel: string): Promise<void> {
  const to = join(root, '.superagent', 'left-behind', rel)
  await mkdir(dirname(to), { recursive: true })
  let target = to
  for (let i = 2; existsSync(target); i++) target = `${to}.${i}`
  await rename(join(root, rel), target)
}

/** Removes a junk path the agent made: never through a link, never outside its root. */
async function removeJunk(root: string, rel: string): Promise<void> {
  const p = resolve(root, rel)
  if (!p.startsWith(resolve(root) + sep)) return
  const st = lstatSync(p)
  if (st.isSymbolicLink() || st.isFile()) await rm(p, { force: true })
  else if (st.isDirectory()) await rm(p, { recursive: true, force: true })
}

interface Tally {
  committed: number
  rescued: string | null
  copied: number
  moved: number
  removed: number
  acted: boolean
  details: string[]
}

/** Of these edits and new files, the ones that are the agent's own: the project's checkout does not have them the same. */
async function ownOf(path: string, main: string | null, l: Pick<Look, 'tracked' | 'untracked'>): Promise<string[]> {
  const differs = async (rel: string): Promise<boolean> => {
    if (!main) return true
    const clean = rel.replace(/\/+$/, '')
    const mine = join(path, clean)
    const theirs = join(main, clean)
    const haveMine = existsSync(mine)
    const haveTheirs = existsSync(theirs)
    if (!haveMine && !haveTheirs) return false
    if (haveMine !== haveTheirs) return true
    return !(await sameFile(mine, theirs))
  }
  const own: string[] = []
  for (const rel of l.tracked) if (safeRel(rel) && (await differs(rel))) own.push(rel)
  for (const u of l.untracked) {
    if (!safeRel(u.replace(/\/+$/, '')) || u.split('/').includes('.superagent')) continue
    if (leftoverKind(u, false) !== 'work') continue
    if (await differs(u)) own.push(u)
  }
  return own
}

/**
 * The edits and new files of its own nobody committed, by name. Without the ignored ones: build output and local
 * settings never reach a branch, so no review is about them. Closing still minds those (`ownWork`). Reads only;
 * throws when the folder cannot be read or stands half way through a merge.
 */
export async function uncommittedWork(path: string): Promise<string[]> {
  return ownOf(path, await mainCheckoutOf(path), await changesOf(path))
}

/**
 * What is the agent's own in one repo: tracked edits and new files the project's own checkout does not
 * have in the same form (a copy starts as the project's folder, edits and all: those are the project's,
 * not the agent's), settings files that differ from the project's, and commits not on main. Reads only.
 */
export async function ownWork(
  path: string,
  reviewer = false
): Promise<{ files: number; unmerged: boolean }> {
  const l = await look(path, reviewer)
  const main = await mainCheckoutOf(path)
  let files = (await ownOf(path, main, l)).length
  if (l.ignored.length) {
    const budget = { files: 0, bytes: 0 }
    for (const rel of l.ignored) {
      if (!safeRel(rel.replace(/\/+$/, ''))) continue
      try {
        const r = await saveIgnored(path, rel.replace(/\/+$/, ''), main, '', false, budget, async () => undefined)
        if (r === 'copied') files++
      } catch {
        files++
      }
    }
  }
  return { files, unmerged: !l.merged }
}

async function hasIdentity(path: string): Promise<boolean> {
  const r = await git(path, ['config', 'user.email'])
  return r.code === 0 && !!r.out.trim()
}

/** Copies these ignored files into `<rescueDir>/<label>` unless the project has the same; how many. */
async function copyIgnored(
  t: Pick<CloseTarget, 'projectPath' | 'title' | 'ticket'>,
  path: string,
  ignored: string[],
  rescueDir: string,
  label: string,
  wholeOnly = false,
  /** false: only see that it can be done, within the limits. */
  write = true
): Promise<number> {
  const main = await mainCheckoutOf(path)
  const dest = join(rescueDir, label)
  const budget = { files: 0, bytes: 0 }
  let copied = 0
  let noted = false
  const first = async (): Promise<void> => {
    if (noted) return
    noted = true
    ignoreFromAgents(t.projectPath)
    await mkdir(rescueDir, { recursive: true, mode: 0o700 })
    keepOutOfGit(t.projectPath)
    await writeFile(
      join(rescueDir, 'README.txt'),
      `Saved by Superagent before the agent "${t.title}"${t.ticket != null ? ` (#${t.ticket})` : ''} was closed.\nFiles keep their folder layout. Nothing here is needed unless you want it back.\n`
    )
  }
  for (const rel of ignored) {
    if (!safeRel(rel.replace(/\/+$/, ''))) continue
    const r = await saveIgnored(path, rel.replace(/\/+$/, ''), main, dest, write, budget, first, wholeOnly)
    if (r === 'copied') copied++
  }
  if (write && !(await writeSavedMarker(path, ignored))) throw new CannotTell('save-failed')
  return copied
}

/**
 * The same save for a copy that is deleted from the phone (companion/chat-delete.ts): its ignored files
 * (a .env, local data; never what can be rebuilt) go to the project's .superagent first. false: not all of
 * them could be saved, so the copy must stay. Its .superagent moves with rescueSuperagent, not here.
 */
export async function saveIgnoredFiles(
  t: Pick<CloseTarget, 'projectPath' | 'title'> & { cwd: string }
): Promise<boolean> {
  try {
    const set = isRepoSet(t.cwd)
    const members = set ? setMembers(t.cwd) : [{ name: '', path: t.cwd }]
    let rescueDir = join(t.projectPath, '.superagent', 'from-agents', `${basename(t.cwd)}-unsaved`)
    // An earlier copy of the same name may have left its own there.
    for (let i = 2; existsSync(rescueDir); i++) rescueDir = rescueDir.replace(/(-unsaved)(-\d+)?$/, `$1-${i}`)
    // All of them are counted before the first is written, so a try over the limit leaves no half copy.
    const found: { path: string; name: string; ignored: string[] }[] = []
    for (const m of members) found.push({ ...m, ignored: await ignoredOf(m.path) })
    for (const write of [false, true])
      for (const m of found)
        if (m.ignored.length)
          await copyIgnored({ ...t, ticket: null }, m.path, m.ignored, rescueDir, m.name, true, write)
    return true
  } catch (e) {
    console.error('[chat-delete] could not save the ignored files of', t.cwd, e)
    return false
  }
}

/** Folders below a checkout, at any depth and in submodules too, that hold a `.superagent` git does not have. */
async function keepsakesIn(path: string): Promise<string[]> {
  const r = await git(path, ['ls-files', '-z', '--others', '--', ':(glob)**/.superagent/**'])
  if (r.code !== 0) throw new CannotTell('unreadable')
  const out = new Set<string>()
  for (const f of r.out.split('\0').filter(Boolean)) {
    const at = f.split('/').indexOf('.superagent')
    out.add(f.split('/').slice(0, at).join('/'))
  }
  for (const sub of await submodulesOf(path))
    for (const k of await keepsakesIn(join(path, sub))) out.add(k ? `${sub}/${k}` : sub)
  return [...out]
}

/**
 * Every `.superagent` of a copy that is about to go moves to the project (rescueSuperagent), those deeper
 * than its own walk looks included. false: not all could be moved, so the copy must stay.
 */
export async function saveSuperagents(cwd: string, projectPath: string): Promise<boolean> {
  try {
    const members = isRepoSet(cwd) ? setMembers(cwd) : [{ name: '', path: cwd }]
    const also: string[] = []
    for (const m of members)
      for (const k of await keepsakesIn(m.path)) also.push([m.name, k].filter(Boolean).join('/'))
    return rescueSuperagent(cwd, projectPath, { also }).ok
  } catch (e) {
    console.error('[chat-delete] could not look for .superagent folders in', cwd, e)
    return false
  }
}

async function settleMember(
  t: CloseTarget,
  label: string,
  path: string,
  rescueDir: string,
  opts: CloseOptions,
  tally: Tally
): Promise<void> {
  // Only for the close, which leaves folder and branch where they are. The clean-up that later removes
  // the folder (not strict) still keeps every commit off main on a rescue branch, whoever made it.
  const l = await look(path, !!opts.strict && t.reviewer)
  const prefix = label ? `${label}/` : ''
  const junk: string[] = []
  const keep: string[] = []
  const work: string[] = [...l.tracked]
  for (const u of l.untracked) {
    if (!safeRel(u.replace(/\/+$/, '')) || u.split('/').includes('.superagent')) continue
    const k = leftoverKind(u, t.reviewer)
    if (k === 'junk') junk.push(u)
    else if (k === 'picture') keep.push(u)
    else work.push(u)
  }
  const needs = junk.length + keep.length + work.length + l.ignored.length > 0 || !l.merged
  if (!needs) return
  tally.acted = true
  for (const j of junk) tally.details.push(`Temporary: ${prefix}${j}`)
  for (const k of keep) tally.details.push(`Picture or note: ${prefix}${k}`)
  for (const w of work) tally.details.push(`Unsaved: ${prefix}${w}`)
  for (const i of l.ignored) tally.details.push(`Setting or data file: ${prefix}${i}`)
  if (!opts.write) {
    tally.removed += junk.length
    tally.moved += keep.length
    tally.committed += work.length
    tally.copied += l.ignored.length
    return
  }
  try {
    for (const j of junk) await removeJunk(path, j)
    for (const k of keep) await keepInSuperagent(path, k)
  } catch {
    throw new CannotTell('save-failed')
  }
  tally.removed += junk.length
  tally.moved += keep.length

  // Real work: one commit on its own branch (never merged), then a rescue branch keeps it.
  if (work.length) {
    // Tracked edits and deletions all at once (a deletion already staged has no path to name),
    // then the new files by name.
    if (l.tracked.length) {
      const u = await git(path, ['add', '-u'])
      if (u.code !== 0) throw new CannotTell('save-failed', `git add -u: ${u.code} ${u.err}`)
    }
    const fresh = work.filter((w) => !l.tracked.includes(w))
    if (fresh.length) {
      const add = await git(path, ['add', '--', ...fresh])
      if (add.code !== 0) throw new CannotTell('save-failed', `git add: ${add.code} ${add.err}`)
    }
    const id = (await hasIdentity(path))
      ? []
      : ['-c', 'user.name=Superagent', '-c', 'user.email=superagent@localhost']
    const c = await git(path, [
      ...id,
      'commit',
      '--no-verify',
      '-q',
      '-m',
      saveCommitMessage(t.ticket, t.title)
    ])
    if (c.code !== 0) throw new CannotTell('save-failed', `git commit: ${c.code} ${c.err}`)
    tally.committed += work.length
  }
  const merged = work.length ? (await isMerged(path)) || (await contentOnMain(path)) : l.merged
  if (!merged) {
    const name = rescueName(t.ticket, t.title) + (label ? `-${label}` : '')
    const made = await rescueBranch(path, name)
    if (!made) throw new CannotTell('save-failed', 'rescue branch')
    tally.rescued = made
    tally.details.push(`Kept on the branch ${made}`)
  }

  // Settings and data files: the same as the project's, or a copy in the project's .superagent.
  if (l.ignored.length) {
    tally.copied += await copyIgnored(t, path, l.ignored, rescueDir, label)
    if (tally.copied) tally.details.push(`Copies in ${rescueDir}`)
  }

  // Judged again: anything still unsaved means it could not be settled.
  const again = await look(path)
  const leftover = again.untracked.filter((u) => !u.split('/').includes('.superagent'))
  if (again.tracked.length || leftover.length || again.ignored.length) throw new CannotTell('left-dirty')
}

/** A look that could not read the folder is repeated after these pauses (a busy Mac, git's own lock). */
const LOOK_AGAIN_MS = [400, 1500]

/** `settleOnce`, and again when the folder could not be read. */
export async function settleForClose(t: CloseTarget, opts: CloseOptions): Promise<CloseSettle> {
  let s = await settleOnce(t, opts)
  for (const ms of LOOK_AGAIN_MS) {
    if (s.why !== 'unreadable') break
    await sleep(ms)
    const { acted, details } = s
    s = await settleOnce(t, opts)
    if (acted) s = { ...s, acted, details: [...details, ...s.details] }
  }
  return s
}

/**
 * Repositories at the top of a copy that are none of its worktrees: a clone the agent made, or a worktree
 * whose own repository is gone.
 */
function looseRepos(setPath: string): { name: string; path: string }[] {
  return looseUnsaved(setPath)
    .map((name) => ({ name, path: join(setPath, name) }))
    .filter(({ path }) => {
      try {
        return !!lstatSync(join(path, '.git'))
      } catch (e) {
        // Anything but "there is none": something is there that cannot be read.
        return !['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
      }
    })
}

/**
 * Settles one agent's folder before an automatic close. 'close' when nothing would be lost now (also
 * after saving), 'ask' when it could not tell, 'keep' when this instance may not write and something
 * needs saving.
 */
async function settleOnce(t: CloseTarget, opts: CloseOptions): Promise<CloseSettle> {
  const ok = (words: string, details: string[] = [], acted = false): CloseSettle => ({
    verdict: 'close',
    words,
    details,
    acted
  })
  const cwd = t.cwd?.trim() ? resolve(t.cwd.trim()) : null
  if (!cwd) return ok('It has no folder of its own.')
  let st
  try {
    st = lstatSync(cwd)
  } catch {
    return ok('Its folder is already gone.')
  }
  // Closing never touches a folder that is not its own copy: nothing there can be lost by it.
  const projectReal = real(t.projectPath) ?? resolve(t.projectPath)
  const parentReal = real(dirname(cwd))
  const own =
    !st.isSymbolicLink() &&
    basename(dirname(cwd)) === '.worktrees' &&
    parentReal !== null &&
    dirname(parentReal) === projectReal
  if (!own) return ok('It works in a folder that closing does not touch.')
  const rescueDir = join(t.projectPath, '.superagent', 'from-agents', `${basename(cwd)}-unsaved`)
  const tally: Tally = {
    committed: 0,
    rescued: null,
    copied: 0,
    moved: 0,
    removed: 0,
    acted: false,
    details: []
  }
  try {
    const set = isRepoSet(cwd)
    // None: it holds only links, so it changed nothing (worktrees it never touched become links again).
    const members = set ? readSetMembers(cwd) : [{ name: '', path: cwd }]
    if (!members) throw new CannotTell('unreadable')
    const beside = set ? looseRepos(cwd) : []
    if (opts.strict) {
      const kept = await keptWork(members, beside, t.reviewer)
      if (kept) return kept
    } else for (const r of beside) await readable(r.path)
    for (const m of members) await settleMember(t, m.name, m.path, rescueDir, opts, tally)
    if (set) {
      // Loose things at the top of a copy of several repos: kept in its .superagent.
      // A repository beside them was looked at above; a close leaves it where it is.
      const stays = new Set(opts.strict ? beside.map((r) => r.name) : [])
      const looseNow = (): string[] => looseUnsaved(cwd).filter((n) => !stays.has(n))
      const loose = looseNow()
      if (loose.length) {
        tally.acted = true
        for (const n of loose) tally.details.push(`Loose: ${n}`)
        if (opts.write) {
          try {
            for (const n of loose) await keepInSuperagent(cwd, n)
          } catch {
            throw new CannotTell('save-failed')
          }
          if (looseNow().length) throw new CannotTell('left-dirty')
        }
        tally.moved += loose.length
      }
    }
  } catch (e) {
    const why: AskWhy = e instanceof CannotTell ? e.why : 'unreadable'
    const more = e instanceof CannotTell ? e.detail : String(e)
    return {
      verdict: 'ask',
      why,
      words: `It stays open: ${askWords(why)}.`,
      details: [...tally.details, `Why: ${why}`, ...(more ? [`Because: ${more}`] : [])],
      acted: tally.acted
    }
  }
  if (tally.acted && !opts.write)
    return {
      verdict: 'keep',
      words: 'It stays open: its folder has unsaved work and this run may not save it.',
      details: tally.details,
      acted: true
    }
  return ok(settledWords(tally), tally.details, tally.acted)
}


const cannotRead = (e: unknown): boolean => !(e instanceof CannotTell) || e.why === 'unreadable'

/** Throws only when the repository cannot be read. */
async function readable(path: string): Promise<void> {
  await changesOf(path).catch((e: unknown) => {
    if (cannotRead(e)) throw e
  })
}

/** What a repository the agent made itself holds: there is no checkout of the project's to compare it with. */
async function looseWork(path: string): Promise<{ files: number; unmerged: boolean }> {
  const l = await changesOf(path)
  const files = [...l.tracked, ...l.untracked.filter((u) => leftoverKind(u, false) !== 'junk')].length
  // A worktree of a real repository: that one's main says it. A clone's own main holds its commits whatever
  // became of them, so there the remote says it; one without a remote has nowhere to land.
  if (lstatSync(join(path, '.git')).isFile()) return { files, unmerged: !(await look(path)).merged }
  const remotes = await git(path, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes'])
  const pushed = remotes.code !== 0 ? null : !remotes.out.trim() || (await isPushed(path))
  if (pushed === null) throw new CannotTell('unreadable')
  return { files, unmerged: !pushed }
}

/**
 * The strict look over all repos of a folder: 'keep' with the words when real work of its own is left.
 * One that cannot be read never hides what another holds, nor its own edits when git could still list those.
 */
async function keptWork(
  members: { name: string; path: string }[],
  beside: { name: string; path: string }[],
  reviewer: boolean
): Promise<CloseSettle | null> {
  const unsaved: { name: string; n: number }[] = []
  const unmerged: { name: string; n: number }[] = []
  let unread: unknown = null
  const add = async (
    name: string,
    work: () => Promise<{ files: number; unmerged: boolean }>,
    edits: () => Promise<number>
  ): Promise<void> => {
    let w: { files: number; unmerged: boolean }
    try {
      w = await work()
    } catch (e) {
      if (!cannotRead(e)) throw e
      unread ??= e
      w = {
        files: await edits().catch((again: unknown) => {
          if (!cannotRead(again)) throw again
          return 0
        }),
        unmerged: false
      }
    }
    if (w.files) unsaved.push({ name, n: w.files })
    if (w.unmerged) unmerged.push({ name, n: 0 })
  }
  for (const m of members)
    await add(m.name, () => ownWork(m.path, reviewer), async () => (await uncommittedWork(m.path)).length)
  for (const r of beside)
    await add(r.name, () => looseWork(r.path), async () => {
      const l = await changesOf(r.path)
      return l.tracked.length + l.untracked.length
    })
  const kind: KeptKind | null = unsaved.length ? 'unsaved' : unmerged.length ? 'unmerged' : null
  if (!kind) {
    if (unread) throw unread
    return null
  }
  const repos = kind === 'unsaved' ? unsaved : unmerged
  return {
    verdict: 'keep',
    kept: kind,
    kinds: [...(unsaved.length ? (['unsaved'] as const) : []), ...(unmerged.length ? (['unmerged'] as const) : [])],
    words: notFinishedWords(kind, keptReason(kind, repos)),
    details: repos.map((r) => `${kind}: ${r.name || 'folder'}${r.n ? ` (${r.n} files)` : ''}`),
    acted: false
  }
}
