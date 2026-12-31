import { createHash } from 'crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'fs'
import { dirname, isAbsolute, join, resolve } from 'path'
import { execGit } from '../git-read'
import { copyUnchanged, mergeCopy, removeAndSay, unkeptWork } from '../chat-copy'
import { whileDeleting } from '../chat-stop'
import { saveIgnoredFiles, saveSuperagents } from '../close-guard-core'
import { rescueSuperagent } from '../conductor-cleanup-core'
import { branchAway, madeWith, notItsBranch } from '../copy-branch'
import {
  changedSince,
  gitBranch,
  gitBranches,
  gitDirFast,
  listWorktrees,
  readWorktreeBase,
  strandedRepos
} from '../files'
import { isRepoSet, setMembers } from '../repo-set'
import { isHomeBranch } from '../../shared/other-branches'
import { keepErrorText } from '../../shared/keep-words'
import { inWorktree, worktreeProject, worktreeRoot } from '../../shared/worktree-path'
import { realFolder } from './chat-folders'
import { looseWork } from './loose-work'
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
 * agent that wrote meanwhile makes it another one. And nothing is thrown away on a guess: when git does not
 * answer, the Mac says it can't tell and leaves everything where it is (2026-12-27, review of #684: a failed
 * `git log` had read as "nothing is lost").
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

/** The person's mockups and exports: never listed as the chat's work, and never thrown away with it. */
const isKeepsake = (path: string): boolean => path.split('/').includes('.superagent')

/** What a checkout is in the middle of, or null. undefined: git could not say. */
async function halfway(path: string): Promise<'merge' | 'rebase' | null | undefined> {
  const [dir, open] = await Promise.all([
    git(['rev-parse', '--git-dir'], path),
    git(['ls-files', '--unmerged', '-z'], path)
  ])
  if (dir.code !== 0 || open.code !== 0) return undefined
  const at = dir.out.trim()
  const has = (f: string): boolean => existsSync(join(isAbsolute(at) ? at : join(path, at), f))
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase'
  return open.out || ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some(has) ? 'merge' : null
}

const HALFWAY = (what: string, then: string): string =>
  `This chat's copy is half way through a ${what}. Ask its agent to finish it, then ${then} again. Nothing was changed.`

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

/**
 * Keep and Throw away move the branch the copy is on back to its base. So every part must be on the branch the
 * copy was made with, or nothing is touched. Why not, or null.
 */
async function notOwn(parts: Part[]): Promise<string | null> {
  for (const p of parts) {
    const base = await baseOf(p)
    const why = base ? await notItsBranch(p.path, base) : UNREADABLE
    if (why) return p.name ? `${p.name}: ${why}` : why
  }
  return null
}

/**
 * Why nothing can land on `base` now, or null. A merge clears what the project folder is half way through, and
 * moves the branch from under another folder that has it checked out: that one would then undo it all.
 */
async function cannotLand(repo: string, base: string | null, then: string): Promise<string | null> {
  const mid = await halfway(repo)
  if (mid === undefined) return "The Mac couldn't read the project folder. Nothing was changed."
  if (mid)
    return `The project folder is half way through a ${mid}. Finish that on the Mac, then ${then} again. Nothing was changed.`
  const rows = await listWorktrees(repo)
  if (!rows.length) return "The Mac couldn't read the project folder. Nothing was changed."
  const other = rows.find(
    (w) => w.branch === base && !w.main && realFolder(w.path) !== realFolder(repo)
  )
  return base && other
    ? `${base} is checked out in another folder, ${other.path}, which would then undo these changes. Switch that one to another branch, then ${then} again. Nothing was changed.`
    : null
}

/**
 * The person's mockups stay out of the commit: `git add -A` would put a `.superagent` git does not ignore into
 * the project. The same rule the app writes when it saves one (keepOutOfGit), also for a project that is itself
 * a worktree. Where the project's own .gitignore asks for them (`!.superagent`), that wins.
 */
