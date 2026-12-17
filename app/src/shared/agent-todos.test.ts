import { describe, expect, it } from 'vitest'
import { isTodosTool, parseTodosCall } from './agent-todos'
import { taskInfo } from '../main/transcript'

describe('agent_todos', () => {
  it('maps pending/doing/done to the store statuses', () => {
    const items = [
      { text: 'a', status: 'done' },
      { text: ' b  c ', status: 'doing' },
      { text: 'd', status: 'pending' },
      { text: '', status: 'done' }
    ]
    expect(parseTodosCall({ items })).toEqual([
      { text: 'a', status: 'completed' },
      { text: 'b c', status: 'in_progress' },
      { text: 'd', status: 'pending' }
    ])
    expect(parseTodosCall({})).toBeUndefined()
  })
  it('is read like a TodoWrite by the progress tracker', () => {
    expect(isTodosTool('mcp__cove-browser__agent_todos')).toBe(true)
    expect(taskInfo('mcp__cove-browser__agent_todos', { items: [{ text: 'x', status: 'done' }] })).toEqual({
      todos: [{ text: 'x', status: 'completed' }]
    })
  })
})
