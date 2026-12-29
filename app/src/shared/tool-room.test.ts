import { describe, it, expect } from 'vitest'
import { toolRoomFit, CHAT_MIN, TOOL_MIN, COMPACT_FLOOR, ROOM_SLACK } from './conductor-split'

describe('tool room preserves the sidebar before compact agents', () => {
  const minimum = CHAT_MIN + TOOL_MIN + 6
  it('narrows tools, then hides agents without folding the sidebar', () => {
    expect(toolRoomFit(minimum + COMPACT_FLOOR, 300, false)).toEqual({
      collapseSidebar: false,
      hideAgents: false
    })
    expect(toolRoomFit(minimum + 10, 300, false)).toEqual({
      collapseSidebar: false,
      hideAgents: true
    })
  })
  it('folds only when the tool and readable chat cannot fit', () => {
    expect(toolRoomFit(minimum - 1, 300, false)).toEqual({
      collapseSidebar: true,
      hideAgents: true
    })
    expect(toolRoomFit(minimum + ROOM_SLACK, 300, true).collapseSidebar).toBe(false)
    expect(toolRoomFit(minimum + 1, 300, true).collapseSidebar).toBe(true)
  })
  it('never folds a sidebar hidden by the person or an unmeasured row', () => {
    expect(toolRoomFit(600, 0, false).collapseSidebar).toBe(false)
    expect(toolRoomFit(0, 300, false)).toEqual({ collapseSidebar: false, hideAgents: false })
  })
  it('reserves an explicitly opened second file tree', () => {
    expect(toolRoomFit(minimum + 100, 300, false, 220).collapseSidebar).toBe(true)
  })
})