async function keepOutOfCommit(path: string): Promise<void> {
  const fresh = await git(['ls-files', '--others', '--exclude-standard', '-z'], path)
  if (!fresh.out.split('\0').some(isKeepsake)) return
  const at = await git(['rev-parse', '--git-path', 'info/exclude'], path)
  if (at.code !== 0) return
  const file = resolve(path, at.out.trim())
  try {
    mkdirSync(dirname(file), { recursive: true })
    const cur = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (!/^\.superagent\/?$/m.test(cur))
      appendFileSync(file, `${!cur || cur.endsWith('\n') ? '' : '\n'}.superagent/\n`)
  } catch {
    // best effort, as everywhere it is written
  }
}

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
  // One answer missing, and the list would be too short: then nobody may act on it.
  let read = true
  for (const p of parts) {
    const from = await baseOf(p)
    base ??= from
    const head = await git(['rev-parse', 'HEAD'], p.path)
    rev.update(JSON.stringify([p.name, from, head.out.trim(), gitBranch(p.path)]))
    const fork = from ? await git(['merge-base', from, 'HEAD'], p.path) : null
    const since = fork?.code === 0 ? fork.out.trim() : 'HEAD'
    const [diff, fresh, ahead] = await Promise.all([
      git(['diff', '--name-status', '--no-renames', '-z', since], p.path),
      git(['ls-files', '--others', '--exclude-standard', '-z'], p.path),
      git(['rev-list', '--count', `${since}..HEAD`], p.path)
    ])
    if (fork?.code !== 0 || [head, diff, fresh, ahead].some((x) => x.code !== 0)) read = false
    commits += Number(ahead.out.trim()) || 0
    const here = [
      ...changesIn(diff.out),
      ...fresh.out
        .split('\0')
        .filter((path) => path && !isKeepsake(path))
        .map((path): Change => ({ path, how: 'added' }))
    ]
    for (const c of here) {
      rev.update(JSON.stringify([c, stamp(join(p.path, c.path))]))
      files.push({ ...c, path: p.name ? `${p.name}/${c.path}` : c.path })
    }
  }
  if (isRepoSet(cwd)) {
    const loose = await looseWork(cwd)
    if (!loose) read = false
    rev.update(loose?.rev ?? '')
    for (const r of loose?.repos ?? [])
      files.push({ path: `${r} (a git repository of its own)`, how: 'added' })
    for (const path of loose?.files ?? []) files.push({ path, how: 'added' })
  }
  const seen = work.state === 'changes' && !read ? 'unknown' : work.state
  // What is on another branch is not the chat's work: listing it would offer to throw that away.
  const foreign = seen === 'changes' ? await notOwn(parts) : null
  const state = foreign ? 'unknown' : seen
  return {
    // Commits that change nothing against the project are nothing to keep, nor to lose.
    state: state === 'changes' && !files.length && !commits ? 'none' : state,
    base,
    commits,
    files: files.slice(0, MAX_FILES),
    total: files.length,
    ...(work.repos.length ? { repos: work.repos } : {}),
    rev: rev.digest('hex').slice(0, 16),
    ...(state === 'unknown'
      ? {
          why: foreign
            ? foreign
            : work.baseGone
              ? `The branch this chat was started from, "${work.baseGone}", no longer exists, so the Mac can't tell what is new in the chat.`
              : UNREADABLE
        }
      : {})
  }
}

const UNREADABLE = "The Mac couldn't read this chat's copy of the project."

/**
 * A merge saves loose files as a commit in the copy before it knows whether it lands. When it does not, that
 * commit is taken back, so that "Nothing was changed" is true of the copy too.
 */
