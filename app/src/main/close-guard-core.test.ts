import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { settleForClose, type CloseTarget } from './close-guard-core'
import { unsavedFiles } from './conductor-cleanup-core'
import { leftoverKind, closeAskNotice, closeQuestion, settledWords } from '../shared/close-guard'
import { describeNotice } from '../shared/system-notice'
import { noticeLine } from '../shared/quiet-turns'

/** The close guard on real temp repos: what is settled, what is saved, and what keeps an agent open. */

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const commit = (cwd: string, msg: string): void => {
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg)
}

let root: string
let proj: string

function copy(name: string, base = 'main'): string {
  const wt = join(proj, '.worktrees', name)
  git(proj, 'worktree', 'add', '-q', '-b', name, wt, base)
  return wt
}
const target = (wt: string, extra: Partial<CloseTarget> = {}): CloseTarget => ({
  cwd: wt,
  projectPath: proj,
  title: 'Screener prizes promo page',
  ticket: 230,
  reviewer: false,
  ...extra
})
const branches = (): string[] =>
  git(proj, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'close-guard-')))
  proj = join(root, 'proj')
  mkdirSync(proj)
  git(proj, 'init', '-q', '-b', 'main')
  mkdirSync(join(proj, 'screener'))
  writeFileSync(join(proj, 'a.txt'), 'a\n')
  writeFileSync(join(proj, 'screener', 'server.mjs'), 'serve\n')
  writeFileSync(join(proj, 'screener', '.gitignore'), '.pin\n')
  writeFileSync(join(proj, '.gitignore'), '.env\n.worktrees/\n.superagent/\n')
  commit(proj, 'init')
  writeFileSync(join(proj, '.env'), 'KEY=1\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

describe('nothing to lose', () => {
  it('a clean copy whose work is on main closes, nothing done', async () => {
    const wt = copy('clean')
    const s = await settleForClose(target(wt), { write: true })
    expect(s.verdict).toBe('close')
    expect(s.acted).toBe(false)
  })

  it('an agent in the project folder itself closes and the folder is never touched', async () => {
    writeFileSync(join(proj, 'a.txt'), 'edited by the person\n')
    const s = await settleForClose(target(proj), { write: true })
    expect(s.verdict).toBe('close')
    expect(readFileSync(join(proj, 'a.txt'), 'utf8')).toBe('edited by the person\n')
    expect(git(proj, 'status', '--porcelain')).toContain('a.txt')
  })

  it('no folder or a folder already gone closes', async () => {
    expect((await settleForClose(target(''), { write: true })).verdict).toBe('close')
    expect((await settleForClose(target(join(proj, '.worktrees', 'gone')), { write: true })).verdict).toBe(
      'close'
    )
  })
})

describe('the #230 case: a reviewer whose test run wrote an ignored PIN file', () => {
  it('saves a copy of the differing file, marks it saved, and the folder cleanup sees nothing unsaved', async () => {
    writeFileSync(join(proj, 'screener', '.pin'), '1111\n')
    const wt = copy('review-mx8vfawa')
    writeFileSync(join(wt, 'screener', '.pin'), '4821\n')
    // Before: the cleanup keeps it as "unsaved work".
    expect(await unsavedFiles(wt)).toEqual(['screener/.pin'])
    const s = await settleForClose(target(wt, { reviewer: true }), { write: true })
    expect(s.verdict).toBe('close')
    expect(s.acted).toBe(true)
    const saved = join(proj, '.superagent', 'from-agents', 'review-mx8vfawa-unsaved', 'screener', '.pin')
    expect(readFileSync(saved, 'utf8')).toBe('4821\n')
    // The file stays in the copy (the agent may be reopened), and is no longer unsaved.
    expect(readFileSync(join(wt, 'screener', '.pin'), 'utf8')).toBe('4821\n')
    expect(await unsavedFiles(wt)).toEqual([])
    // Changed after it was saved: unsaved again.
    writeFileSync(join(wt, 'screener', '.pin'), '9999\n')
    expect(await unsavedFiles(wt)).toEqual(['screener/.pin'])
  })

  it('a setting identical to the project one is not copied, only marked', async () => {
    const wt = copy('same-env')
    writeFileSync(join(wt, '.env'), 'KEY=1\n')
    const s = await settleForClose(target(wt), { write: true })
    expect(s.verdict).toBe('close')
    expect(existsSync(join(proj, '.superagent', 'from-agents', 'same-env-unsaved', '.env'))).toBe(false)
    expect(await unsavedFiles(wt)).toEqual([])
  })

  it('reviewer screenshots outside .superagent are kept in it, never committed', async () => {
    const wt = copy('review-shots')
    writeFileSync(join(wt, 'shot-dark.png'), 'png')
    writeFileSync(join(wt, 'notes.md'), 'what I saw')
    const head = git(wt, 'rev-parse', 'HEAD')
    const s = await settleForClose(target(wt, { reviewer: true }), { write: true })
    expect(s.verdict).toBe('close')
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(head)
    expect(existsSync(join(wt, '.superagent', 'left-behind', 'shot-dark.png'))).toBe(true)
    expect(existsSync(join(wt, '.superagent', 'left-behind', 'notes.md'))).toBe(true)
    expect(await unsavedFiles(wt)).toEqual([])
  })
})

describe('real work is committed and kept, junk is cleared', () => {
  it('uncommitted edits and a new source file are committed on its branch and kept on a rescue branch', async () => {
    const wt = copy('agent-edits')
    writeFileSync(join(wt, 'a.txt'), 'changed\n')
    writeFileSync(join(wt, 'new.ts'), 'export const x = 1\n')
    const s = await settleForClose(target(wt, { title: 'Ticket start times', ticket: 186 }), {
      write: true
    })
    expect(s.verdict).toBe('close')
    expect(s.words).toMatch(/saved 2 unsaved files/i)
    expect(git(wt, 'status', '--porcelain')).toBe('')
    expect(git(wt, 'log', '-1', '--format=%s')).toMatch(/Saved by Superagent before closing #186/)
    expect(branches()).toContain('rescue/186-ticket-start-times')
    // Nothing was merged into main.
    expect(git(proj, 'log', '--format=%s', 'main')).not.toMatch(/Saved by Superagent/)
  })

  it('a deletion already staged and a deleted folder are committed too (film-projects #102)', async () => {
    mkdirSync(join(proj, 'deck'))
    writeFileSync(join(proj, 'deck', 'README.md'), 'deck\n')
    commit(proj, 'deck')
    const wt = copy('staged-delete')
    rmSync(join(wt, 'deck'), { recursive: true })
    git(wt, 'rm', '-q', '--cached', '-r', 'deck')
    writeFileSync(join(wt, 'a.txt'), 'b\n')
    const s = await settleForClose(target(wt, { ticket: 102, title: 'general' }), { write: true })
    expect(s.verdict).toBe('close')
    expect(git(wt, 'status', '--porcelain')).toBe('')
    expect(git(wt, 'show', '--stat', '--format=', 'HEAD')).toContain('deck/README.md')
  })

  it("SwiftPM's .build output is rebuildable, not somebody's data (supercut)", async () => {
    const wt = copy('swiftpm')
    writeFileSync(join(wt, '.gitignore'), '.build/\n.build-rel/\n')
    commit(wt, 'ignore build')
    git(proj, 'merge', '-q', '--ff-only', 'swiftpm')
    for (const d of ['.build', '.build-rel']) {
      mkdirSync(join(wt, d, 'debug'), { recursive: true })
      writeFileSync(join(wt, d, 'debug', 'Supercut'), 'binary')
    }
    expect(await unsavedFiles(wt)).toEqual([])
    const s = await settleForClose(target(wt), { write: true })
    expect(s.verdict).toBe('close')
    expect(s.acted).toBe(false)
  })

  it('commits not on main get a rescue branch', async () => {
    const wt = copy('agent-commits')
    writeFileSync(join(wt, 'f.txt'), 'f\n')
    commit(wt, 'feature')
    const s = await settleForClose(target(wt, { ticket: 300, title: 'Feature' }), { write: true })
    expect(s.verdict).toBe('close')
    expect(branches()).toContain('rescue/300-feature')
  })

  it('logs, temp files and test output it made are removed, and nothing else', async () => {
    const wt = copy('junk')
    writeFileSync(join(wt, 'server.log'), 'log')
    mkdirSync(join(wt, 'test-results'))
    writeFileSync(join(wt, 'test-results', 'r.json'), '{}')
    writeFileSync(join(wt, '.DS_Store'), '')
    const s = await settleForClose(target(wt), { write: true })
    expect(s.verdict).toBe('close')
    expect(s.words).toMatch(/cleared 3 temporary files/i)
    expect(existsSync(join(wt, 'server.log'))).toBe(false)
    expect(existsSync(join(wt, 'a.txt'))).toBe(true)
    expect(git(wt, 'status', '--porcelain')).toBe('')
  })
})

describe('when it cannot tell, it stays open', () => {
  it('a merge left half way is a question, nothing touched', async () => {
    const wt = copy('conflict')
    writeFileSync(join(wt, 'a.txt'), 'theirs\n')
    commit(wt, 'theirs')
    writeFileSync(join(proj, 'a.txt'), 'ours\n')
    commit(proj, 'ours')
    try {
      git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', 'main')
    } catch {
      // conflict expected
    }
    const s = await settleForClose(target(wt), { write: true })
    expect(s.verdict).toBe('ask')
    expect(s.details).toContain('Why: conflict')
    expect(git(wt, 'status', '--porcelain')).toContain('UU a.txt')
  })

  it('a test instance (no writing) keeps an agent with unsaved work open and changes nothing', async () => {
    const wt = copy('readonly')
    writeFileSync(join(wt, 'a.txt'), 'changed\n')
    writeFileSync(join(wt, 'x.log'), 'log')
    const s = await settleForClose(target(wt), { write: false })
    expect(s.verdict).toBe('keep')
    expect(existsSync(join(wt, 'x.log'))).toBe(true)
    expect(git(wt, 'status', '--porcelain')).toContain('a.txt')
    expect(branches().some((b) => b.startsWith('rescue/'))).toBe(false)
  })
})

describe('the words', () => {
  it('sorts leftovers', () => {
    expect(leftoverKind('server.log', false)).toBe('junk')
    expect(leftoverKind('test-results/a/b.json', false)).toBe('junk')
    expect(leftoverKind('shot.png', false)).toBe('picture')
    expect(leftoverKind('src/new.ts', false)).toBe('work')
    expect(leftoverKind('src/new.ts', true)).toBe('picture')
  })
  it('asks one plain yes/no with the safe answer first, never a file list', () => {
    const q = closeQuestion('#230 Review: Screener prizes promo page', 'unreadable')
    expect(q.options.map((o) => o.label)).toEqual(['Leave it open', 'Close it'])
    expect(q.question).not.toMatch(/commit|branch|\.pin|untracked|git/i)
    expect(closeAskNotice('#230', 'conflict')).toContain('unsaved_ok: true')
    const n = closeAskNotice('"Review: Screener prizes promo page" (#230)', 'conflict')
    const v = describeNotice(n)
    expect(v.kind).toBe('needs-you')
    expect(v.ticket).toBe(230)
    expect(v.title).toBe('Review: Screener prizes promo page')
    expect(noticeLine(n)).toMatch(/needs you/)
    expect(settledWords({ committed: 0, rescued: null, copied: 1, moved: 0, removed: 0 })).toBe(
      'Kept a copy of 1 settings file first, so nothing is lost.'
    )
  })
})

describe('strict: work of its own keeps the agent open and writes nothing (2026-12-09)', () => {
  const strict = { write: true, strict: true }

  it('uncommitted edits: keep, kind unsaved, the one line names the repo, nothing saved or committed', async () => {
    const wt = copy('s-edits')
    writeFileSync(join(wt, 'a.txt'), 'changed\n')
    const s = await settleForClose(target(wt), strict)
    expect(s.verdict).toBe('keep')
    expect(s.kept).toBe('unsaved')
    expect(s.words).toMatch(/^Not finished: unsaved work \(/)
    expect(git(wt, 'status', '--porcelain')).toMatch(/a\.txt/)
    expect(branches().filter((b) => b.startsWith('rescue'))).toEqual([])
  })

  it('a new file that is not junk or a picture: keep', async () => {
    const wt = copy('s-new')
    writeFileSync(join(wt, 'notes-for-later.md'), 'half a plan\n')
    const s = await settleForClose(target(wt), strict)
    expect(s.kept).toBe('unsaved')
    expect(existsSync(join(wt, 'notes-for-later.md'))).toBe(true)
  })

  it('commits not on main: keep, kind unmerged', async () => {
    const wt = copy('s-ahead')
    writeFileSync(join(wt, 'b.txt'), 'b\n')
    commit(wt, 'mine')
    const s = await settleForClose(target(wt), strict)
    expect(s.verdict).toBe('keep')
    expect(s.kept).toBe('unmerged')
    expect(s.words).toMatch(/^Not finished: unmerged work/)
  })

  it('a settings file that differs from the project\'s own: keep; the same as the project\'s: closes', async () => {
    const wt = copy('s-env')
    writeFileSync(join(wt, '.env'), 'KEY=2\n')
    expect((await settleForClose(target(wt), strict)).kept).toBe('unsaved')
    writeFileSync(join(wt, '.env'), 'KEY=1\n')
    const s = await settleForClose(target(wt), strict)
    expect(s.verdict).toBe('close')
  })

  it('what the copy only inherited from the project\'s own edits is not the agent\'s work', async () => {
    writeFileSync(join(proj, 'a.txt'), 'the project folder edit\n')
    const wt = copy('s-inherited')
    writeFileSync(join(wt, 'a.txt'), 'the project folder edit\n')
    const s = await settleForClose(target(wt), strict)
    expect(s.verdict).toBe('close')
  })

  it('junk and pictures alone still settle and close', async () => {
    const wt = copy('s-junk')
    writeFileSync(join(wt, 'run.log'), 'x\n')
    writeFileSync(join(wt, 'shot.png'), 'png\n')
    const s = await settleForClose(target(wt), strict)
    expect(s.verdict).toBe('close')
    expect(s.acted).toBe(true)
  })

  it('a folder that cannot be read still asks (never closes)', async () => {
    const wt = copy('s-merge')
    writeFileSync(join(wt, 'a.txt'), 'theirs\n')
    commit(wt, 'theirs')
    writeFileSync(join(proj, 'a.txt'), 'ours\n')
    commit(proj, 'ours')
    try {
      git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', 'main')
    } catch {
      // the conflict is the point
    }
    expect((await settleForClose(target(wt), strict)).verdict).toBe('ask')
  })
})
