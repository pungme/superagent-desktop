import { describe, expect, it } from 'vitest'
import { chatTab, isTabOf } from './chat-tabs'

describe('the tab that stands for a chat', () => {
  const tabs = [{ id: 'w::c::t1' }, { id: 'w::c::t2', active: true }]
  it('is the first tab while there is one, else the one in front, else any', () => {
    expect(chatTab([...tabs, { id: 'w::c' }], 'w::c')).toBe('w::c')
    expect(chatTab(tabs, 'w::c')).toBe('w::c::t2')
    expect(chatTab([tabs[0]], 'w::c')).toBe('w::c::t1')
  })
  it('is the first tab again when there are none', () => expect(chatTab([], 'w::c')).toBe('w::c'))
  it("knows another chat's tab", () =>
    expect(['w::c', 'w::c::t1', 'w::cc', 'w::d::t1', 7, null].map((id) => isTabOf(id, 'w::c'))).toEqual([true, true, false, false, false, false]))
})
