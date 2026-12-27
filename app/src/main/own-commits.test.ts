import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { settleForClose } from './close-guard-core'
import type { CloseSettle } from '../shared/close-guard'

/**
 * A reviewer's copy stands on its author's commits (2026-12-25: ten finished reviewers of supercut could
 * never close, the author's work had been squashed into a main that was then only ahead on this Mac). On
 * made-up repos: what it only checked out never holds it open, what it made itself always does.
 */
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim()
const put = (cwd: string, file: string, text: string, msg = file): string => {
  writeFileSync(join(cwd, file), text)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', msg)
  return git(cwd, 'rev-parse', 'HEAD')
}

let root: string
let proj: string
let author: string
let rev: string
const cut = (name: string, base: string): string => {
  const wt = join(proj, '.worktrees', name)
  git(proj, 'worktree', 'add', '-q', '-b', name, wt, base)
  return wt
}
const settle = (reviewer = true, cwd = rev): Promise<CloseSettle> =>
  settleForClose(
    { cwd, projectPath: proj, title: 'Review: Playhead freeze', ticket: 281, reviewer },
    { write: true, strict: true }
  )
/** main moves on over the same lines, so neither ancestry, patch ids nor a trial merge find the work. */
const squashAndMoveOn = (): void => {
  git(proj, 'merge', '--squash', 'author')
  git(proj, 'commit', '-q', '-m', 'Playhead (squashed)')
  put(proj, 'a.txt', 'one, then changed again on main\n')
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'own-commits-')))
  proj = join(root, 'proj')
  mkdirSync(proj)
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, '.gitignore'), '.worktrees/\n.superagent/\n')
  put(proj, 'a.txt', 'a\n')
  author = cut('author', 'main')
  put(author, 'a.txt', 'one\n')
  put(author, 'b.txt', 'two\n')
  rev = cut('review-x', 'author')
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

describe('commits a reviewer only checked out do not hold it open', () => {
  it.each([
    ['not landed yet', () => undefined],
    ['squashed into main, main moved on', squashAndMoveOn],
    [
      'rebased onto a newer main',
      () => {
        put(proj, 'a.txt', 'main went first\n')
        try {
          git(author, 'rebase', 'main')
        } catch {
          writeFileSync(join(author, 'a.txt'), 'both\n')
          git(author, 'add', '-A')
          git(author, '-c', 'core.editor=true', 'rebase', '--continue')
        }
        git(proj, 'merge', '-q', '--ff-only', 'author')
      }
    ],
    [
      'landed only in the local main, origin is behind',
      () => {
        git(root, 'clone', '-q', '--bare', proj, 'origin.git')
        git(proj, 'remote', 'add', 'origin', join(root, 'origin.git'))
        git(proj, 'fetch', '-q', 'origin')
        squashAndMoveOn()
      }
    ],
    [
      "the author's branch is gone",
      () => {
        squashAndMoveOn()
        git(proj, 'worktree', 'remove', '--force', author)
        git(proj, 'branch', '-D', 'author')
      }
    ]
  ] as [string, () => void][])('%s', async (_n, land) => {
    land()
    const head = git(rev, 'rev-parse', 'HEAD')
    const s = await settle()
    expect(s).toMatchObject({ verdict: 'close', acted: false })
    // Nothing of the author's is thrown away: copy and branch are where they were, no rescue branch.
    expect(git(proj, 'rev-parse', 'review-x')).toBe(head)
    expect(existsSync(join(rev, 'b.txt'))).toBe(true)
    expect(git(proj, 'branch', '--list', 'rescue/*')).toBe('')
  })

  it("moved on to the author's newer commit", async () => {
    put(author, 'c.txt', 'fix\n')
    git(rev, 'reset', '-q', '--hard', 'author')
    expect((await settle()).verdict).toBe('close')
  })
  it('a commit made for a test and taken back with reset', async () => {
    put(rev, 'a.txt', 'mutated\n')
    git(rev, 'reset', '-q', '--hard', 'HEAD~1')
    expect((await settle()).verdict).toBe('close')
  })
})

describe('what a reviewer made itself keeps it open', () => {
  const kept = async (kind: 'unmerged' | 'unsaved', cwd = rev): Promise<void> =>
    expect(await settle(true, cwd)).toMatchObject({ verdict: 'keep', kept: kind })

  it('a commit of its own', async () => {
    put(rev, 'fix.txt', 'mine\n')
    squashAndMoveOn()
    await kept('unmerged')
  })
  it('an amended commit of the author', async () => {
    writeFileSync(join(rev, 'b.txt'), 'two, better\n')
    git(rev, 'commit', '-q', '-a', '--amend', '-m', 'mine now')
    await kept('unmerged')
  })
  it('a commit left on another branch or on no branch', async () => {
    git(rev, 'checkout', '-q', '-b', 'try')
    put(rev, 'fix.txt', 'mine\n')
    git(rev, 'checkout', '-q', 'review-x')
    await kept('unmerged')
    git(rev, 'branch', '-D', 'try')
    await kept('unmerged')
  })
  it('a cherry-pick, a merge, a rebase', async () => {
    put(proj, 'm.txt', 'main\n')
    const pick = put(proj, 'n.txt', 'main\n')
    git(rev, 'cherry-pick', pick)
    await kept('unmerged')
    const two = cut('review-two', 'author')
    git(two, 'merge', '-q', '--no-edit', 'main')
    await kept('unmerged', two)
    const three = cut('review-three', 'author')
    git(three, 'rebase', '-q', 'main')
    await kept('unmerged', three)
  })
  it('its copy was made again from its own branch', async () => {
    put(rev, 'fix.txt', 'mine\n')
    git(proj, 'worktree', 'remove', '--force', rev)
    git(proj, 'worktree', 'add', '-q', rev, 'review-x')
    await kept('unmerged')
  })
  it('a commit made without a trace and only then moved to', async () => {
    const tree = git(rev, 'rev-parse', 'HEAD~1^{tree}')
    git(rev, 'reset', '-q', '--hard', git(rev, 'commit-tree', tree, '-p', 'HEAD', '-m', 'hidden'))
    await kept('unmerged')
  })
  it("git's record is missing, trimmed or does not end here", async () => {
    const log = git(rev, 'rev-parse', '--git-path', 'logs/HEAD')
    const was = readFileSync(log, 'utf8')
    writeFileSync(log, was.split('\n').slice(1).join('\n'))
    await kept('unmerged')
    rmSync(log)
    await kept('unmerged')
  })
  it('edits, and new files, whoever the commits are from', async () => {
    writeFileSync(join(rev, 'a.txt'), 'edited\n')
    await kept('unsaved')
    git(rev, 'checkout', '-q', '--', 'a.txt')
    writeFileSync(join(rev, 'new.ts'), 'x\n')
    await kept('unsaved')
  })
})

it('an agent that is no reviewer is judged as before', async () => {
  expect(await settle(false)).toMatchObject({ verdict: 'keep', kept: 'unmerged' })
})
