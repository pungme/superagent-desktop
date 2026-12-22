import { describe, expect, it } from 'vitest'
import { Unanswered } from './unanswered'

const says = (id: string | undefined, type = 'text', extra = {}): Record<string, unknown> => ({
  type: 'assistant',
  message: { id, content: [{ type }] },
  ...extra
})
const stepDone = (extra = {}): Record<string, unknown> => ({
  type: 'user',
  message: { content: [{ type: 'tool_result' }] },
  ...extra
})
const open = (u: Unanswered<string>): string[] => u.take().map((s) => s.item)

describe('what the agent has not answered yet', () => {
  it('sent inside a step: open until it speaks after the step', () => {
    const u = new Unanswered<string>(true)
    u.add('first', { opens: true })
    u.event(says('m1', 'tool_use'))
    u.add('earlier', {})
    expect(open(u)).toEqual(['earlier'])
    u.add('earlier', {})
    u.event(stepDone())
    u.event(says('m1', 'tool_use')) // the rest of the same message is no answer
    u.event(says('m2', 'thinking')) // nor is thinking
    u.event(stepDone({ parent_tool_use_id: 't' })) // nor a sub-agent's work
    u.event(says('sub', 'text', { parent_tool_use_id: 't' }))
    expect(open(u)).toEqual(['earlier'])
    u.add('earlier', {})
    u.event(stepDone())
    u.event(says('m3'))
    expect(open(u)).toEqual([])
  })
  it('sent while a request was already on its way: that reply is not for it', () => {
    const u = new Unanswered<string>(true)
    u.event(stepDone())
    u.add('late', {})
    u.event(says('m2', 'tool_use'))
    expect(open(u)).toEqual(['late'])
  })
  it('a turn that ends: Claude starts the queued message as its own turn, the others are done', () => {
    for (const [claude, left] of [
      [true, ['queued']],
      [false, []]
    ] as const) {
      const u = new Unanswered<string>(claude)
      u.add('first', { opens: true })
      u.add('queued', {})
      u.event({ type: 'result' })
      expect(open(u)).toEqual(left)
    }
  })
  it('agents without message ids are read by the step alone', () => {
    const u = new Unanswered<string>(false)
    u.add('a', {})
    u.event(says(undefined, 'tool_use'))
    u.event(stepDone())
    u.event(says(undefined))
    expect(open(u)).toEqual([])
  })
  it('held ones are told apart until they are written', () => {
    const u = new Unanswered<string>(true)
    u.add('x', { held: true })
    expect(u.take()).toEqual([{ item: 'x', held: true }])
    u.add('x', { held: true })
    u.written()
    expect(u.take()).toMatchObject([{ item: 'x', held: false }])
  })
})
