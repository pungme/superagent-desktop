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

describe("one card's Delete", () => {
  const unmerged = (): BulkItem => ({
    ...item('u', 'tick'),
    reason: 'unmerged',
    title: 'WD-375 Billing'
  })

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function one(
    plans: BulkPlan[],
    opts: { merge?: { ok: true } | { ok: false; why: string } } = {}
  ) {
    const events: BulkEvent[] = []
    const applied: { ids: string[]; force: string[]; keep: string[] }[] = []
    const asked: unknown[] = []
    const merged: string[] = []
    let n = 0
    const flow = createBulkFlow({
      plan: async (_w, f) => {
        expect(f).toEqual({ kind: 'chats', ids: [expect.any(String)] })
        return plans[Math.min(n++, plans.length - 1)]
      },
      ask: async (r) => {
        asked.push(r)
        return null
      },
      apply: async (_w, ids, force, keep) => {
        applied.push({ ids, force: [...force], keep: [...(keep ?? [])] })
        return {
          removed: ids.map((chatId) => ({ chatId, workspaceId: 'w', title: chatId })),
          kept: []
        }
      },
      unmergedOf: async () => ({ unmerged: 3, branch: 'wd-375' }),
      merge: async (_w, id) => {
        merged.push(id)
        return opts.merge ?? { ok: true }
      },
      announce: (e) => events.push(e),
      undoMs: 5000
    })
    return { flow, events, applied, asked, merged }
  }

  it('a merged agent goes at once: no dialog, hidden with Undo, deleted after the window', async () => {
    vi.useFakeTimers()
    const s = one([plan({ ...item('a', 'go'), title: 'WD-299 Backend latency fix' })])
    expect(await s.flow.deleteOne('w', 'a')).toEqual({ kind: 'started' })
    expect(s.asked).toEqual([])
    expect(s.events[0]).toMatchObject({
      type: 'pending',
      ids: ['a'],
      label: 'WD-299 Backend latency fix'
    })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(s.applied).toEqual([])
    await vi.advanceTimersByTimeAsync(2)
    expect(s.applied).toEqual([{ ids: ['a'], force: [], keep: [] }])
    expect(s.events[1]).toMatchObject({
      type: 'done',
      removed: 1,
      label: 'WD-299 Backend latency fix'
    })
  })

  it('Undo brings it back and deletes nothing', async () => {
    vi.useFakeTimers()
    const s = one([plan(item('a', 'go'))])
    await s.flow.deleteOne('w', 'a')
    const p = s.events[0] as Extract<BulkEvent, { type: 'pending' }>
    expect(s.flow.undo(p.batchId)).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(s.applied).toEqual([])
    expect(s.events[1]).toMatchObject({ type: 'done', undone: true })
  })

  it('real work (a turn, background tasks) is refused before anything is planned', async () => {
    let planned = 0
    const flow = createBulkFlow({
      plan: async () => (planned++, plan(item('a', 'go'))),
      ask: async () => null,
      apply: async () => ({ removed: [], kept: [] }),
      announce: () => undefined,
      prepare: () => 'working'
    })
    expect(await flow.deleteOne('w', 'a')).toEqual({ kind: 'running' })
    expect(planned).toBe(0)
  })

  it('a running agent is refused, a gone one says so', async () => {
    expect(await one([plan(item('r', 'refuse'))]).flow.deleteOne('w', 'r')).toEqual({
      kind: 'running'
    })
    expect(await one([plan()]).flow.deleteOne('w', 'x')).toEqual({ kind: 'gone' })
  })

  it('looking again starts and shows nothing, whatever it finds', async () => {
    vi.useFakeTimers()
    const cases = [
      [item('a', 'go'), 'clear'],
      [{ ...item('a', 'tick'), reason: 'dirty' }, 'holds'],
      [{ ...unmerged(), chatId: 'a' }, 'choose'],
      [item('a', 'refuse'), 'running'],
      [null, 'gone']
    ] as [Parameters<typeof plan>[0] | null, string][]
    for (const [i, kind] of cases) {
      const s = one([i ? plan(i) : plan()])
      expect((await s.flow.lookOne('w', 'a')).kind).toBe(kind)
      await vi.advanceTimersByTimeAsync(20_000)
      expect([s.events, s.applied, s.asked, s.merged]).toEqual([[], [], [], []])
    }
  })

  it('commits not on main: asks the choice first and deletes nothing', async () => {
    const s = one([plan(unmerged())])
    expect(await s.flow.deleteOne('w', 'u')).toEqual({
      kind: 'choose',
      title: 'WD-375 Billing',
      ticket: null,
      unmerged: 3,
      branch: 'wd-375'
    })
    expect(s.events).toEqual([])
    expect(s.applied).toEqual([])
  })

  it('the branch read runs beside the plan, and a failing read never blocks the choice', async () => {
    const order: string[] = []
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
    const mk = (read: () => Promise<{ unmerged: number | null; branch: string | null }>) =>
      createBulkFlow({
        plan: async () => {
          order.push('plan-start')
          await new Promise((r) => setTimeout(r, 30))
          order.push('plan-end')
          return plan(unmerged())
        },
        ask: async () => null,
        apply: async () => ({ removed: [], kept: [] }),
        unmergedOf: () => {
          order.push('git-start')
          return read()
        },
        announce: () => {},
        undoMs: 5000
      })
    const ok = await mk(async () => ({ unmerged: 2, branch: 'b' })).deleteOne('w', 'u')
    // git is started before the plan finishes (it used to start after it)
    expect(order.indexOf('git-start')).toBeLessThan(order.indexOf('plan-end'))
    expect(ok).toMatchObject({ kind: 'choose', unmerged: 2, branch: 'b' })
    const bad = await mk(async () => Promise.reject(new Error('git died'))).deleteOne('w', 'u')
    expect(bad).toMatchObject({ kind: 'choose', unmerged: null, branch: null })
  })

  it('keep branch: only the chat goes (forced, folder kept)', async () => {
    vi.useFakeTimers()
    const s = one([plan(unmerged())])
    expect(await s.flow.deleteOne('w', 'u', 'keep')).toEqual({ kind: 'started' })
    await vi.advanceTimersByTimeAsync(5_001)
    expect(s.applied).toEqual([{ ids: ['u'], force: ['u'], keep: ['u'] }])
  })

  it('discard: forced, folder and branch go', async () => {
    vi.useFakeTimers()
    const s = one([plan(unmerged())])
    await s.flow.deleteOne('w', 'u', 'discard')
    await vi.advanceTimersByTimeAsync(5_001)
    expect(s.applied).toEqual([{ ids: ['u'], force: ['u'], keep: [] }])
  })

  it('merge & delete: merges, judges again, then deletes like a merged agent', async () => {
    vi.useFakeTimers()
    const s = one([plan(unmerged()), plan(item('u', 'go'))])
    expect(await s.flow.deleteOne('w', 'u', 'merge')).toEqual({ kind: 'started' })
    expect(s.merged).toEqual(['u'])
    await vi.advanceTimersByTimeAsync(5_001)
    expect(s.applied).toEqual([{ ids: ['u'], force: [], keep: [] }])
  })

  it('a failed merge deletes nothing and says why', async () => {
    vi.useFakeTimers()
    const s = one([plan(unmerged())], {
      merge: { ok: false, why: 'Its changes conflict with main.' }
    })
    expect(await s.flow.deleteOne('w', 'u', 'merge')).toEqual({
      kind: 'failed',
      why: 'Its changes conflict with main.'
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(s.events).toEqual([])
    expect(s.applied).toEqual([])
  })

  it('a choice never forces an agent the plan says is safe or running', async () => {
    expect(await one([plan(item('r', 'refuse'))]).flow.deleteOne('w', 'r', 'discard')).toEqual({
      kind: 'running'
    })
  })

  it('unsaved files (not commits) go to the confirmation card that lists them', async () => {
    const s = one([plan({ ...item('d', 'tick'), reason: 'dirty' })])
    expect(await s.flow.deleteOne('w', 'd')).toEqual({ kind: 'asked' })
    await Promise.resolve()
    expect(s.asked).toHaveLength(1)
  })
})
