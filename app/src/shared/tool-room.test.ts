import { describe, it, expect } from 'vitest'
import { toolRoomFit, CHAT_MIN, TOOL_MIN, COMPACT_FLOOR } from './conductor-split'

describe('a tool open in the Conductor', () => {
  const both = CHAT_MIN + TOOL_MIN + 6
  it('never folds the sidebar, whatever the width', () => {
    for (let room = 0; room <= 2000; room += 5)
      expect(toolRoomFit(room).collapseSidebar).toBe(false)
  })
  it('narrows the tool, then hides the agents, then puts the tool above the chat', () => {
    expect(toolRoomFit(both + COMPACT_FLOOR)).toMatchObject({ hideAgents: false, stackTool: false })
    expect(toolRoomFit(both + COMPACT_FLOOR - 1)).toMatchObject({
      hideAgents: true,
      stackTool: false
    })
    expect(toolRoomFit(both)).toMatchObject({ hideAgents: true, stackTool: false })
    expect(toolRoomFit(both - 1)).toMatchObject({ hideAgents: true, stackTool: true })
  })
  it('an unmeasured row changes nothing', () => {
    expect(toolRoomFit(0)).toEqual({ collapseSidebar: false, hideAgents: false, stackTool: false })
  })
})