async function landing(
  parts: { path: string }[],
  merge: () => ReturnType<typeof mergeCopy>
): ReturnType<typeof mergeCopy> {
  const at = (path: string, ref: string): Promise<{ code: number; out: string }> =>
    git(['rev-parse', '--verify', '--quiet', ref], path)
  const branch = parts.map((p) => gitBranch(p.path))
  const before = await Promise.all(parts.map((p) => at(p.path, 'HEAD')))
  const res = await merge()
  if (res.ok || res.reason === 'nothing' || res.reason === 'late' || res.kept?.length) return res
  for (const [i, p] of parts.entries()) {
    const was = before[i]
    if (
      was.code !== 0 ||
      gitBranch(p.path) !== branch[i] ||
      (await at(p.path, 'HEAD')).out === was.out
    )
      continue
    const parent = await at(p.path, 'HEAD^')
    if (parent.code === 0 && parent.out === was.out)
      await git(['reset', '-q', was.out.trim()], p.path)
  }
  return res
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
    // Conflict markers are not work to keep, and git would commit them as they stand.
    for (const p of partsOf(cwd)) {
      const mid = await halfway(p.path)
      if (mid === undefined) return { kept: false, why: `${UNREADABLE} Nothing was changed.` }
      if (mid) return { kept: false, why: HALFWAY(mid, 'keep') }
    }
    // Before the merge: a refusal after it would have changed the project.
    const foreign = await notOwn(partsOf(cwd))
    if (foreign) return { kept: false, why: `${foreign} Nothing was changed.` }
    for (const p of partsOf(cwd)) {
      const why = await cannotLand(p.repo, await baseOf(p), 'keep')
      if (why) return { kept: false, why: p.name ? `${p.name}: ${why}` : why }
    }
    for (const p of partsOf(cwd)) await keepOutOfCommit(p.path)
    const res = await landing(partsOf(cwd), () =>
      mergeCopy(worktreeProject(cwd), cwd, t && t !== 'New chat' ? t : 'Keep chat changes', {
        cleanup: false
      })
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
      if (base && !(await notItsBranch(tip.path, base)))
        await git(['reset', '--keep', base], tip.path)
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
    if (now.state === 'unknown')
      return { thrown: false, why: `${now.why ?? UNREADABLE} Nothing was thrown away.` }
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
      // Back to a branch from the middle of a rebase would leave the commits on neither.
      const mid = await halfway(p.path)
      if (mid === undefined || mid === 'rebase')
        return {
          thrown: false,
          why: mid ? HALFWAY(mid, 'try') : `${UNREADABLE} Nothing was thrown away.`
        }
      const inside = await strandedRepos(p.path)
      if (!inside || inside.length)
        return {
          thrown: false,
          why: `${inside?.[0] ?? 'A folder'} in this chat is a git repository of its own, with work that is nowhere else. Nothing was thrown away. Delete the chat to throw that away too.`
        }
      to.set(p.path, at.out.trim())
    }
    const foreign = await notOwn(parts)
    if (foreign) return { thrown: false, why: `${foreign} Nothing was thrown away.` }
    if (isRepoSet(cwd)) {
      const loose = await looseWork(cwd)
      if (!loose) return { thrown: false, why: `${UNREADABLE} Nothing was thrown away.` }
      if (loose.repos.length)
        return {
          thrown: false,
          why: `${loose.repos[0]} in this chat is a git repository of its own, and its history may be nowhere else. Nothing was thrown away. Move it out of the chat's copy on the Mac first.`
        }
      // The mockups go to the project; those at the top stay with the chat, which stays too.
      if (!rescueSuperagent(cwd, worktreeProject(cwd), { only: loose.keepsakes }).ok)
        return {
          thrown: false,
          why: "The Mac couldn't move the .superagent folders in this chat to the project. Nothing was thrown away."
        }
      for (const name of loose.names) rmSync(join(cwd, name), { recursive: true, force: true })
    }
    for (const p of parts) {
      const reset = await git(['reset', '--hard', to.get(p.path)!], p.path)
      const clean =
        reset.code === 0 ? await git(['clean', '-fd', '-e', '.superagent'], p.path) : reset
      if (clean.code !== 0)
        return {
          thrown: false,
          why: `Not all of it could be thrown away: ${clean.err || 'git failed.'}`
        }
    }
    return { thrown: true }
  })
  return r ?? { thrown: false, why: OTHER }
}

/** The conversation that works in this folder, in one above it or in one below it, if any. */
export type ChatIn = (path: string) => { title: string | null } | undefined
/** Whether a program runs in this folder; null when the Mac could not say. */
export type RunsIn = (path: string) => Promise<boolean | null>

const cantTell = (branch: string, why: string): string =>
  `${why}, so the Mac can't tell what would be lost with ${branch}. It is not deleted from here.`

/** Whether git has this branch; null when git did not answer. */
async function hasBranch(root: string, branch: string): Promise<boolean | null> {
  const r = await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], root)
  if (r.code === 0) return true
  // 1 is also what a folder git cannot read answers.
  return r.code === 1 && (await git(['rev-parse', '--git-dir'], root)).code === 0 ? false : null
}

/** Every way the folder is known: as git names it, as the project's own path spells it, and the copy it is in. */
function spellings(root: string, folder: string): string[] {
  const all = [folder]
  const [real, home] = [realFolder(folder), realFolder(root)]
  if (real.startsWith(`${home}/`)) all.push(root.replace(/\/+$/, '') + real.slice(home.length))
  return [...new Set(all.flatMap((p) => [p, worktreeRoot(p) ?? p]))]
}

