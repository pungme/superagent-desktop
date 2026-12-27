import { createHash } from 'crypto'
import { existsSync, lstatSync, rmSync } from 'fs'
import { join } from 'path'
import { execGit } from '../git-read'
import { mergeCopy, removeCopy, unkeptWork } from '../chat-copy'
import { whileDeleting } from '../chat-stop'
import { changedSince, gitBranch, gitBranches, readWorktreeBase, strandedRepos } from '../files'
import { isRepoSet, looseEntries, setMembers } from '../repo-set'
import { isHomeBranch } from '../../shared/other-branches'
import { keepErrorText } from '../../shared/keep-words'
import { inWorktree, worktreeProject } from '../../shared/worktree-path'
import type {
  WireBranchLoss,
  WireChatChanges,
  WireKeepResult,
  WireThrowResult
} from '../../shared/companion-protocol'

/**
 * A plain chat's changes from the phone (lists.changes / keepChanges / throwChanges): the same Keep and
 * Throw away as the chat's menu on the Mac, but the chat stays. After either, its copy starts again from
 * the branch it was cut from, so what it does next is again only what is new.
 *
 * Nothing is thrown away that the person was not shown: the phone sends back the `rev` it showed, and an
 * agent that wrote meanwhile makes it another one.
 */

/** The most files named; the rest is a number. */
const MAX_FILES = 200
const MAX_COMMITS = 20

const git = (args: string[], cwd: string): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolve) =>
    execGit('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({
        code: err ? Number((err as { code?: unknown }).code) || 1 : 0,
        out: String(stdout ?? ''),
        err: String(stderr ?? '').trim()
      })
    )
  )

interface Part {
  /** The repo's folder name in a copy of several, else ''. */
  name: string
  path: string
  repo: string
}

const partsOf = (cwd: string): Part[] =>
  isRepoSet(cwd) ? setMembers(cwd) : [{ name: '', path: cwd, repo: worktreeProject(cwd) }]

const baseOf = async (p: Part): Promise<string | null> =>
  (await readWorktreeBase(p.path)) ?? gitBranch(p.repo)

type Change = { path: string; how: 'added' | 'changed' | 'deleted' }

/** `git diff --name-status --no-renames -z`: a letter, then the path. */
function changesIn(out: string): Change[] {
  const bits = out.split('\0')
  const found: Change[] = []
  for (let i = 0; i + 1 < bits.length; i += 2) {
    const how = bits[i] === 'A' ? 'added' : bits[i] === 'D' ? 'deleted' : 'changed'
    found.push({ path: bits[i + 1], how })
  }
  return found
}

const stamp = (path: string): string => {
  try {
    const s = lstatSync(path)
    return `${s.size}:${s.mtimeMs}`
  } catch {
    return 'gone'
  }
}

/** What a chat's copy holds that is not in the project. */
export async function chatChanges(cwd: string): Promise<WireChatChanges> {
  const parts = partsOf(cwd)
  const work = await unkeptWork(worktreeProject(cwd), cwd)
  const files: Change[] = []
  const rev = createHash('sha256')
  let commits = 0
  let base: string | null = null
  for (const p of parts) {
    const from = await baseOf(p)
    base ??= from
    const at = (await git(['rev-parse', 'HEAD'], p.path)).out.trim()
    rev.update(JSON.stringify([p.name, from, at]))
    const fork = from ? await git(['merge-base', from, 'HEAD'], p.path) : null
    const since = fork?.code === 0 ? fork.out.trim() : 'HEAD'
    const [diff, fresh, ahead] = await Promise.all([
      git(['diff', '--name-status', '--no-renames', '-z', since], p.path),
      git(['ls-files', '--others', '--exclude-standard', '-z'], p.path),
      git(['rev-list', '--count', `${since}..HEAD`], p.path)
    ])
    commits += Number(ahead.out.trim()) || 0
    const here = [
      ...changesIn(diff.out),
      ...fresh.out
        .split('\0')
        .filter(Boolean)
        .map((path): Change => ({ path, how: 'added' }))
    ]
    for (const c of here) {
      rev.update(JSON.stringify([c, stamp(join(p.path, c.path))]))
      files.push({ ...c, path: p.name ? `${p.name}/${c.path}` : c.path })
    }
  }
  if (isRepoSet(cwd))
    for (const name of looseEntries(cwd)) {
      rev.update(JSON.stringify([name, stamp(join(cwd, name))]))
      files.push({ path: name, how: 'added' })
    }
  return {
    // Commits that change nothing against the project are nothing to keep, nor to lose.
    state: work.state === 'changes' && !files.length && !commits ? 'none' : work.state,
    base,
    commits,
    files: files.slice(0, MAX_FILES),
    total: files.length,
    ...(work.repos.length ? { repos: work.repos } : {}),
    rev: rev.digest('hex').slice(0, 16),
    ...(work.state === 'unknown'
      ? {
          why: work.baseGone
            ? `The branch this chat was started from, "${work.baseGone}", no longer exists, so the Mac can't tell what is new in the chat.`
            : "The Mac couldn't read this chat's copy of the project."
        }
      : {})
  }
}

