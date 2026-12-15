import { describe, expect, it } from 'vitest'
import { splitAgentRefs } from './agent-chips'

describe('splitAgentRefs', () => {
  it('finds the reference a drop wrote and keeps the rest', () => {
    const parts = splitAgentRefs('agent WD-516 (#251) "refunded deals release" what is 516?')
    expect(parts).toEqual([
      { ref: { key: 'WD-516', ticket: 251, title: 'refunded deals release' } },
      ' what is 516?'
    ])
  })
  it('handles a number-only agent, mid-sentence, and several', () => {
    const parts = splitAgentRefs('compare agent #12 "A b" with agent #13 now')
    expect(parts).toEqual([
      'compare ',
      { ref: { key: null, ticket: 12, title: 'A b' } },
      ' with ',
      { ref: { key: null, ticket: 13, title: '' } },
      ' now'
    ])
  })
  it('leaves ordinary text alone', () => {
    expect(splitAgentRefs('the agent is fine, agent #x')).toEqual(['the agent is fine, agent #x'])
  })
})
