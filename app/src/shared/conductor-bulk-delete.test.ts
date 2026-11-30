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