const OTHER = "This chat's changes are already being kept, or the chat is being deleted."

/** Keep: one change in the project for each repo the chat changed, as on the Mac. A clash changes nothing. */
export async function keepChanges(
  chatId: string,
  cwd: string,
  title: string | null | undefined
): Promise<WireKeepResult> {
  // Messages for the chat wait meanwhile, and go on in the same copy.
  const r = await whileDeleting(chatId, async (): Promise<WireKeepResult> => {
    const t = title?.trim()
    const res = await mergeCopy(
      worktreeProject(cwd),
      cwd,
      t && t !== 'New chat' ? t : 'Keep chat changes',
      { cleanup: false }
    )
    if (!res.ok && res.reason !== 'nothing')
      return {
        kept: false,
        why: keepErrorText(res.reason, res.detail, res),
        ...(res.reason === 'conflict'
          ? { clash: true, ...(res.repo ? { repo: res.repo } : {}) }
          : {})
      }
    let late = false
    for (const tip of res.tips ?? []) {
      if (await changedSince(tip.path, tip.tip)) {
        late = true
        continue
      }
      // All of it is in the project: start again from there. `--keep` stops rather than touch an edit.
      const p = partsOf(cwd).find((x) => x.path === tip.path)
      const base = p && (await baseOf(p))
      if (base) await git(['reset', '--keep', base], tip.path)
    }
    if (late) return { kept: false, why: keepErrorText('late') }
    return res.ok
      ? { kept: true, ...(res.repos?.length ? { repos: res.repos } : {}) }
      : { kept: true, nothing: true }
  })
  return r ?? { kept: false, why: OTHER }
}

/** Throw away what the person was shown (`rev`), and only that. */
export async function throwChanges(
  chatId: string,
  cwd: string,
  rev: string
): Promise<WireThrowResult> {
  const r = await whileDeleting(chatId, async (): Promise<WireThrowResult> => {
    const now = await chatChanges(cwd)
    if (now.rev !== rev)
      return {
        thrown: false,
        moved: true,
        why: 'This chat wrote more since you looked. Nothing was thrown away.'
      }
    const parts = partsOf(cwd)
    const to = new Map<string, string>()
    // Everything is asked first, so that it never goes halfway.
    for (const p of parts) {
      const base = await baseOf(p)
      const at = base
        ? await git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], p.path)
        : null
      const top = await git(['rev-parse', '--show-prefix'], p.path)
      // Never reset from a folder git answers for as part of another checkout.
      if (!at || at.code !== 0 || top.code !== 0 || top.out.trim())
        return {
          thrown: false,
          why:
            now.why ??
            "The Mac couldn't read this chat's copy of the project. Nothing was thrown away."
        }
      const inside = await strandedRepos(p.path)
      if (!inside || inside.length)
        return {
          thrown: false,
          why: `${inside?.[0] ?? 'A folder'} in this chat is a git repository of its own, with work that is nowhere else. Nothing was thrown away. Delete the chat to throw that away too.`
        }
      to.set(p.path, at.out.trim())
    }
    for (const p of parts) {
      const reset = await git(['reset', '--hard', to.get(p.path)!], p.path)
      const clean = reset.code === 0 ? await git(['clean', '-fd'], p.path) : reset
      if (clean.code !== 0)
        return {
          thrown: false,
          why: `Not all of it could be thrown away: ${clean.err || 'git failed.'}`
        }
    }
    if (isRepoSet(cwd))
      for (const name of looseEntries(cwd))
        // The person's mockups and exports; they go only with the chat, which moves them to the project.
        if (name !== '.superagent') rmSync(join(cwd, name), { recursive: true, force: true })
    return { thrown: true }
  })
  return r ?? { thrown: false, why: OTHER }
}

