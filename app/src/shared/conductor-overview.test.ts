import { describe, it, expect } from 'vitest'
import {
  leadLine,
  overviewParts,
  overviewText,
  pickLead,
  stripAgents,
  stripFit,
  stripKind,
  STRIP_MAX
} from './conductor-overview'

describe('conductor overview line', () => {
  it('lists needs you, working, idle, loudest first, without zeros', () => {
    expect(overviewParts({ total: 14, needsYou: 2, working: 9 })).toEqual([
      { kind: 'ask', n: 2, label: '2 need you' },
      { kind: 'busy', n: 9, label: '9 working' },
      { kind: 'idle', n: 3, label: '3 idle' }
    ])
    expect(overviewParts({ total: 5, needsYou: 0, working: 0 }).map((p) => p.label)).toEqual([
      '5 idle'
    ])
    expect(overviewParts({ total: 1, needsYou: 1, working: 0 }).map((p) => p.label)).toEqual([
      '1 needs you'
    ])
    expect(overviewParts({ total: 0, needsYou: 0, working: 0 })).toEqual([])
  })

  it('never shows a negative idle when counts race', () => {
    expect(overviewParts({ total: 2, needsYou: 1, working: 3 }).map((p) => p.kind)).toEqual([
      'ask',
      'busy'
    ])
  })

  it('says everything in the tooltip', () => {
    expect(overviewText({ total: 14, needsYou: 2, working: 9, reviewing: 1 })).toBe(
      '2 need you · 9 working · 3 idle · 1 in review · 14 agents'
    )
    expect(overviewText({ total: 1, needsYou: 0, working: 0 })).toBe('1 idle · 1 agent')
  })
})

describe('the Conductor row: lead and bar', () => {
  const a = (state: string, title: string, updatedAt: number) => ({
    state,
    title,
    ticket: null,
    updatedAt
  })
  it('names who needs you before who works, the most recent first', () => {
    const lead = pickLead([
      a('working', 'Split view chats missing', 9),
      a('needs-you', 'Billing address', 2),
      a('needs-you', 'Release notes', 5),
      a('done', 'Old', 10)
    ])
    expect(lead).toEqual({ state: 'needs-you', title: 'Release notes', ticket: null })
    expect(pickLead([a('working', 'A', 1), a('working', 'B', 3)])?.title).toBe('B')
    expect(pickLead([a('waiting', 'A', 1), a('done', 'B', 3)])).toBeUndefined()
  })
  it('shows the state only, loudest first, no agent name', () => {
    const c = { total: 17, needsYou: 2, working: 3, waiting: 10, done: 2 }
    expect(leadLine(c)).toEqual({
      kind: 'ask',
      parts: ['2 need you', '3 working', '10 waiting', '2 done']
    })
    expect(leadLine({ total: 3, needsYou: 1, working: 1, waiting: 1, done: 0 })).toEqual({
      kind: 'ask',
      parts: ['Needs you', '1 working', '1 waiting']
    })
    expect(leadLine({ ...c, needsYou: 0 }).parts[0]).toBe('3 working')
    expect(leadLine({ ...c, needsYou: 0 }).kind).toBe('busy')
    expect(leadLine({ total: 2, needsYou: 0, working: 1, waiting: 1, done: 0 }).parts).toEqual([
      'Working',
      '1 waiting'
    ])
    expect(leadLine({ total: 5, needsYou: 0, working: 0, waiting: 2, done: 3 })).toEqual({
      kind: 'counts',
      parts: ['2 waiting', '3 done']
    })
    expect(leadLine({ total: 0, needsYou: 0, working: 0, waiting: 0, done: 0 }).parts).toEqual([
      'No agents'
    ])
  })
})

describe('the Conductor row: agent rectangles', () => {
  it('orders agents like the list, most recent first within a state, capped', () => {
    const ag = (chatId: string, state: string, updatedAt: number) => ({
      chatId,
      title: chatId,
      ticket: null,
      state,
      updatedAt
    })
    const out = stripAgents([
      ag('d', 'done', 9),
      ag('w1', 'waiting', 1),
      ag('n', 'needs-you', 0),
      ag('b', 'working', 2),
      ag('w2', 'waiting', 5)
    ])
    expect(out.map((x) => x.chatId)).toEqual(['n', 'b', 'w2', 'w1', 'd'])
    const many = Array.from({ length: 40 }, (_, i) => ag(`a${i}`, 'waiting', i))
    expect(stripAgents(many)).toHaveLength(STRIP_MAX)
    expect(stripKind('needs-you')).toBe('ask')
    expect(stripKind('working')).toBe('busy')
  })
  it('fits the width: all when they fit, else room for +N, never more than max', () => {
    // 20px cards overlapping by 6 (a step of 14), "+N" 24px.
    const o = { cell: 20, step: 14, plus: 24, max: 8 }
    expect(stripFit(0, 200, o)).toBe(0)
    // 4 cards: 20 + 3 * 14 = 62.
    expect(stripFit(4, 62, o)).toBe(4)
    // 61 px: 3 cards + "+1" need 3 * 14 + 24 = 66, so 2 + "+2".
    expect(stripFit(4, 61, o)).toBe(2)
    expect(stripFit(17, 300, o)).toBe(8)
    // 118 px: 7 cards + "+N" = 7 * 14 + 24 = 122, 6 = 108.
    expect(stripFit(17, 118, o)).toBe(6)
    expect(stripFit(9, 30, o)).toBe(1)
    // 9 agents, at most 8 visible: 8 + "+1".
    expect(stripFit(9, 400, o)).toBe(8)
  })
})
