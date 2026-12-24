import { describe, expect, it } from 'vitest'
import { OpenCalls } from './open-calls'

const use = (...calls: [string, string, Record<string, unknown>][]): Record<string, unknown> => ({
  type: 'assistant',
  message: { content: calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })) }
})
const result = (id: string): Record<string, unknown> => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id }] }
})

describe('the calls a turn has open', () => {
  it('the first one runs and the next starts when it ends (a deploy and an order made together)', () => {
    const c = new OpenCalls()
    c.event(use(['b', 'Bash', { command: 'npm run deploy' }]), 1000)
    c.event(use(['s', 'mcp__cove-browser__conductor_send_to_session', { ticket: 149, text: 'Go' }]), 1700)
    expect(c.running()).toMatchObject({ id: 'b', what: 'npm run deploy', since: 1000 })
    expect(c.list().map((x) => x.what)).toEqual(['npm run deploy', 'conductor_send_to_session #149 "Go"'])
    c.event(result('b'), 40_000)
    expect(c.running()).toMatchObject({ id: 's', since: 40_000 })
    c.event(result('s'))
    expect(c.running()).toBeUndefined()
  })
  it("leaves a sub-agent's calls out, and the end of the turn clears it", () => {
    const c = new OpenCalls()
    c.event({ ...use(['x', 'Bash', {}]), parent_tool_use_id: 'p' })
    expect(c.list()).toEqual([])
    c.event(use(['b', 'Bash', {}]))
    c.event({ type: 'result' })
    expect(c.list()).toEqual([])
  })
})
