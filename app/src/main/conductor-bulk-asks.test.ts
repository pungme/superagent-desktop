import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WireBulkEvent } from '../shared/companion-protocol'
import type { BulkItem } from '../shared/conductor-bulk-delete'
import type { TriageItem } from '../shared/conductor-triage'
import { BulkAsks } from './conductor-bulk-asks'

const item = (chatId: string, outcome: BulkItem['outcome']): BulkItem => ({
  chatId,
  workspaceId: 'w',
  ticket: null,
  title: chatId,
  closedAt: 1,
  outcome,
  hasFolder: true
})
const found = (chatId: string, verdict: TriageItem['verdict']): TriageItem => ({
  chatId,
  verdict,
  words: 'w',
  details: []
})

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(
  items = [item('safe', 'go'), item('work', 'tick'), item('held', 'tick'), item('run', 'refuse')]
) {
  const windows: { channel: string; type?: string; how?: string }[] = []
  const phones: WireBulkEvent[] = []
  const over: string[] = []
  let now = 1000
  const asks = new BulkAsks({
    windows: (channel, p) => windows.push({ channel, ...(p as object) }),
    phones: (e) => phones.push(e),
    over: (id) => over.push(id),
    now: () => now
  })
  const open = (requestId = 'r1'): Promise<string[] | null> =>
    asks.ask({
      requestId,
      workspaceId: 'w',
      filter: { kind: 'closed' },
      plan: { items, missing: [7] },
      by: 'agent'
    })
  const sorted = (): void =>
    asks.triage({
      type: 'done',
      requestId: 'r1',
      items: [found('work', 'ask'), found('held', 'keep')]
    })
  return { asks, windows, phones, over, open, sorted, tick: (ms: number) => (now += ms) }
}

afterEach(() => vi.useRealTimers())

describe('one delete question, on the Mac and every phone', () => {
  it('goes to both, with the same agents', () => {
    const s = setup()
    void s.open()
    expect(s.windows[0].channel).toBe('conductor:bulk-ask')
    expect(s.phones[0]).toMatchObject({
      type: 'ask',
      ask: { requestId: 'r1', filter: 'closed', by: 'agent', missing: [7] }
    })
    const e = s.phones[0] as Extract<WireBulkEvent, { type: 'ask' }>
    expect(e.ask.items.map((i) => [i.chatId, i.outcome])).toEqual([
      ['safe', 'go'],
      ['work', 'tick'],
      ['held', 'tick'],
      ['run', 'refuse']
    ])
  })

  it('the first answer counts, closes every copy, and a later one is told it is gone', async () => {
    const s = setup()
    const p = s.open()
    s.sorted()
    expect(s.asks.answer('r1', ['work'])).toBe('ok')
    expect(await p).toEqual(['work'])
    expect(s.asks.answer('r1', null)).toBe('gone')
    expect(s.windows.at(-1)).toMatchObject({ type: 'settled', how: 'confirmed' })
    expect(s.phones.at(-1)).toMatchObject({ type: 'settled', requestId: 'r1', how: 'confirmed' })
    expect(s.over).toEqual(['r1'])
    expect(s.asks.snapshot().asks).toEqual([])
  })

  it('an answer never reaches past the question: kept, running, safe and unknown ids are cut', async () => {
    const s = setup()
    const p = s.open()
    s.sorted()
    s.asks.answer('r1', ['work', 'held', 'run', 'safe', 'someone-else'])
    expect(await p).toEqual(['work'])
  })

  it('a yes before the work is saved is refused and the question stays open', async () => {
    const s = setup()
    const p = s.open()
    expect(s.asks.answer('r1', ['work'])).toBe('checking')
    expect(s.asks.answer('r1', [])).toBe('checking')
    expect(s.asks.get('r1')).not.toBeNull()
    // Cancel needs no check.
    expect(s.asks.answer('r1', null)).toBe('ok')
    expect(await p).toBeNull()
    expect(s.phones.at(-1)).toMatchObject({ how: 'cancelled' })
  })

  it('nothing to check: a plain yes is enough', async () => {
    const s = setup([item('safe', 'go')])
    const p = s.open()
    expect(s.asks.answer('r1', [])).toBe('ok')
    expect(await p).toEqual([])
  })

  it('nobody answers: it runs out everywhere and deletes nothing', async () => {
    vi.useFakeTimers()
    const s = setup()
    const p = s.open()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(await p).toBeNull()
    expect(s.windows.at(-1)).toMatchObject({ type: 'settled', how: 'expired' })
    expect(s.phones.at(-1)).toMatchObject({ type: 'settled', how: 'expired' })
  })

  it('a phone that connects later gets what is open, how far the check is and what is left to undo', () => {
    const s = setup()
    void s.open()
    s.asks.triage({ type: 'progress', requestId: 'r1', done: 1, total: 2 })
    expect(s.asks.snapshot().asks[0]).toMatchObject({ progress: { done: 1, total: 2 } })
    s.sorted()
    expect(s.asks.snapshot().asks[0].sorted?.map((i) => i.chatId)).toEqual(['work', 'held'])
    s.asks.event({ type: 'pending', workspaceId: 'w', batchId: 'b', ids: ['safe'], ms: 8000 })
    s.tick(3000)
    expect(s.asks.snapshot().undo).toEqual([
      { batchId: 'b', workspaceId: 'w', ids: ['safe'], ms: 5000 }
    ])
    s.asks.event({
      type: 'done',
      workspaceId: 'w',
      batchId: 'b',
      undone: true,
      removed: 0,
      kept: 0
    })
    expect(s.asks.snapshot().undo).toEqual([])
  })

  it('a window that opens it after the check is over hears the result again', () => {
    const s = setup()
    void s.open()
    s.sorted()
    s.windows.length = 0
    s.asks.repeat('r1')
    expect(s.windows).toMatchObject([{ channel: 'conductor:triage-event', type: 'done' }])
  })
})
