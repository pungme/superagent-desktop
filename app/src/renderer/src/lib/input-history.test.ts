import { describe, expect, it } from 'vitest'
import { IDLE, mergeHistory, stepHistory } from './input-history'

const L = ['one', 'two', 'three']

describe('stepHistory', () => {
  it('up on an empty box recalls the newest and keeps the draft', () => {
    const s = stepHistory(L, IDLE, 'up', '', 0, 0)!
    expect(s.text).toBe('three')
    expect(s.state).toEqual({ idx: 2, draft: '' })
  })
  it('up with the caret mid-text does nothing (normal editing)', () => {
    expect(stepHistory(L, IDLE, 'up', 'abc\ndef', 5, 5)).toBeNull()
  })
  it('up at the very start of a draft recalls and remembers the draft', () => {
    expect(stepHistory(L, IDLE, 'up', 'half typed', 0, 0)!.state.draft).toBe('half typed')
  })
  it('walks back and forth, ending on the draft', () => {
    let st = stepHistory(L, IDLE, 'up', 'draft', 0, 0)!
    st = stepHistory(L, st.state, 'up', st.text, 0, 0)!
    expect(st.text).toBe('two')
    st = stepHistory(L, st.state, 'down', st.text, 3, 3)!
    expect(st.text).toBe('three')
    st = stepHistory(L, st.state, 'down', st.text, 5, 5)!
    expect(st.text).toBe('draft')
    expect(st.state.idx).toBeNull()
  })
  it('stops at the oldest', () => {
    expect(stepHistory(L, { idx: 0, draft: '' }, 'up', 'one', 0, 0)).toBeNull()
  })
  it('down when not browsing, or caret not at the end, is left alone', () => {
    expect(stepHistory(L, IDLE, 'down', 'x', 1, 1)).toBeNull()
    expect(stepHistory(L, { idx: 1, draft: '' }, 'down', 'two\nlines', 0, 0)).toBeNull()
  })
  it('esc restores the draft only while browsing', () => {
    expect(stepHistory(L, IDLE, 'esc', 'x', 1, 1)).toBeNull()
    const s = stepHistory(L, { idx: 1, draft: 'mine' }, 'esc', 'two', 0, 0)!
    expect(s.text).toBe('mine')
    expect(s.state.idx).toBeNull()
  })
  it('an empty list recalls nothing', () => {
    expect(stepHistory([], IDLE, 'up', '', 0, 0)).toBeNull()
  })
})

describe('explicit (⌃P / ⌃N)', () => {
  it('recalls from an empty box and walks on wherever the caret is', () => {
    let st = stepHistory(L, IDLE, 'up', '', 0, 0, true)!
    expect(st.text).toBe('three')
    st = stepHistory(L, st.state, 'up', 'three', 2, 2, true)!
    expect(st.text).toBe('two')
    st = stepHistory(L, st.state, 'down', 'two', 1, 1, true)!
    expect(st.text).toBe('three')
  })
  it('leaves a typed draft alone (native ⌃P moves the caret)', () => {
    expect(stepHistory(L, IDLE, 'up', 'typing', 3, 3, true)).toBeNull()
  })
})

describe('mergeHistory', () => {
  it('puts saved-only older messages before the transcript and drops repeats', () => {
    expect(mergeHistory(['old', 'b'], ['b', 'c', 'c'])).toEqual(['old', 'b', 'c'])
  })
})