/**
 * Why a branch that no folder has checked out is in use all the same, or null. Half way through a rebase or a
 * bisect git shows its folder as being on no branch, and a chat whose agent switched away still comes back to it.
 */
async function holderOf(root: string, branch: string, chatIn: ChatIn): Promise<string | null> {
  const rows = await listWorktrees(root)
  if (!rows.length) return cantTell(branch, 'git could not list its folders')
  for (const w of rows) {
    if (!existsSync(w.path)) continue
    let dir: string
    try {
      dir = gitDirFast(w.path)
    } catch {
      continue
    }
    const away = branchAway(dir)
    const held = away?.branch === branch
    if (!held && madeWith(dir)?.branch !== branch) continue
    const chat = w.main ? undefined : spellings(root, w.path).map(chatIn).find(Boolean)
    const mid = held && away.how !== 'none' ? `, half way through a ${away.how}` : ''
    if (chat)
      return `“${chat.title || 'New chat'}” works on this branch${mid}. Ask its agent to go back to it, or delete the chat instead.`
    if (held)
      return w.main
        ? `The project folder came from ${branch}${mid}. Finish that on the Mac first.`
        : `Its folder ${w.path} is on no branch now${mid}. Finish that on the Mac first.`
  }
  return null
}

/** What deleting a branch would lose, and why it cannot be deleted when it cannot. */
export async function branchLoss(
  root: string,
  branch: string,
  chatIn: ChatIn
): Promise<WireBranchLoss | null> {
  const row = (await gitBranches(root)).find((b) => b.name === branch)
  if (!row) {
    if ((await hasBranch(root, branch)) === false) return null
    return nothingRead(branch, cantTell(branch, 'git did not answer'))
  }
  const at = await git(['rev-parse', '--verify', `refs/heads/${branch}`], root)
  const tip = at.out.trim()
  const wt = row.worktree && existsSync(row.worktree) ? row.worktree : null
  const own = !!wt && !row.current && inWorktree(wt)
  const chat = wt ? spellings(root, wt).map(chatIn).find(Boolean) : undefined
  const away = wt ? null : await holderOf(root, branch, chatIn)
  // Why it stays, the plainest reason first.
  let refused = isHomeBranch(branch)
    ? `${branch} is the project's main line. It is never deleted from here.`
    : row.current
      ? `The project folder is on ${branch}. Switch to another branch first.`
      : chat
        ? `“${chat.title || 'New chat'}” works on this branch. Throw its changes away or delete the chat instead.`
        : wt && !own
          ? `It is checked out in ${wt}, a folder Superagent did not make. Remove that folder yourself first.`
          : at.code !== 0
            ? cantTell(branch, 'git could not read it')
            : (away ?? undefined)
  const stays = (why: string): void => void (refused ??= why)
  let unknown = false
  const unread = (why: string): void => {
    unknown = true
    stays(cantTell(branch, why))
  }

  if (own) {
    // Of a folder whose own .git is broken, git answers for the project around it.
    const top = await git(['rev-parse', '--show-toplevel'], wt)
    const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], wt)
    const dir = await git(['rev-parse', '--git-dir'], wt)
    const mid = await halfway(wt)
    if (top.code !== 0 || dir.code !== 0 || realFolder(top.out.trim()) !== realFolder(wt))
      unread('git could not read its folder')
    else if (mid) stays(`Its folder is half way through a ${mid}. Finish that on the Mac first.`)
    else if (mid === undefined || on.out.trim() !== branch)
      unread('git could not say what its folder is on')
    else if (existsSync(join(dir.out.trim(), 'locked')))
      stays('Its folder is locked in git. Unlock it on the Mac first.')
    const inside = await strandedRepos(wt)
    if (!inside) unread('git could not list the files in its folder')
    else if (inside.length)
      stays(
        `${inside[0]} in its folder is a git repository of its own, with work that is nowhere else. Move it out on the Mac first.`
      )
  }

  // Without a note of where it was cut from, a merge lands where the project folder is now: say that one.
  const noted = own ? await readWorktreeBase(wt) : null
  const lands = own ? (noted ?? gitBranch(root)) : null
  const base = lands ?? (await homeOf(root, branch))
  const from = base
    ? await git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], root)
    : null
  if (from && from.code !== 0) unread(`The branch it was started from, “${base}”, no longer exists`)
  const only = await git(
    ['log', '--format=%x00%s', from?.code === 0 ? `${from.out.trim()}..${tip}` : tip],
    root
  )
  if (only.code !== 0) unread('git could not read its commits')
  let subjects = only.out
    .split('\0')
    .slice(1)
    .map((x) => x.trim() || '(no message)')
  // Squashed into the project already: its commits are "new", what they change is not.
  if (from?.code === 0 && subjects.length) {
    const [merged, home] = await Promise.all([
      git(['merge-tree', '--write-tree', from.out.trim(), tip], root),
      git(['rev-parse', `${from.out.trim()}^{tree}`], root)
    ])
    if (merged.code === 0 && home.code === 0 && merged.out.split('\n')[0] === home.out.trim())
      subjects = []
  }
  const status = wt
    ? await git(
        [
          'status',
          '--porcelain',
          '--no-renames',
          '--untracked-files=all',
          '--ignore-submodules=none',
          '-z'
        ],
        wt
      )
    : null
  if (status && status.code !== 0) unread('git could not read its folder')
  const changed = (status?.out ?? '')
    .split('\0')
    .filter(Boolean)
    // Moved to the project before the folder goes.
    .filter((l) => !(l.startsWith('??') && isKeepsake(l.slice(3))))
  const rev = createHash('sha256').update(JSON.stringify([tip, base, subjects]))
  for (const line of changed) rev.update(line).update(stamp(join(wt!, line.slice(3))))
  return {
    branch,
    base,
    commits: subjects.length,
    subjects: subjects.slice(0, MAX_COMMITS),
    unsaved: changed.length,
    folder: wt,
    rev: rev.digest('hex').slice(0, 16),
    ...(refused ? { refused } : {}),
    ...(unknown || at.code !== 0 ? { unknown: true } : {}),
    // Only onto a branch that is there, and never over a reason to leave the folder alone.
    ...(own && lands && !refused && (await hasBranch(root, lands)) ? { canMerge: true } : {})
  }
}

