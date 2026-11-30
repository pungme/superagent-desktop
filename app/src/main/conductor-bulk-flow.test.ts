import { describe, it, expect, vi, afterEach } from 'vitest'
import { createBulkFlow, type BulkEvent } from './conductor-bulk-flow'
import type { BulkItem, BulkPlan } from '../shared/conductor-bulk-delete'

const item = (id: string, outcome: BulkItem['outcome']): BulkItem => ({
  chatId: id,
  workspaceId: 'w',
  ticket: null,
  title: id,
  closedAt: 1,
  outcome,
  hasFolder: false
})
const plan = (...i: BulkItem[]): BulkPlan => ({ items: i, missing: [] })

function setup(p: BulkPlan, answer: string[] | null) {
  const events: BulkEvent[] = []
  const applied: { ids: string[]; force: string[] }[] = []
  const asked: unknown[] = []
  const flow = createBulkFlow({
    plan: async () => p,
    ask: async (r) => {
      asked.push(r)
      return answer
    },
    apply: async (_w, ids, force) => {
      applied.push({ ids, force: [...force] })
      return {
        removed: ids.map((chatId) => ({ chatId, workspaceId: 'w', title: chatId })),
        kept: []
      }
    },
    announce: (e) => events.push(e),
    undoMs: 8000
  })
  return { flow, events, applied, asked }
}

afterEach(() => vi.useRealTimers())

describe('the delete flow', () => {
  it('asks ONCE, waits the undo window, then deletes the safe ones', async () => {
    vi.useFakeTimers()
    const s = setup(plan(item('a', 'go'), item('b', 'go'), item('c', 'tick')), [])
    const p = s.flow.start('w', { kind: 'closed' })
    await vi.advanceTimersByTimeAsync(7_999)
    expect(s.applied).toEqual([])
    expect(s.events[0]).toMatchObject({ type: 'pending', ids: ['a', 'b'], ms: 8000 })
    await vi.advanceTimersByTimeAsync(2)
    expect(await p).toBe('Deleted 2 agents.')
    expect(s.asked).toHaveLength(1)
    expect(s.applied).toEqual([{ ids: ['a', 'b'], force: [] }])
    expect(s.events[1]).toMatchObject({ type: 'done', undone: false, removed: 2 })
  })

  it('a ticked agent goes too; a tick on a refused or unknown id does nothing', async () => {
    vi.useFakeTimers()
    const s = setup(plan(item('a', 'go'), item('c', 'tick'), item('r', 'refuse')), [
      'c',
      'r',
      'zzz'
    ])
    const p = s.flow.start('w', { kind: 'closed' })
    await vi.advanceTimersByTimeAsync(8_001)
    await p
    expect(s.applied[0].ids).toEqual(['a', 'c'])
  })

  it('Undo inside the window deletes nothing', async () => {
    vi.useFakeTimers()
    const s = setup(plan(item('a', 'go')), [])
    const p = s.flow.start('w', { kind: 'closed' })
    await vi.advanceTimersByTimeAsync(3_000)
    const pending = s.events[0] as Extract<BulkEvent, { type: 'pending' }>
    expect(s.flow.undo(pending.batchId)).toBe(true)
    expect(await p).toMatch(/undid/)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(s.applied).toEqual([])
    expect(s.events[1]).toMatchObject({ type: 'done', undone: true })
    expect(s.flow.undo(pending.batchId)).toBe(false)
  })

  it('cancelling the confirmation deletes nothing and never starts the window', async () => {
    const s = setup(plan(item('a', 'go')), null)
    expect(await s.flow.start('w', { kind: 'closed' })).toMatch(/did not confirm/)
    expect(s.events).toEqual([])
    expect(s.applied).toEqual([])
  })

  it('asks nothing when there is nothing to delete or all are running', async () => {
    const none = setup(plan(), [])
    expect(await none.flow.start('w', { kind: 'closed' })).toMatch(/Nothing to delete/)
    const busy = setup(plan(item('r', 'refuse')), [])
    expect(await busy.flow.start('w', { kind: 'closed' })).toMatch(/running/)
    expect(none.asked.length + busy.asked.length).toBe(0)
  })
})
