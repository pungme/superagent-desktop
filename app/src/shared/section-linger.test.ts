import { describe, it, expect } from 'vitest'
import {
  emptyLinger,
  lingerPlace,
  stepLinger,
  LINGER_MS,
  ARRIVE_MS,
  type Placed
} from './section-linger'
import type { AgentState } from './conductor-state'

const g = (s: Placed): AgentState => s.state as AgentState
const sx = (chatId: string, state: AgentState): Placed => ({ chatId, state, status: 'idle' as const })

describe('section linger', () => {
  it('shows the first list as it is', () => {
    const st = stepLinger(emptyLinger(), [sx('a', 'needs-you')], g, 0, { first: true })
    expect(st.lingers.size).toBe(0)
  })
  it('holds a card in its old section for LINGER_MS, then releases it with an arrival', () => {
    let st = stepLinger(emptyLinger(), [sx('a', 'needs-you')], g, 0, { first: true })
    st = stepLinger(st, [sx('a', 'working')], g, 100)
    expect(st.lingers.get('a')?.to).toBe('working')
    expect(lingerPlace([sx('a', 'working')], st.lingers)[0].state).toBe('needs-you')
    st = stepLinger(st, [sx('a', 'working')], g, 100 + LINGER_MS - 1)
    expect(st.lingers.size).toBe(1)
    st = stepLinger(st, [sx('a', 'working')], g, 100 + LINGER_MS)
    expect(st.lingers.size).toBe(0)
    expect(st.arrived.has('a')).toBe(true)
    st = stepLinger(st, [sx('a', 'working')], g, 100 + LINGER_MS + ARRIVE_MS)
    expect(st.arrived.size).toBe(0)
  })
  it('releases cards that changed within the same moment together', () => {
    let st = stepLinger(
      emptyLinger(),
      [sx('a', 'needs-you'), sx('b', 'working')],
      g,
      0,
      { first: true }
    )
    st = stepLinger(st, [sx('a', 'working'), sx('b', 'working')], g, 1000)
    st = stepLinger(st, [sx('a', 'working'), sx('b', 'done')], g, 1120)
    st = stepLinger(st, [sx('a', 'working'), sx('b', 'done')], g, 2000)
    expect(st.lingers.size).toBe(0)
    expect([...st.arrived.keys()].sort()).toEqual(['a', 'b'])
  })
  it('keeps the first place when a card moves again, and drops it when it returns', () => {
    let st = stepLinger(emptyLinger(), [sx('a', 'needs-you')], g, 0, { first: true })
    st = stepLinger(st, [sx('a', 'working')], g, 10)
    st = stepLinger(st, [sx('a', 'waiting')], g, 20)
    expect(st.lingers.get('a')?.fromGroup).toBe('needs-you')
    expect(st.lingers.get('a')?.to).toBe('waiting')
    st = stepLinger(st, [sx('a', 'needs-you')], g, 30)
    expect(st.lingers.size).toBe(0)
  })
  it('does not linger with reduced motion, a closed card or a card that is gone', () => {
    let st = stepLinger(emptyLinger(), [sx('a', 'needs-you')], g, 0, { first: true })
    st = stepLinger(st, [sx('a', 'working')], g, 10, { reduced: true })
    expect(st.lingers.size).toBe(0)
    st = stepLinger(emptyLinger(), [sx('a', 'needs-you')], g, 0, { first: true })
    st = stepLinger(st, [{ chatId: 'a', state: 'done', status: 'closed' }], g, 10)
    expect(st.lingers.size).toBe(0)
    st = stepLinger(emptyLinger(), [sx('a', 'needs-you')], g, 0, { first: true })
    st = stepLinger(st, [sx('a', 'working')], g, 10)
    st = stepLinger(st, [], g, 20)
    expect(st.lingers.size).toBe(0)
  })
})
