import { describe, expect, it } from 'vitest'
import { RoutingReceipts } from './legacy-routing'
import { outcomeOf, receiptVerdicts } from '../renderer/src/lib/conductor-receipts'
import type { WireEventData } from '../shared/companion-protocol'

const CLOSE = 'mcp__cove-browser__conductor_close_session'
const SPAWN = 'mcp__cove-browser__conductor_spawn_session'
const tool = (id: string, name: string, route?: { ticket?: number }): WireEventData => ({
  kind: 'tool',
  id,
  name,
  detail: '',
  ...(route ? { route } : {})
})
const result = (toolId: string, summary: string, ok = true): WireEventData => ({
  kind: 'tool_result',
  toolId,
  ok,
  summary
})

describe('RoutingReceipts (turns no window showed)', () => {
  it('writes a close once its result arrives, with the agent and ok', () => {
    const r = new RoutingReceipts()
    expect(r.take('m', [tool('t1', CLOSE, { ticket: 232 })])).toEqual([])
    const items = r.take('m', [result('t1', 'Closed #232. [agent:c-232]')])
    expect(items).toEqual([
      {
        kind: 'tool',
        tool: {
          id: 't1',
          name: CLOSE,
          detail: '',
          ref: { ticket: 232, chatId: 'c-232' },
          outcome: 'ok'
        }
      }
    ])
    // What the window then draws: the receipt, not "Not closed".
    const t = (items[0] as { tool: Parameters<typeof outcomeOf>[0] }).tool
    expect(receiptVerdicts([t]).get('t1')).toBe('show')
  })

  it('a refused call is failed with its reason', () => {
    const r = new RoutingReceipts()
    r.take('m', [tool('t1', SPAWN)])
    const [it] = r.take('m', [result('t1', 'Refused: a session for #12 exists', false)]) as {
      tool: { outcome?: string; why?: string }
    }[]
    expect(it.tool.outcome).toBe('failed')
    expect(it.tool.why).toBe('Refused: a session for #12 exists')
  })

  it('keeps order with other events and lets other tools through at once', () => {
    const r = new RoutingReceipts()
    const items = r.take('m', [
      tool('b', 'Bash'),
      tool('t1', CLOSE),
      result('t1', 'Closed. [agent:x]'),
      { kind: 'assistant', id: 'a1', text: 'Closed it.' }
    ])
    expect(items.map((i) => (i.kind === 'tool' ? i.tool.id : i.kind))).toEqual(['b', 't1', 'msg'])
  })

  it('a call with no result by the turn end is written as not done, with why', () => {
    const r = new RoutingReceipts()
    r.take('m', [tool('t1', CLOSE, { ticket: 9 })])
    const items = r.take('m', [{ kind: 'turn_end', ok: false, subtype: 'error' } as WireEventData])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ tool: { outcome: 'failed', why: /turn ended/ } })
  })

  it('drop forgets what a window took over', () => {
    const r = new RoutingReceipts()
    r.take('m', [tool('t1', CLOSE)])
    r.drop('m')
    expect(r.take('m', [result('t1', 'Closed. [agent:x]')])).toEqual([])
  })
})

describe('older rows main saved with no target and no outcome', () => {
  it('are unknown, so nothing is drawn (they used to read "Not closed")', () => {
    const bare = { id: 't', name: CLOSE }
    expect(outcomeOf(bare)).toBe('pending')
    expect(receiptVerdicts([bare]).get('t')).toBe('hide')
  })
  it('marks a spawn Superagent sent to the agent that had it', () => {
    const r = new RoutingReceipts()
    r.take('m', [tool('t9', SPAWN)])
    const [item] = r.take('m', [
      result('t9', 'Sent to #169. This went to #169 instead of starting a new agent: same ticket WD-1. [agent:c169]')
    ])
    expect(item).toMatchObject({ kind: 'tool', tool: { outcome: 'ok', redirected: true, ref: { chatId: 'c169' } } })
  })
})
