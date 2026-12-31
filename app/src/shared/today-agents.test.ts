import { describe, expect, it } from 'vitest'
import type { ConductorSession } from './conductor'
import type { AgentState } from './conductor-state'
import { attentionLine, buildToday, todayHeadline, type TodayConductor } from './today-agents'

const NOW = new Date('2026-12-03T15:00:00').getTime()
const HOUR = 3_600_000

function s(n: number, state: AgentState, over: Partial<ConductorSession> = {}): ConductorSession {
  return {
    chatId: `c${n}`,
    title: `Agent ${n}`,
    ticket: 100 + n,
    summary: '',
    status:
      state === 'working'
        ? 'working'
        : state === 'needs-you'
          ? 'needs-you'
          : state === 'closed'
            ? 'closed'
            : 'idle',
    state,
    updatedAt: NOW - n * 60_000,
    ...over
  }
}
const one = (sessions: ConductorSession[]): TodayConductor[] => [
  { workspaceId: 'w', name: 'wepush', mainChatId: 'm', sessions }
]

describe('buildToday', () => {
  it('sorts agents into what needs you, what moves and what landed today', () => {
    const t = buildToday(
      one([
        s(1, 'needs-you'),
        s(2, 'ready'),
        s(3, 'working'),
        s(4, 'waiting'),
        s(5, 'later'),
        s(6, 'done', { updatedAt: NOW - HOUR }),
        s(7, 'done', { updatedAt: NOW - 20 * HOUR }),
        s(8, 'idle'),
        s(9, 'closed', { updatedAt: NOW - HOUR })
      ]),
      NOW
    )
    expect(t.needsYou.map((a) => a.s.chatId)).toEqual(['c1'])
    expect(t.ready.map((a) => a.s.chatId)).toEqual(['c2'])
    expect(t.moving.map((a) => a.s.chatId)).toEqual(['c3', 'c5', 'c4'])
    expect(t.landed.map((a) => a.s.chatId)).toEqual(['c6'])
    expect(t.stopped).toBe(1)
    expect(t.working).toBe(1)
  })

  it('a reviewer that is done is not work that landed', () => {
    const t = buildToday(
      one([s(1, 'done', { title: 'Review: Today view', updatedAt: NOW - HOUR })]),
      NOW
    )
    expect(t.landed).toEqual([])
  })

  it('reads an older Mac that sends only status', () => {
    const old = s(1, 'working')
    delete old.state
    expect(buildToday(one([old]), NOW).working).toBe(1)
  })

  it('names the headline from the non-zero parts', () => {
    const t = buildToday(one([s(1, 'needs-you'), s(2, 'needs-you'), s(3, 'working')]), NOW)
    expect(todayHeadline(t)).toBe('2 need you · 1 working')
    expect(todayHeadline(buildToday(one([]), NOW))).toBe('')
  })
})

describe('attentionLine', () => {
  it('names the permission before the question, as the card its Decide opens does', () => {
    const both = s(1, 'needs-you', {
      ask: { question: 'Ship it?', options: [] },
      approval: { requestId: 'r', preview: 'Paste a key', line: 'Needs a key from you' }
    })
    expect(attentionLine(both)).toBe('Needs a key from you')
  })
  it('says the question, the permission or the sign-in it waits for', () => {
    expect(attentionLine(s(1, 'needs-you', { ask: { question: 'Ship it?', options: [] } }))).toBe(
      'Ship it?'
    )
    expect(
      attentionLine(
        s(1, 'needs-you', {
          approval: { requestId: 'r', preview: 'git push\nmore', line: 'Wants to run: git push' }
        })
      )
    ).toBe('Wants to run: git push')
  })
})
