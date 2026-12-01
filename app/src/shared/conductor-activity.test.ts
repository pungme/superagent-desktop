import { describe, it, expect } from 'vitest'
import { activityAt, byActivity, orderAgents, type ConductorSession } from './conductor'

const s = (chatId: string, over: Partial<ConductorSession> = {}): ConductorSession => ({
  chatId,
  title: chatId,
  ticket: null,
  summary: '',
  status: 'idle',
  state: 'waiting',
  updatedAt: 0,
  ...over
})

describe('activityAt', () => {
  it('is the newest of its last write, its latest sentence and a hand-set state', () => {
    expect(activityAt(s('a', { updatedAt: 10 }))).toBe(10)
    expect(activityAt(s('a', { updatedAt: 10, latestAt: 30 }))).toBe(30)
    expect(
      activityAt(
        s('a', { updatedAt: 10, latestAt: 30, hand: { state: 'later', by: 'person', at: 50 } })
      )
    ).toBe(50)
    expect(activityAt(s('a', { updatedAt: 0 }))).toBe(0)
  })
})

describe('byActivity', () => {
  it('puts the most recently active first, not the highest number', () => {
    // The screenshot's Waiting group: #139 … #103 by number; #105 was the last one active.
    const rows = [139, 126, 121, 120, 119, 109, 106, 105, 103].map((n, i) =>
      s(`c${n}`, { ticket: n, updatedAt: n === 105 ? 9_000 : 1_000 - i })
    )
    expect(rows.sort(byActivity).map((x) => x.ticket)).toEqual([
      105, 139, 126, 121, 120, 119, 109, 106, 103
    ])
  })
  it('breaks a tie by number, then numberless after, then id: a total order', () => {
    const a = s('a', { ticket: 101, updatedAt: 5 })
    const b = s('b', { ticket: 104, updatedAt: 5 })
    const c = s('c', { updatedAt: 5 })
    const d = s('d', { updatedAt: 5 })
    expect([c, a, d, b].sort(byActivity).map((x) => x.chatId)).toEqual(['b', 'a', 'c', 'd'])
    expect(byActivity(a, a)).toBe(0)
  })
  it('takes held times when given', () => {
    const a = s('a', { updatedAt: 1 })
    const b = s('b', { updatedAt: 2 })
    const held = (x: ConductorSession): number => (x.chatId === 'a' ? 9 : 0)
    expect([a, b].sort((x, y) => byActivity(x, y, held)).map((x) => x.chatId)).toEqual(['a', 'b'])
  })
})

describe('orderAgents keeps the section order and sorts by activity inside each', () => {
  const list = [
    s('done-old', { state: 'done', updatedAt: 1 }),
    s('wait-old', { updatedAt: 2, ticket: 139 }),
    s('work', { state: 'working', status: 'working', updatedAt: 3 }),
    s('done-new', { state: 'done', updatedAt: 90 }),
    s('wait-new', { updatedAt: 80, ticket: 103 }),
    s('later', { state: 'later', updatedAt: 100 }),
    s('ask', { state: 'needs-you', status: 'needs-you', updatedAt: 0 }),
    s('closed-old', { state: 'closed', status: 'closed', updatedAt: 1 }),
    s('closed-new', { state: 'closed', status: 'closed', updatedAt: 70 })
  ]
  it('All', () => {
    expect(orderAgents(list, 'active').map((x) => x.chatId)).toEqual([
      'ask',
      'work',
      'later',
      'wait-new',
      'wait-old',
      'done-new',
      'done-old'
    ])
  })
  it('each filter tab', () => {
    expect(orderAgents(list, 'waiting').map((x) => x.chatId)).toEqual(['wait-new', 'wait-old'])
    expect(orderAgents(list, 'done').map((x) => x.chatId)).toEqual(['done-new', 'done-old'])
    expect(orderAgents(list, 'closed').map((x) => x.chatId)).toEqual(['closed-new', 'closed-old'])
  })
})
