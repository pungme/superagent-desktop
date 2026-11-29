import { describe, it, expect } from 'vitest'
import { overviewParts, overviewText } from './conductor-overview'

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
