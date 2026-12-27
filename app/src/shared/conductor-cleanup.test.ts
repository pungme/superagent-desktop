import { describe, it, expect } from 'vitest'
import {
  DAY_MS,
  DONE_FLOOR_MS,
  fastForwardDecision,
  folderTakes,
  doneIdleEnough,
  DONE_IDLE_MS,
  DONE_SEEN_IDLE_MS,
  clockStart,
  folderDue,
  folderGraceMs,
  commentSaysRebuildable,
  isRebuildable,
  normalizeFolderChoice,
  unsavedIgnored,
  daysLeft,
  formatBytes,
  historyLine,
  isDue,
  judgeWorktree,
  keptLabel,
  normalizeDays,
  removesIn,
  closedRuleLine,
  deletesAt,
  deletesLabel,
  summaryLine,
  type WorktreeFacts
} from './conductor-cleanup'

/** A folder that is safe to remove in every respect; each test spoils one thing. */
const safe = (over: Partial<WorktreeFacts> = {}): WorktreeFacts => ({
  path: '/p/.worktrees/a',
  resolved: '/p/.worktrees/a',
  exists: true,
  isLink: false,
  inWorktreesDir: true,
  belongsToProject: true,
  isProjectFolder: false,
  running: false,
  dirty: false,
  merged: true,
  sharedWithOther: false,
  ...over
})

describe('the setting', () => {
  it('is one of Off / 7 / 14 / 30 / 60 / 90, else 30', () => {
    expect(normalizeDays(undefined)).toBe(30)
    expect(normalizeDays('')).toBe(30)
    expect(normalizeDays('0')).toBe(0)
    expect(normalizeDays(7)).toBe(7)
    expect(normalizeDays('90')).toBe(90)
    expect(normalizeDays('45')).toBe(30)
    expect(normalizeDays('abc')).toBe(30)
    expect(normalizeDays(-1)).toBe(30)
  })
})

describe('the clock', () => {
  const now = 1_000 * DAY_MS
  it('is due only after MORE than N days, and never when Off', () => {
    expect(isDue(now - 30 * DAY_MS, 30, now)).toBe(false)
    expect(isDue(now - 30 * DAY_MS - 1, 30, now)).toBe(true)
    expect(isDue(now - 400 * DAY_MS, 0, now)).toBe(false)
  })
  it('starts at the close, or at the last move of an agent that was never closed', () => {
    expect(clockStart({ closedAt: 5, updatedAt: 9 })).toBe(5)
    expect(clockStart({ closedAt: null, updatedAt: 9 })).toBe(9)
  })
  it('counts the days left, rounding up, and reopening (a later close) resets it', () => {
    const closed = now - 27 * DAY_MS - 1000
    expect(daysLeft(closed, 30, now)).toBe(3)
    expect(daysLeft(now - 31 * DAY_MS, 30, now)).toBe(0)
    expect(daysLeft(now, 30, now)).toBe(30)
    expect(removesIn(1)).toBe('removes in 1 day')
    expect(removesIn(3)).toBe('removes in 3 days')
    expect(removesIn(0)).toBe('removes soon')
  })
})

describe('the closed card says when the cleanup deletes it', () => {
  // Local times: the words follow the person's calendar, not 24-hour blocks.
  const at = (d: number, h: number, m = 0): number => new Date(2026, 11, d, h, m).getTime()
  it('is due exactly when isDue turns true', () => {
    const start = at(1, 9)
    const due = deletesAt(start, 30)
    expect(isDue(start, 30, due)).toBe(false)
    expect(isDue(start, 30, due + 1)).toBe(true)
  })
  it('counts calendar days: today, tomorrow, in N days, soon once due', () => {
    const now = at(3, 14)
    expect(deletesLabel(at(3, 23), now)).toBe('deletes today')
    expect(deletesLabel(at(4, 0, 30), now)).toBe('deletes tomorrow')
    expect(deletesLabel(at(4, 23), now)).toBe('deletes tomorrow')
    expect(deletesLabel(at(8, 9), now)).toBe('deletes in 5 days')
    expect(deletesLabel(at(3, 10), now)).toBe('deletes soon')
  })
  it('before the first OK a due agent waits for it, it is not deleted', () => {
    const now = at(3, 14)
    expect(deletesLabel(at(3, 10), now, true)).toBe('waits for your OK')
    expect(deletesLabel(at(8, 9), now, true)).toBe('deletes in 5 days')
  })
  it('says the rule, or that nothing goes by itself', () => {
    expect(closedRuleLine(30)).toBe('Closed agents are deleted after 30 days')
    expect(closedRuleLine(7, true)).toBe('Closed agents are deleted after 7 days (asks first)')
    expect(closedRuleLine(0)).toBe('Kept until you delete them')
  })
})

