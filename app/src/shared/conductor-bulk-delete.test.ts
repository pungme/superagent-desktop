import { describe, it, expect } from 'vitest'
import {
  bulkResultLine,
  outcomeOf,
  parseBefore,
  selectRows,
  willGo,
  type BulkItem,
  type BulkRow
} from './conductor-bulk-delete'

const DAY = 86_400_000
const row = (n: number, closedAt: number | null, running = false): BulkRow => ({
  chatId: `c${n}`,
  ticket: n,
  closedAt,
  running
})

describe('selectRows', () => {
  const rows = [row(1, 10 * DAY), row(2, 50 * DAY), row(3, null), row(4, 60 * DAY, true)]
  it('closed: only closed ones', () => {
    expect(selectRows(rows, { kind: 'closed' }).picked.map((r) => r.ticket)).toEqual([1, 2, 4])
  })
  it('closed: skips the ones kept by the person', () => {
    expect(
      selectRows(rows, { kind: 'closed' }, new Set(['c2'])).picked.map((r) => r.ticket)
    ).toEqual([1, 4])
  })
  it('closed-before: strictly before the date', () => {
    const f = { kind: 'closed-before', before: 50 * DAY } as const
    expect(selectRows(rows, f).picked.map((r) => r.ticket)).toEqual([1])
  })
  it('numbers: any state, ignores Keep, reports missing', () => {
    const r = selectRows(rows, { kind: 'numbers', tickets: [3, 2, 9] }, new Set(['c2']))
    expect(r.picked.map((x) => x.ticket)).toEqual([2, 3])
    expect(r.missing).toEqual([9])
  })
})

describe('outcomeOf', () => {
  it('safe goes, a running agent is refused, every other doubt wants a tick', () => {
    expect(outcomeOf({ safe: true })).toBe('go')
    expect(outcomeOf({ safe: false, reason: 'running' })).toBe('refuse')
    for (const reason of [
      'unmerged',
      'dirty',
      'unknown',
      'shared',
      'link',
      'project-folder'
    ] as const)
      expect(outcomeOf({ safe: false, reason })).toBe('tick')
  })
})

describe('willGo', () => {
  const it_ = (id: string, outcome: BulkItem['outcome']): BulkItem => ({
    chatId: id,
    workspaceId: 'w',
    ticket: null,
    title: id,
    closedAt: null,
    outcome,
    hasFolder: false
  })
  const plan = {
    items: [it_('a', 'go'), it_('b', 'tick'), it_('c', 'tick'), it_('d', 'refuse')],
    missing: []
  }
  it('go ones always, ticked ones only when ticked, refused never', () => {
    expect(willGo(plan, new Set()).map((i) => i.chatId)).toEqual(['a'])
    expect(willGo(plan, new Set(['b', 'd'])).map((i) => i.chatId)).toEqual(['a', 'b'])
  })
})

describe('words', () => {
  it('result line', () => {
    expect(bulkResultLine({ removed: 3, kept: [] })).toBe('Deleted 3 agents.')
    expect(bulkResultLine({ removed: 1, kept: [{ title: 'X', reason: 'running' }] })).toBe(
      'Deleted 1 agent. Kept 1: X (still running).'
    )
    expect(bulkResultLine({ removed: 0, kept: [], undone: true })).toMatch(/undid/)
  })
  it('parseBefore reads a date or "30 days"', () => {
    const now = Date.UTC(2026, 10, 30)
    expect(parseBefore('2026-11-01', now)).toBe(Date.UTC(2026, 10, 1))
    expect(parseBefore('30 days', now)).toBe(now - 30 * DAY)
    expect(parseBefore('last tuesday', now)).toBeNull()
  })
})

import {
  fileList,
  flagWords,
  projectEditsLine,
  sharedEditsOf,
  type DirtyFile
} from './conductor-bulk-delete'
import { isRebuildable, unsavedIgnored } from './conductor-cleanup'

