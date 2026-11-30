import { describe, it, expect } from 'vitest'
import {
  leadLine,
  overviewParts,
  overviewText,
  pickLead,
  stripAgents,
  rowLines,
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
  it('says what to look at first, else the counts', () => {
    const c = { total: 17, needsYou: 2, working: 3, waiting: 10, done: 2 }
    expect(leadLine(c, { state: 'needs-you', title: 'Release notes', ticket: null })).toEqual({
      kind: 'ask',
      label: '2 need you',
      title: 'Release notes',
      more: 0
    })
    expect(
      leadLine({ ...c, needsYou: 0 }, { state: 'working', title: 'Split view', ticket: null })
    ).toEqual({ kind: 'busy', label: 'Working on', title: 'Split view', more: 2 })
    expect(
      leadLine({ total: 5, needsYou: 0, working: 0, waiting: 2, done: 3 }, undefined).label
    ).toBe('2 waiting · 3 done')
    expect(
      leadLine({ total: 0, needsYou: 0, working: 0, waiting: 0, done: 0 }, undefined).label
    ).toBe('No agents')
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
  it('names up to three agents as text: needs you, working, waiting; done only counted', () => {
    const ag = (chatId: string, state: string) => ({ chatId, title: chatId, ticket: null, state })
    const r = rowLines(
      [
        ag('w1', 'waiting'),
        ag('d', 'done'),
        ag('n', 'needs-you'),
        ag('b', 'working'),
        ag('l', 'later'),
        ag('w2', 'waiting')
      ],
      { total: 6, done: 1 }
    )
    expect(r.shown.map((x) => x.chatId)).toEqual(['n', 'b', 'w1'])
    expect(r.all.map((x) => x.chatId)).toEqual(['n', 'b', 'w1', 'w2', 'l'])
    expect(r.more).toBe(2)
    expect(r.done).toBe(1)
  })
  it('counts agents the overview did not carry, and shows no more line for three or fewer', () => {
    const ag = (chatId: string, state: string) => ({ chatId, title: chatId, ticket: null, state })
    const few = rowLines([ag('a', 'working'), ag('d', 'done')], { total: 2, done: 1 })
    expect(few.more).toBe(0)
    expect(few.done).toBe(1)
    // 40 agents, 12 done, the overview carried 24: 28 are alive, 3 shown, 25 more.
    const many = rowLines(
      Array.from({ length: 24 }, (_, i) => ag(`a${i}`, 'waiting')),
      { total: 40, done: 12 }
    )
    expect(many.shown).toHaveLength(3)
    expect(many.more).toBe(25)
    expect(many.rest).toBe(4)
    expect(many.done).toBe(12)
    expect(rowLines([], { total: 0 })).toEqual({ shown: [], all: [], more: 0, rest: 0, done: 0 })
  })
})
