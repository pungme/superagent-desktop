import { execGit } from './git-read'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'fs'
import { join, resolve, sep } from 'path'
import { trackChild } from './cleanup-children'
import { isDirty, isPushed, rescueSuperagent } from './conductor-cleanup-core'
import { isShellFolder, metaOf, removeMetaOf, removeShellFolder } from './leftover-folder'
import { isRepoSet, looseEntries, setMembers } from './repo-set'

/**
 * The sweep of every project's `.worktrees` for what agents left behind (2026-11-30: 142 folders of
 * links and a clean 2.7 GB worktree whose agent was long gone, on one Mac). Free of Electron: the
 * wiring (schedule, Conductor line, log, test gates) is in conductor-cleanup.ts.
 *
 * It looks at folders NO chat uses any more (the fast layer handles a finished agent's own folder),
 * and removes:
 * - a copy that holds nothing but links (no .git, no worktree): there is no work in it;
 * - a copy whose every worktree is clean (nothing uncommitted, untracked or unsaved-ignored) and
 *   whose HEAD is on the remote main (`origin/HEAD`, else origin/main or origin/master) or pushed to
 *   a remote branch, through chat-copy's removeCopy (the branch stays), after a real .superagent in
 *   it was moved to the project;
 * - a `wt-*.json` whose folder is gone.
 * A folder with uncommitted changes or commits not on the remote main is kept and reported, never
 * removed. So is anything young (MIN_AGE_MS: a copy is cut a moment before its chat records it),
 * anything a process works in, a link, and anything git cannot answer for.
 */

/** A folder this young is left alone: its chat may not have recorded it yet. */
export const MIN_AGE_MS = 60 * 60_000

export interface SweepDeps {
  now: () => number
  /** Every project the app knows. */
  projects: () => { workspaceId: string; path: string }[]
  /** Every chat's working folder (any chat, any state). */
  chatCwds: () => string[]
  /** No chat works in it now (folder-use.ts): asked again right before a folder goes. */
  free: (path: string) => boolean
  /** Working folders of every process (null: could not look, and the run does nothing). */
  cwdsInUse: () => Promise<string[] | null>
  /** chat-copy's guarded removal of a worktree or copy, with its branch. */
  removeCopy: (
    projectPath: string,
    wtPath: string,
    opts?: { keepBranch?: boolean }
  ) => Promise<boolean>
  /** Remove worktrees too, not only folders of links (off when the person turned cleanup off). */
  worktrees: boolean
  /** The cleanup's own e2e: only paths that pass are looked at. */
  allowPath?: (path: string) => boolean
  log?: (line: string) => void
}

export type SweepKeptReason = 'unsaved' | 'unmerged'

export interface SweepResult {
  workspaceId: string
  projectPath: string
  /** Folders of links removed. */
  shells: string[]
  /** Worktrees (or copies of worktrees) removed, with their branch. */
  worktrees: { path: string; branch: string | null }[]
  /** Lone `.json` files removed. */
  metas: number
  /** Entries `git worktree prune` dropped (their folder was already gone). */
  pruned: number
  /** Left in place: work nobody has landed. */
  kept: { path: string; branch: string | null; reason: SweepKeptReason }[]
}

const GIT_TIMEOUT = 20_000

function git(cwd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((res) =>
    trackChild(
      execGit(
        'git',
        ['-C', cwd, ...args],
        { timeout: GIT_TIMEOUT, maxBuffer: 8 * 1024 * 1024 },
        (err, out) =>
          res({
            code: err ? (typeof err.code === 'number' ? err.code : null) : 0,
            out: out ?? ''
          })
      )
    )
  )
}