const nothingRead = (branch: string, refused: string): WireBranchLoss => ({
  branch,
  base: null,
  commits: 0,
  subjects: [],
  unsaved: 0,
  folder: null,
  rev: '',
  refused,
  unknown: true
})

/** The project's main line, for a branch that does not say where it was cut from. */
async function homeOf(root: string, not: string): Promise<string | null> {
  const names = (await gitBranches(root)).map((b) => b.name)
  return (
    ['main', 'master', gitBranch(root)].find((n) => n && n !== not && names.includes(n)) ?? null
  )
}

const RUNS = 'Something still runs in its folder: an agent, a server or a terminal. Stop it first.'
const RUNS_UNKNOWN = "The Mac couldn't tell whether something still runs in its folder. Try again."
const UNSAVED =
  "Its folder holds files that git ignores, such as settings or data, and the Mac couldn't save them to the project."

/** Why the folder cannot go now, or null. */
async function inUse(folder: string, runsIn: RunsIn): Promise<string | null> {
  const r = await runsIn(folder)
  return r === false ? null : r ? RUNS : RUNS_UNKNOWN
}

/**
 * What git does not hold goes to the project's .superagent before the folder does, as when a chat is deleted
 * (chat-delete.ts): ignored settings and data first, a copy; the mockups and exports last, a move, so only
 * once the folder is sure to go. false: not all of it could be saved.
 */
const saveIgnored = (folder: string, branch: string): Promise<boolean> =>
  saveIgnoredFiles({ cwd: folder, projectPath: worktreeProject(folder), title: branch })
const saveKeepsakes = (folder: string): Promise<boolean> =>
  saveSuperagents(folder, worktreeProject(folder))

