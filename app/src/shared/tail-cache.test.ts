import { describe, expect, it } from 'vitest'
import { EventTails, type TailRow } from './tail-cache'

/** A store of events with the reads counted, and tails over it as store.ts makes them. */
function setup(maxChats?: number): {
  log: Map<string, TailRow[]>
  add: (chat: string, kind: string, tell?: boolean) => void
  tails: EventTails<TailRow>
  reads: () => number
} {
  const log = new Map<string, TailRow[]>()
  let reads = 0
  const isText = (r: TailRow): boolean => r.kind === 'user' || r.kind === 'assistant'
  const reader = (has: (r: TailRow) => boolean) => (chat: string, n: number) => {
    reads++
    return (log.get(chat) ?? []).filter(has).reverse().slice(0, n)
  }
  const tails = new EventTails<TailRow>(
    {
      all: { read: reader(() => true), has: () => true },
      text: { read: reader(isText), has: isText }
    },
    (chat) => log.get(chat)?.at(-1)?.seq ?? 0,
    maxChats
  )
  const add = (chat: string, kind: string, tell = true): void => {
    const rows = log.get(chat) ?? []
    log.set(chat, rows)
    const row = { seq: (rows.at(-1)?.seq ?? 0) + 1, kind, data: `${kind}${rows.length}` }
    rows.push(row)
    if (tell) tails.append(chat, row)
  }
  return { log, add, tails, reads: () => reads }
}
const seqs = (rows: TailRow[]): number[] => rows.map((r) => r.seq)

describe('EventTails', () => {
  it('reads a chat once, however many events follow and whatever shorter length is asked for', () => {
    const { add, tails, reads } = setup()
    for (const k of ['user', 'tool', 'assistant', 'tool']) add('a', k)
    expect(seqs(tails.get('text', 'a', 10))).toEqual([1, 3])
    add('a', 'tool')
    add('a', 'assistant')
    expect(seqs(tails.get('text', 'a', 10))).toEqual([1, 3, 6])
    expect(seqs(tails.get('text', 'a', 2))).toEqual([3, 6])
    expect(reads()).toBe(1)
    // The chat has no more than that, so a longer tail needs no read either.
    expect(seqs(tails.get('text', 'a', 500))).toEqual([1, 3, 6])
    expect(reads()).toBe(1)
  })

  it('answers exactly what a fresh read would, for every length, through a long random log', () => {
    const { log, add, tails } = setup()
    const kinds = ['user', 'assistant', 'tool', 'tool_result', 'tool', 'thinking']
    let r = 7
    const next = (m: number): number => (r = (r * 1103515245 + 12345) % 2147483648) % m
    for (let i = 0; i < 3000; i++) {
      add('a', kinds[next(kinds.length)], next(50) !== 0)
      if (next(9) === 0) {
        const n = [1, 8, 16, 120, 400][next(5)]
        const text = log.get('a')!.filter((x) => x.kind === 'user' || x.kind === 'assistant')
        expect(seqs(tails.get('text', 'a', n))).toEqual(seqs(text.slice(-n)))
        expect(seqs(tails.get('all', 'a', n))).toEqual(seqs(log.get('a')!.slice(-n)))
      }
    }
  })

  it('reads again when the store changed behind it: an event it was not told of, a clear, a delete', () => {
    const { log, add, tails, reads } = setup()
    add('a', 'user')
    tails.get('text', 'a', 10)
    add('a', 'assistant', false)
    expect(seqs(tails.get('text', 'a', 10))).toEqual([1, 2])
    log.delete('a')
    expect(tails.get('text', 'a', 10)).toEqual([])
    // Emptied and written again up to the same number: forgotten on the clear (store.ts).
    add('a', 'user')
    tails.get('text', 'a', 10)
    log.delete('a')
    tails.forget('a')
    add('a', 'assistant')
    expect(tails.get('text', 'a', 10).map((x) => x.kind)).toEqual(['assistant'])
    // Read: first, the untold event, the delete, after the clear. The event after the delete was told.
    expect(reads()).toBe(4)
  })

  it('a glance says the same as get, and keeps nothing for a chat it did not hold', () => {
    const { add, tails, reads } = setup()
    for (const k of ['user', 'tool', 'assistant', 'user']) add('a', k)
    expect(seqs(tails.glance('text', 'a', 2))).toEqual([3, 4])
    expect(seqs(tails.glance('text', 'a', 2))).toEqual([3, 4])
    expect(reads()).toBe(2)
    expect(seqs(tails.get('text', 'a', 2))).toEqual([3, 4])
    add('a', 'user')
    expect(seqs(tails.glance('text', 'a', 2))).toEqual([4, 5])
    expect(reads()).toBe(3)
  })

  it('a list of 450 agents walked again and again is read once', () => {
    const { add, tails, reads } = setup()
    for (let i = 0; i < 450; i++) add(`c${i}`, 'user')
    for (let walk = 0; walk < 3; walk++) for (let i = 0; i < 450; i++) tails.get('text', `c${i}`, 8)
    expect(reads()).toBe(450)
  })

  it('hands out a copy, shapes the rows without touching them, and keeps only so many chats', () => {
    const { add, tails, reads } = setup(2)
    for (const c of ['a', 'b', 'c']) add(c, 'user')
    add('a', 'assistant')
    tails.get('text', 'a', 5).reverse()
    expect(seqs(tails.get('text', 'a', 5))).toEqual([1, 2])
    tails.get('text', 'b', 5)
    tails.get('text', 'a', 5)
    tails.get('text', 'c', 5) // b, not asked for the longest, goes
    expect(reads()).toBe(3)
    tails.get('text', 'a', 5)
    expect(reads()).toBe(3)
    tails.get('text', 'b', 5)
    expect(reads()).toBe(4)
  })
})