const real = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/** The remote's main branch as git knows it here: origin/HEAD, else origin/main / origin/master. */
async function remoteMain(wt: string): Promise<string | null> {
  const head = await git(wt, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const tries = head.code === 0 && head.out.trim() ? [head.out.trim()] : []
  tries.push('origin/main', 'origin/master')
  for (const ref of tries) {
    if ((await git(wt, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0)
      return ref
  }
  return null
}

/** Is every commit of HEAD on the remote main? null when there is no remote main or git failed. */
export async function onRemoteMain(wt: string): Promise<boolean | null> {
  const ref = await remoteMain(wt)
  if (!ref) return null
  const anc = await git(wt, ['merge-base', '--is-ancestor', 'HEAD', ref])
  if (anc.code === 0) return true
  if (anc.code !== 1) return null
  // Landed by a rebase or cherry-pick: every commit has an equivalent there.
  const ch = await git(wt, ['cherry', ref, 'HEAD'])
  const lines = ch.out.split('\n').filter(Boolean)
  return ch.code === 0 && lines.length > 0 && lines.every((l) => l.startsWith('-'))
}

async function branchOf(wt: string): Promise<string | null> {
  const r = await git(wt, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return r.code === 0 && r.out.trim() && r.out.trim() !== 'HEAD' ? r.out.trim() : null
}

/** The newest change to a folder or its .json. */
function ageOf(path: string, now: number): number {
  let t = 0
  for (const p of [path, metaOf(path)]) {
    try {
      t = Math.max(t, lstatSync(p).mtimeMs)
    } catch {
      // none
    }
  }
  return now - t
}

const under = (dir: string, p: string): boolean => p === dir || p.startsWith(dir + sep)

/** A copy that is a worktree of a single repo: its `.git` is a file pointing at the repo. */
function isWorktree(path: string): boolean {
  try {
    return lstatSync(join(path, '.git')).isFile()
  } catch {
    return false
  }
}

/** The project's repos: the folder itself, or (a folder of several) each child with a `.git`. */
export function reposOf(projectPath: string): string[] {
  if (existsSync(join(projectPath, '.git'))) return [projectPath]
  try {
    return readdirSync(projectPath, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          existsSync(join(projectPath, e.name, '.git'))
      )
      .map((e) => join(projectPath, e.name))
  } catch {
    return []
  }
}

/**
 * `git worktree prune` in every repo of the project: drops git's records of worktrees whose folder is
 * gone (removed by hand, by an agent, by an older cleanup). Never a folder, a branch or a commit.
 * Returns how many records went. Not in a repo with a record whose folder is still there and only lost its
 * `.git` file: that record (its index, its newest commits) is all that is left to read the folder with.
 */
export async function pruneRepos(
  projectPath: string,
  log?: (line: string) => void
): Promise<number> {
  let n = 0
  for (const repo of reposOf(projectPath)) {
    // git says what it pruned on stderr only: count the records before and after.
    const count = async (): Promise<number | null> => {
      const r = await git(repo, ['worktree', 'list', '--porcelain'])
      return r.code === 0 ? r.out.split('\n').filter((l) => l.startsWith('worktree ')).length : null
    }
    const before = await count()
    if (before == null) continue
    const all = await git(repo, ['worktree', 'list', '--porcelain'])
    const lost = all.out.split('\n\n').flatMap((w) => {
      const at = /^worktree (.+)$/m.exec(w)?.[1]
      return at && /^prunable/m.test(w) && existsSync(at) ? [at] : []
    })
    if (all.code !== 0 || lost.length) {
      log?.(`sweep: pruned nothing in ${repo}: ${lost.join(', ') || 'git could not list its worktrees'} cannot be read`)
      continue
    }
    if ((await git(repo, ['worktree', 'prune'])).code !== 0) continue
    const gone = before - ((await count()) ?? before)
    if (gone > 0) log?.(`sweep: pruned ${gone} stale worktree record(s) in ${repo}`)
    n += Math.max(0, gone)
  }
  return n
}

/** Sweep one project's `.worktrees`. */
export async function sweepProject(
  workspaceId: string,
  projectPath: string,
  ctx: { used: string[]; cwds: string[] },
  deps: SweepDeps
): Promise<SweepResult> {
  const out: SweepResult = {
    workspaceId,
    projectPath,
    shells: [],
    worktrees: [],
    metas: 0,
    pruned: 0,
    kept: []
  }
  const allow = (p: string): boolean => !deps.allowPath || deps.allowPath(p)
  if (allow(projectPath)) out.pruned = await pruneRepos(projectPath, deps.log)
  const holder = join(projectPath, '.worktrees')
  try {
    if (!lstatSync(holder).isDirectory()) return out
  } catch {
    return out
  }
  if (!allow(projectPath)) return out
  const log = deps.log ?? (() => undefined)
  const names = readdirSync(holder)
  for (const name of names) {
    const path = join(holder, name)
    if (!allow(path)) continue
    // A lone wt-*.json whose copy is gone.
    if (name.startsWith('wt-') && name.endsWith('.json')) {
      const folder = path.slice(0, -'.json'.length)
      if (!existsSync(folder) && ageOf(folder, deps.now()) >= MIN_AGE_MS) {
        removeMetaOf(folder)
        if (!existsSync(path)) out.metas++
      }
      continue
    }
    let st
    try {
      st = lstatSync(path)
    } catch {
      continue
    }
    if (st.isSymbolicLink() || !st.isDirectory()) continue
    const here = real(path)
    // A chat still works here (its agent may be finished: that is the fast layer's call).
    if (ctx.used.some((u) => under(path, u) || under(here, u))) continue
    if (ageOf(path, deps.now()) < MIN_AGE_MS) continue
    if (ctx.cwds.some((c) => under(here, c) || under(path, c))) {
      log(`sweep: kept ${path}: a process works in it`)
      continue
    }

    if (!deps.free(path)) {
      log(`sweep: kept ${path}: another chat works there, or the Mac cannot tell`)
      continue
    }

    if (isShellFolder(path)) {
      if (removeShellFolder(path)) {
        out.shells.push(path)
        log(`sweep: removed folder of links ${path}`)
      }
      continue
    }

    // Worktrees: a single repo's, or a copy holding worktrees of several.
    const members = isWorktree(path)
      ? [path]
      : isRepoSet(path)
        ? setMembers(path).map((m) => m.path)
        : []
    const loose = isRepoSet(path) ? looseEntries(path).filter((n) => n !== '.superagent') : []
    if (!members.length && !loose.length && isRepoSet(path)) {
      // Links and a real .superagent only: move that to the project, then it is a shell.
      const r = rescueSuperagent(path, projectPath)
      if (r.ok && removeShellFolder(path)) {
        out.shells.push(path)
        log(
          `sweep: removed folder of links ${path}${r.moved ? `; .superagent moved to ${r.moved}` : ''}`
        )
      }
      continue
    }
    if (!members.length) {
      if (loose.length) {
        out.kept.push({ path, branch: null, reason: 'unsaved' })
        log(`sweep: kept ${path}: files of its own (${loose.slice(0, 5).join(', ')})`)
      }
      continue
    }
    if (!deps.worktrees) continue
    const branch = await branchOf(members[0])
    if (loose.length) {
      out.kept.push({ path, branch, reason: 'unsaved' })
      log(`sweep: kept ${path}: files of its own (${loose.slice(0, 5).join(', ')})`)
      continue
    }
    let reason: SweepKeptReason | 'unknown' | null = null
    for (const m of members) {
      const dirty = await isDirty(m)
      if (dirty === null) reason ??= 'unknown'
      else if (dirty) {
        reason = 'unsaved'
        break
      }
      const merged = await onRemoteMain(m)
      // Not on main but pushed to its branch: the branch stays, so nothing is lost either.
      const safe = merged === false ? await isPushed(m) : merged
      if (safe === null) reason ??= 'unknown'
      else if (!safe) reason = 'unmerged'
    }
    if (reason === 'unknown') {
      log(`sweep: left ${path}: git could not say (no remote main?)`)
      continue
    }
    if (reason) {
      out.kept.push({ path, branch, reason })
      log(`sweep: kept ${path} (${branch ?? 'no branch'}): ${reason}`)
      continue
    }
    // Git took its time: a chat may have come to work here.
    if (!deps.free(path)) continue
    const r = rescueSuperagent(path, projectPath)
    if (!r.ok) {
      log(`sweep: left ${path}: could not move its .superagent`)
      continue
    }
    // The branch stays: its commits are on main, and nothing of it is deleted unasked.
    const ok = await deps.removeCopy(projectPath, path, { keepBranch: true })
    if (ok && !existsSync(path)) {
      out.worktrees.push({ path, branch })
      log(
        `sweep: removed worktree ${path} (${branch ?? 'no branch'}), on the remote main and clean`
      )
    } else log(`sweep: could not remove ${path}`)
  }
  return out
}

/** Sweep every project. Nothing happens when the processes' folders cannot be read. */
export async function sweepAll(deps: SweepDeps): Promise<SweepResult[]> {
  const cwds = await deps.cwdsInUse()
  if (cwds === null) {
    deps.log?.('sweep: skipped, could not read which folders processes work in')
    return []
  }
  const used = [
    ...new Set(
      deps
        .chatCwds()
        .filter(Boolean)
        .flatMap((c) => [resolve(c), real(c)])
    )
  ]
  const seen = new Set<string>()
  const out: SweepResult[] = []
  for (const p of deps.projects()) {
    if (!p.path) continue
    const key = real(p.path)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(await sweepProject(p.workspaceId, p.path, { used, cwds }, deps))
  }
  return out
}

/** The one quiet line for a project's Conductor chat; null when there is nothing to say. */
export function sweepLine(r: SweepResult, keptChanged: boolean): string | null {
  const parts: string[] = []
  const n = r.shells.length
  if (n) parts.push(`${n} empty agent folder${n === 1 ? '' : 's'} (links only)`)
  if (r.worktrees.length) {
    const names = r.worktrees.map(
      (w) => `${w.path.split('/').pop()}${w.branch ? `, ${w.branch}` : ''}`
    )
    parts.push(
      `${r.worktrees.length} old worktree${r.worktrees.length === 1 ? '' : 's'} already on main (${list(names)})`
    )
  }
  const said = parts.length ? `Cleaned up ${parts.join(' and ')} that no agent uses any more.` : ''
  let keep = ''
  if (keptChanged && r.kept.length) {
    const kept = r.kept.map(
      (k) =>
        `${k.path.split('/').pop()}${k.branch ? ` (${k.branch})` : ''}: ${k.reason === 'unsaved' ? 'uncommitted changes' : 'commits not on main'}`
    )
    keep = `Kept ${r.kept.length} folder${r.kept.length === 1 ? '' : 's'} no agent uses, with work not on main: ${list(kept)}.`
  }
  return [said, keep].filter(Boolean).join(' ') || null
}

const list = (xs: string[]): string =>
  xs.length <= 4 ? xs.join('; ') : `${xs.slice(0, 4).join('; ')}; +${xs.length - 4} more`

/** What identifies the kept list, to say it only when it changes. */
export const keptSig = (r: SweepResult): string =>
  r.kept
    .map((k) => `${k.path}:${k.reason}`)
    .sort()
    .join('|')