/** What deleting a branch would lose, and why it cannot be deleted when it cannot. */
export async function branchLoss(
  root: string,
  branch: string,
  /** The conversation that works in this folder, if any. */
  chatIn: (path: string) => { title: string | null } | undefined
): Promise<WireBranchLoss | null> {
  const row = (await gitBranches(root)).find((b) => b.name === branch)
  if (!row) return null
  const tip = (await git(['rev-parse', '--verify', `refs/heads/${branch}`], root)).out.trim()
  const wt = row.worktree && existsSync(row.worktree) ? row.worktree : null
  const own = !!wt && !row.current && inWorktree(wt)
  const base = (wt && own ? await readWorktreeBase(wt) : null) ?? (await homeOf(root, branch))
  const only = base
    ? await git(['log', '--format=%s', `refs/heads/${base}..${tip}`], root)
    : await git(['log', '--format=%s', tip], root)
  let subjects = only.out.split('\n').filter(Boolean)
  // Squashed into the project already: its commits are "new", what they change is not.
  if (base && subjects.length) {
    const [merged, home] = await Promise.all([
      git(['merge-tree', '--write-tree', `refs/heads/${base}`, tip], root),
      git(['rev-parse', `refs/heads/${base}^{tree}`], root)
    ])
    if (merged.code === 0 && merged.out.split('\n')[0] === home.out.trim()) subjects = []
  }
  const changed = wt
    ? (await git(['status', '--porcelain', '--untracked-files=all', '-z'], wt)).out
        .split('\0')
        .filter(Boolean)
    : []
  const chat = wt ? chatIn(wt) : undefined
  const rev = createHash('sha256').update(tip)
  for (const line of changed) rev.update(line).update(stamp(join(wt!, line.slice(3))))
  return {
    branch,
    base,
    commits: subjects.length,
    subjects: subjects.slice(0, MAX_COMMITS),
    unsaved: changed.length,
    folder: wt,
    rev: rev.digest('hex').slice(0, 16),
    ...(isHomeBranch(branch)
      ? { refused: `${branch} is the project's main line. It is never deleted from here.` }
      : row.current
        ? { refused: `The project folder is on ${branch}. Switch to another branch first.` }
        : chat
          ? {
              refused: `“${chat.title || 'New chat'}” works on this branch. Throw its changes away or delete the chat instead.`
            }
          : {}),
    ...(own && !chat && base ? { canMerge: true } : {})
  }
}

/** The project's main line, for a branch that does not say where it was cut from. */
async function homeOf(root: string, not: string): Promise<string | null> {
  const names = (await gitBranches(root)).map((b) => b.name)
  return (
    ['main', 'master', gitBranch(root)].find((n) => n && n !== not && names.includes(n)) ?? null
  )
}

/** Delete a branch with the folder it is checked out in, once the person has seen what goes (`rev`). */
export async function deleteBranch(
  root: string,
  branch: string,
  rev: string,
  chatIn: (path: string) => { title: string | null } | undefined
): Promise<WireThrowResult> {
  const now = await branchLoss(root, branch, chatIn)
  if (!now) return { thrown: true }
  if (now.refused) return { thrown: false, why: now.refused }
  if (now.rev !== rev)
    return {
      thrown: false,
      moved: true,
      why: `${branch} changed since you looked. Nothing was deleted.`
    }
  if (now.folder) await removeCopy(root, now.folder)
  // A folder that would not go keeps its branch; one that went may have left it (a branch git calls unmerged).
  if (!now.folder || !existsSync(now.folder)) await git(['branch', '-D', branch], root)
  const left = (await gitBranches(root)).some((b) => b.name === branch)
  return left ? { thrown: false, why: `git could not delete ${branch}.` } : { thrown: true }
}

/** Merge a branch that has a folder but no conversation, then remove both: the Mac's "Merge into …". */
export async function mergeBranch(
  root: string,
  branch: string,
  chatIn: (path: string) => { title: string | null } | undefined
): Promise<WireKeepResult> {
  const now = await branchLoss(root, branch, chatIn)
  if (!now?.canMerge || !now.folder)
    return { kept: false, why: now?.refused ?? `${branch} has no folder of its own to merge from.` }
  const res = await mergeCopy(root, now.folder, branch)
  if (res.ok) return { kept: true }
  if (res.reason === 'nothing') return { kept: true, nothing: true }
  if (res.reason === 'conflict')
    return {
      kept: false,
      clash: true,
      why: `${branch} clashes with what is already on ${now.base}: the same lines were changed on both. Nothing was changed.`
    }
  return { kept: false, why: keepErrorText(res.reason, res.detail, res) }
}