describe('whose edits are they (an agent with no folder of its own)', () => {
  const W = { from: 1000_000, to: 2000_000 }
  const old: DirtyFile = { path: '/p/desk/Sidebar.tsx', mtime: 10 }
  const mine: DirtyFile = { path: '/p/desk/new.ts', mtime: 1500_000 }
  const later: DirtyFile = { path: '/p/desk/later.ts', mtime: 9000_000 }

  it('snapshot: only files new or changed since, and while it was around', () => {
    const snapshot = { at: W.from, files: { [old.path]: 10 } }
    expect(sharedEditsOf({ dirty: [old, mine, later], snapshot, edited: null, window: W })).toEqual(
      [mine.path]
    )
  })
  it('snapshot: a file already dirty then and changed again while it ran is its', () => {
    const snapshot = { at: W.from, files: { [old.path]: 10 } }
    const again = { ...old, mtime: 1200_000 }
    expect(sharedEditsOf({ dirty: [again], snapshot, edited: null, window: W })).toEqual([old.path])
  })
  it('no snapshot: full paths from its transcript decide, any time', () => {
    expect(
      sharedEditsOf({
        dirty: [old, mine],
        snapshot: null,
        edited: { full: [old.path], names: [] },
        window: W
      })
    ).toEqual([old.path])
  })
  it('no snapshot: a file inside an untracked folder it wrote into', () => {
    const dir: DirtyFile = { path: '/p/desk/drafts', mtime: 10 }
    expect(
      sharedEditsOf({
        dirty: [dir],
        snapshot: null,
        edited: { full: ['/p/desk/drafts/a.md'], names: [] },
        window: W
      })
    ).toEqual([dir.path])
  })
  it('no snapshot: a bare name counts only for a file changed while it was around', () => {
    expect(
      sharedEditsOf({
        dirty: [old, mine],
        snapshot: null,
        edited: { full: [], names: ['Sidebar.tsx', 'new.ts'] },
        window: W
      })
    ).toEqual([mine.path])
  })
  it('nothing known: none are its', () => {
    expect(sharedEditsOf({ dirty: [old, mine], snapshot: null, edited: null, window: W })).toEqual(
      []
    )
  })
})

describe('words', () => {
  it('names the files', () => {
    expect(fileList(['a/b.ts'])).toBe('b.ts')
    expect(fileList(['a.ts', 'b.ts', 'c.ts'])).toBe('a.ts, b.ts and c.ts')
    expect(fileList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b and 3 more')
    expect(flagWords('dirty', undefined, ['app/e2e/zz.spec.ts'])).toBe(
      'unsaved in its folder: zz.spec.ts'
    )
    expect(flagWords('dirty')).toBe('unsaved changes in its folder')
    expect(flagWords('edited-shared', undefined, ['x/Sidebar.tsx'])).toBe(
      'changed Sidebar.tsx in your project folder (they stay)'
    )
  })
  it('the project folder line is calm and says they stay', () => {
    expect(projectEditsLine({ files: Array(9).fill('f'), beforeAgents: true }, 9)).toBe(
      'The main folder has 9 uncommitted edits from before these agents; they stay.'
    )
    expect(projectEditsLine({ files: ['f'], beforeAgents: false }, 1)).toBe(
      'The main folder has 1 uncommitted edit; it stays.'
    )
  })
})

describe('what an agent copy may lose', () => {
  it('before/after builds are rebuildable', () => {
    for (const p of ['app/out-before/', 'app/out-after/', 'dist-old/', '.p83-before-out/'])
      expect(isRebuildable(p)).toBe(true)
    expect(isRebuildable('app/outline.md')).toBe(false)
    expect(isRebuildable('notes/out.md')).toBe(false)
    expect(isRebuildable('check-out')).toBe(false)
  })
  it('a .superagent at any depth is moved, not lost', () => {
    expect(unsavedIgnored(['app/.superagent/', '.superagent/', 'app/.env'])).toEqual(['app/.env'])
  })
})