/** Delete a branch with the folder it is checked out in, once the person has seen what goes (`rev`). */
export async function deleteBranch(
  root: string,
  branch: string,
  rev: string,
  chatIn: ChatIn,
  runsIn: RunsIn = async () => false
): Promise<WireThrowResult> {
  const now = await branchLoss(root, branch, chatIn)
  if (!now) return { thrown: true }
  if (now.refused) return { thrown: false, why: now.refused }
  const moved: WireThrowResult = {
    thrown: false,
    moved: true,
    why: `${branch} changed since you looked. Nothing was deleted.`
  }
  if (now.rev !== rev) return moved
  const tipNow = async (): Promise<string> =>
    (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root)).out.trim()
  let shown = ''
  if (now.folder) {
    const why = await inUse(now.folder, runsIn)
    if (why) return { thrown: false, why }
    if (!(await saveIgnored(now.folder, branch)))
      return { thrown: false, why: `${UNSAVED} Nothing was deleted.` }
    // Looked at once more: the saving took its time, and a chat or a program may have come to work here.
    const since = await inUse(now.folder, runsIn)
    if (since) return { thrown: false, why: since }
    shown = await tipNow()
    const last = await branchLoss(root, branch, chatIn)
    if (last?.refused) return { thrown: false, why: last.refused }
    if (last?.rev !== rev) return moved
    if (!(await saveKeepsakes(now.folder)))
      return { thrown: false, why: `${UNSAVED} Nothing was deleted.` }
    const gone = await removeAndSay(root, now.folder)
    if (existsSync(now.folder))
      return {
        thrown: false,
        why: gone.stays ?? `git could not remove its folder, so ${branch} stays.`
      }
  }
  // A folder that went may have left its branch (one git calls unmerged). Only the commit that was shown.
  const tip = await tipNow()
  const again = tip && !now.folder ? await branchLoss(root, branch, chatIn) : null
  if (again?.refused) return { thrown: false, why: again.refused }
  if (again && again.rev !== rev) return moved
  if (tip && now.folder && tip !== shown)
    return { thrown: false, why: `Its folder is gone, but ${branch} got new commits, so it stays.` }
  const gone = tip ? await git(['branch', '-D', '--', branch], root) : null
  const left = await hasBranch(root, branch)
  return left === false
    ? { thrown: true }
    : { thrown: false, why: `git could not delete ${branch}. ${gone?.err ?? ''}`.trim() }
}

/** Merge a branch that has a folder but no conversation, then remove both: the Mac's "Merge into …". */
export async function mergeBranch(
  root: string,
  branch: string,
  chatIn: ChatIn,
  runsIn: RunsIn = async () => false,
  /** The branch the person was told it lands on; another one now, and it is asked again. */
  into?: string
): Promise<WireKeepResult> {
  const now = await branchLoss(root, branch, chatIn)
  if (!now?.canMerge || !now.folder)
    return { kept: false, why: now?.refused ?? `${branch} has no folder of its own to merge from.` }
  if (into && now.base !== into)
    return {
      kept: false,
      why: `It would now land on ${now.base}, not on ${into}. Nothing was changed.`
    }
  const folder = now.folder
  const why = (await inUse(folder, runsIn)) ?? (await cannotLand(root, now.base, 'merge'))
  if (why) return { kept: false, why }
  await keepOutOfCommit(folder)
  const res = await landing([{ path: folder }], () =>
    mergeCopy(root, folder, branch, { cleanup: false })
  )
  if (!res.ok && res.reason === 'conflict')
    return {
      kept: false,
      clash: true,
      why: `${branch} clashes with what is already on ${now.base}: the same lines were changed on both. Nothing was changed.`
    }
  if (!res.ok && res.reason !== 'nothing')
    return { kept: false, why: keepErrorText(res.reason, res.detail, res) }
  const done: WireKeepResult = res.ok ? { kept: true } : { kept: true, nothing: true }
  // Its work is on the base now. The folder goes only when nothing else is in it.
  const stays = (what: string): WireKeepResult => ({
    kept: false,
    why: `Its changes are on ${now.base}. ${what} The branch and its folder stay.`
  })
  if (!(await saveIgnored(folder, branch))) return stays(UNSAVED)
  if (spellings(root, folder).some(chatIn)) return stays('A chat works in its folder now.')
  if (!res.tips?.length || !(await copyUnchanged(folder, res.tips)))
    return stays('More was written there meanwhile.')
  // Asked again: the merge and the saving took their time, and what goes with the folder is the branch it is on.
  const since = await inUse(folder, runsIn)
  if (since) return stays(since)
  const last = await branchLoss(root, branch, chatIn)
  if (last?.refused || last?.folder !== folder)
    return stays(last?.refused ?? 'It is on another branch now.')
  if (!(await saveKeepsakes(folder))) return stays(UNSAVED)
  const gone = await removeAndSay(root, folder)
  if (!existsSync(folder)) return done
  // Its own words say already that the folder stays.
  return gone.stays
    ? { kept: false, why: `Its changes are on ${now.base}. ${gone.stays} The branch stays too.` }
    : stays('git could not remove its folder.')
}
