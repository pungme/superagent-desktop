import { existsSync } from 'fs'
import { join } from 'path'
import { recordedBase } from './conductor-cleanup-core'
import { isRepoSet, lostRepos, readSetMembers } from './repo-set'
import { freshGit, headOnBase, type GitFacts } from './session-git'

/**
 * What git says of an agent's whole folder, for closing, merging and the done check (2027-01-01, "Why u
 * always asking me this?"). In a project that is a folder of several repositories the agent's folder is no
 * repository itself: git answers only inside each worktree in it, and asking at the top failed every time
 * ("Could not read #894's git state"). A single repository is read as before.
 */
export interface RepoGit {
  /** The repository's folder name; '' when the folder is the repository. */
  name: string
  path: string
  facts: GitFacts
}

export interface FolderGit extends GitFacts {
  /** Every repository it has a worktree of; empty: it holds only links, so it changed none. Absent: could not be read. */
  repos?: RepoGit[]
}

/** `unmerged` stays undefined while any repository did not answer and none is known to hold commits. */
export async function folderGit(cwd: string): Promise<FolderGit> {
  if (!isRepoSet(cwd)) {
    const facts = await freshGit(cwd)
    return { ...facts, repos: [{ name: '', path: cwd, facts }] }
  }
  // Gone is not "changed nothing": the caller says what a missing folder means.
  const members = existsSync(cwd) ? readSetMembers(cwd) : null
  if (!members) return {}
  const repos = await Promise.all(
    members.map(async (m) => ({ name: m.name, path: m.path, facts: await freshGit(m.path) }))
  )
  // Its project's repository was moved or its `.git` is gone: a repository of it all the same, without an answer.
  for (const name of lostRepos(cwd) ?? [])
    if (!repos.some((r) => r.name === name)) repos.push({ name, path: join(cwd, name), facts: {} })
  const known = repos.reduce((n, r) => n + (r.facts.unmerged ?? 0), 0)
  const all = repos.every((r) => r.facts.unmerged !== undefined)
  return {
    repos,
    unmerged: known || all ? known : undefined,
    // Without a count there is no branch either: the close gate reads a branch as "git answered".
    branch: known || all ? repos.find((r) => r.facts.branch)?.facts.branch : undefined,
    files: repos.flatMap((r) => (r.facts.files ?? []).map((f) => `${r.name}/${f}`))
  }
}

/** The done check's line on git: whether its newest commit is on the up-to-date main, per repository. */
export async function folderGitLine(cwd: string): Promise<string> {
  const { repos } = await folderGit(cwd)
  if (!repos) return 'Git: could not read its folder.'
  if (!repos.length) return 'Git: it changed no repository (its folder holds only links).'
  const said = await Promise.all(repos.map(repoLine))
  return `Git: ${said.join('; ')}.`
}

async function repoLine({ name, path, facts: g }: RepoGit): Promise<string> {
  const base = g.base ?? 'main'
  const head = await headOnBase(path, base)
  const latest = head ? `latest ${head.sha} "${head.subject.slice(0, 80)}"` : 'no commit read'
  const at = name ? `${name} ` : ''
  if (g.unmerged == null)
    return g.branch && !g.base
      ? `${at}has no main branch to compare with (branch ${g.branch})`
      : `${at}could not read (${latest})`
  return head?.onBase || g.unmerged === 0
    ? `${at}on ${base} (${latest}${g.files?.length ? `; ${g.files.length} file(s) still differ or are uncommitted` : ''})`
    : `${at}${g.unmerged} commit${g.unmerged === 1 ? '' : 's'} NOT on ${base}${g.approx ? ' (~, base may be stale)' : ''} (${latest}, branch ${g.branch ?? '?'})`
}

/**
 * The branches a merge of this folder lands on (files.ts mergeWorktree): the one each worktree was cut from,
 * else the one the project's own checkout stands on. That is not always main, so the person is told.
 */
export async function landsOn(projectPath: string, cwd: string): Promise<string> {
  const members = isRepoSet(cwd) ? (readSetMembers(cwd) ?? []) : [{ path: cwd, repo: projectPath }]
  const names = await Promise.all(members.map(async (m) => (await recordedBase(m.path)) ?? (await freshGit(m.repo)).branch))
  const other = [...new Set(names.filter((b): b is string => !!b && b !== 'main' && b !== 'master'))]
  return other.length ? `the branch ${other.join(' and ')}` : 'the main branch'
}