describe('judging a worktree: every unsafe case refuses', () => {
  it('removes a clean, merged worktree of its own project', () => {
    expect(judgeWorktree(safe())).toEqual({ safe: true, remove: true })
  })
  it('refuses uncommitted changes', () => {
    expect(judgeWorktree(safe({ dirty: true }))).toEqual({ safe: false, reason: 'dirty' })
  })
  it('refuses unmerged commits', () => {
    expect(judgeWorktree(safe({ merged: false }))).toEqual({ safe: false, reason: 'unmerged' })
  })
  it("refuses the project's own folder, whatever else is true", () => {
    expect(judgeWorktree(safe({ isProjectFolder: true }))).toEqual({
      safe: false,
      reason: 'project-folder'
    })
    expect(judgeWorktree(safe({ isProjectFolder: true, path: null }))).toEqual({
      safe: false,
      reason: 'project-folder'
    })
  })
  it('refuses a folder a process runs in, or whose agent is running', () => {
    expect(judgeWorktree(safe({ running: true }))).toEqual({ safe: false, reason: 'running' })
  })
  it('refuses a path outside a .worktrees, or one of another project', () => {
    expect(judgeWorktree(safe({ inWorktreesDir: false }))).toEqual({
      safe: false,
      reason: 'outside-worktrees'
    })
    expect(judgeWorktree(safe({ belongsToProject: false }))).toEqual({
      safe: false,
      reason: 'outside-worktrees'
    })
  })
  it('refuses a link', () => {
    expect(judgeWorktree(safe({ isLink: true }))).toEqual({ safe: false, reason: 'link' })
  })
  it('refuses a folder another chat still uses', () => {
    expect(judgeWorktree(safe({ sharedWithOther: true }))).toEqual({
      safe: false,
      reason: 'shared'
    })
  })
  it('refuses whatever it could not check (unknown is never safe)', () => {
    for (const over of [{ running: null }, { dirty: null }, { merged: null }, { resolved: null }])
      expect(judgeWorktree(safe(over))).toEqual({ safe: false, reason: 'unknown' })
  })
  it('has nothing to remove for an agent with no folder, or whose folder is gone', () => {
    expect(judgeWorktree(safe({ path: null, exists: false }))).toEqual({
      safe: true,
      remove: false
    })
    expect(judgeWorktree(safe({ exists: false }))).toEqual({ safe: true, remove: false })
  })
  it('keeps the worst reason first', () => {
    expect(judgeWorktree(safe({ dirty: true, merged: false })).safe).toBe(false)
    expect(judgeWorktree(safe({ dirty: true, merged: false, isProjectFolder: true }))).toEqual({
      safe: false,
      reason: 'project-folder'
    })
  })
  it('labels what is kept', () => {
    expect(keptLabel('unmerged')).toBe('folder kept: unmerged work')
  })
})

describe('words', () => {
  it('sizes', () => {
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(2.1 * 1024 ** 3)).toBe('2.1 GB')
    expect(formatBytes(512 * 1024)).toBe('512 KB')
    expect(formatBytes(3 * 1024 ** 2)).toBe('3 MB')
  })
  it('the line after a run', () => {
    expect(summaryLine({ removed: 4, days: 30, freed: 2.1 * 1024 ** 3, kept: ['unmerged'] })).toBe(
      'Cleaned up 4 agents older than 30 days, freed 2.1 GB; kept 1 with unmerged work'
    )
    expect(summaryLine({ removed: 1, days: 7, freed: 0, kept: [] })).toBe(
      'Cleaned up 1 agent older than 7 days'
    )
    expect(
      summaryLine({ removed: 2, days: 60, freed: 1024, kept: ['dirty', 'unmerged', 'failed'] })
    ).toBe(
      'Cleaned up 2 agents older than 60 days, freed 1 KB; kept 1 with unmerged work, 1 with unsaved work, 1 that could not be removed safely'
    )
  })
  it('the history line has title, key, what it did, closed date and merge state', () => {
    const t = Date.UTC(2026, 9, 1)
    const l = historyLine({
      title: 'WD-231 Fix header wrap',
      key: 'WD-231',
      ticket: 107,
      summary: 'Fixed the wrap\nin the header.',
      closedAt: t,
      merged: true,
      removedAt: Date.UTC(2026, 10, 29)
    })
    expect(l).toContain('WD-231 Fix header wrap')
    expect(l).toContain('WD-231 #107')
    expect(l).toContain('Did: Fixed the wrap in the header.')
    expect(l).toContain('Closed 2026-10-01')
    expect(l).toContain('Work: merged')
    expect(l).toContain('removed 2026-11-29')
  })
})

describe('the fast layer (a finished agent folder)', () => {
  it('reads the setting, default 30 minutes', () => {
    expect(normalizeFolderChoice(undefined)).toBe('30m')
    expect(normalizeFolderChoice('off')).toBe('off')
    expect(normalizeFolderChoice('bogus')).toBe('30m')
    expect(folderGraceMs('off')).toBeNull()
    expect(folderGraceMs('now')).toBe(0)
    expect(folderGraceMs('1d')).toBe(DAY_MS)
  })
  it('waits the grace, and a Done agent at least a few minutes even with Right away', () => {
    const now = 10 * DAY_MS
    const closed = { state: 'closed' as const, closedAt: now - 1000, updatedAt: 0 }
    expect(folderDue(closed, 0, now)).toBe(true)
    expect(folderDue(closed, 30 * 60_000, now)).toBe(false)
    const done = { state: 'done' as const, closedAt: null, updatedAt: now - 60_000 }
    expect(folderDue(done, 0, now)).toBe(false)
    expect(folderDue({ ...done, updatedAt: now - DONE_FLOOR_MS }, 0, now)).toBe(true)
  })
  it('takes closed agents; an open Done agent keeps its warm folder for a day (6 h once seen)', () => {
    expect(folderTakes('closed', false)).toBe(true)
    expect(folderTakes('done', false)).toBe(false)
    expect(folderTakes('done', true)).toBe(true)
    const now = 10 * DAY_MS
    const h = 3_600_000
    expect(folderTakes('done', false, { updatedAt: now - 23 * h, seenAt: null, now })).toBe(false)
    expect(folderTakes('done', false, { updatedAt: now - DONE_IDLE_MS, seenAt: null, now })).toBe(
      true
    )
    // Seen after it finished: 6 hours.
    expect(folderTakes('done', false, { updatedAt: now - 7 * h, seenAt: now - 6 * h, now })).toBe(
      true
    )
    expect(folderTakes('done', false, { updatedAt: now - 5 * h, seenAt: now - h, now })).toBe(false)
    // Seen only BEFORE it finished does not count.
    expect(folderTakes('done', false, { updatedAt: now - 7 * h, seenAt: now - 8 * h, now })).toBe(
      false
    )
    expect(doneIdleEnough({ updatedAt: now - DONE_SEEN_IDLE_MS, seenAt: now, now })).toBe(true)
  })
  it('fast-forwards a kept folder only when clean, on a branch and fully in main', () => {
    const ok = { dirty: false, onBranch: true, headInMain: true, current: false }
    expect(fastForwardDecision(ok)).toBe('ff')
    expect(fastForwardDecision({ ...ok, current: true })).toBe('current')
    expect(fastForwardDecision({ ...ok, dirty: true })).toBe('keep')
    expect(fastForwardDecision({ ...ok, dirty: null })).toBe('keep')
    expect(fastForwardDecision({ ...ok, onBranch: false })).toBe('keep')
    expect(fastForwardDecision({ ...ok, headInMain: false })).toBe('keep')
    expect(fastForwardDecision({ ...ok, headInMain: null })).toBe('keep')
  })
  it('only rebuildable ignored files may be lost; a .env or notes may not', () => {
    expect(isRebuildable('node_modules/')).toBe(true)
    expect(isRebuildable('app/node_modules/')).toBe(true)
    expect(isRebuildable('out/')).toBe(true)
    expect(isRebuildable('debug.log')).toBe(true)
    expect(unsavedIgnored(['node_modules/', 'dist/', '.superagent/'])).toEqual([])
    expect(unsavedIgnored(['node_modules/', '.env', 'notes/secret.md'])).toEqual([
      '.env',
      'notes/secret.md'
    ])
  })
})

describe("what the repo's .gitignore says a rule is", () => {
  const file = [
    'node_modules',
    '',
    '# onnxruntime wasm, copied from node_modules by scripts/copy-ort.mjs',
    'src/renderer/public/ort/',
    '',
    '# Apple notarization credentials for release builds — never commit',
    '.env',
    '',
    '# compiled by native/build.sh',
    'native/simfb',
    'native/siminput',
    '',
    '# my notes, generated by hand',
    'notes/',
    '',
    'scratch/'
  ]
  const at = (rule: string): number => file.indexOf(rule) + 1
  it('made things may go', () => {
    expect(commentSaysRebuildable(file, at('src/renderer/public/ort/'))).toBe(true)
    expect(commentSaysRebuildable(file, at('native/simfb'))).toBe(true)
    expect(commentSaysRebuildable(file, at('native/siminput'))).toBe(true)
    expect(commentSaysRebuildable(['# Generated by xcodegen', '*.xcodeproj'], 2)).toBe(true)
  })
  it('secrets, notes and rules with no comment stay', () => {
    expect(commentSaysRebuildable(file, at('.env'))).toBe(false)
    expect(commentSaysRebuildable(file, at('notes/'))).toBe(false)
    expect(commentSaysRebuildable(file, at('scratch/'))).toBe(false)
    expect(commentSaysRebuildable(file, at('node_modules'))).toBe(false)
  })
})
