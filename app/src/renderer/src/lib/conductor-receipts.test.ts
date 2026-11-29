import { describe, it, expect } from 'vitest'
import { outcomeOfResult, outcomeOf, receiptVerdicts, type ReceiptCall } from './conductor-receipts'

const SPAWN = 'mcp__cove-browser__conductor_spawn_session'
const SEND = 'mcp__cove-browser__conductor_send_to_session'
const RENAME = 'mcp__cove-browser__conductor_rename_session'

const shown = (calls: ReceiptCall[]): string[] =>
  [...receiptVerdicts(calls)].filter(([, v]) => v === 'show').map(([id]) => id)

describe('outcomeOfResult', () => {
  it('is ok only when the result names the agent and is no error', () => {
    expect(outcomeOfResult('Started #139 (id c1). Its agent is on it. [agent:c1]', false)).toEqual({
      outcome: 'ok'
    })
    expect(
      outcomeOfResult('That brief asks for something the person has not asked for.', true).outcome
    ).toBe('failed')
    // A refusal without the error flag (a backend that drops it) still names no agent.
    expect(outcomeOfResult('No new session started: WD-1 already has one.', false).outcome).toBe(
      'failed'
    )
  })

  it('reads a failure that names the agent, and strips the marker from the reason', () => {
    const r = outcomeOfResult('Not sent: the agent is gone [agent:c9]', false)
    expect(r).toEqual({ outcome: 'failed', why: 'Not sent: the agent is gone' })
    expect(outcomeOfResult('Sent to #12. [agent:c9]', true).outcome).toBe('failed')
  })
})

describe('receiptVerdicts', () => {
  it('a refused spawn followed by a successful one gives exactly one Started, the numbered one', () => {
    // As stored by the live handler.
    const live: ReceiptCall[] = [
      {
        id: 'a',
        name: SPAWN,
        ref: { title: 'Approval strip shows the command' },
        outcome: 'failed',
        why: 'Refused'
      },
      {
        id: 'b',
        name: SPAWN,
        ref: { title: 'Approval strip shows the command', chatId: 'c139' },
        outcome: 'ok'
      }
    ]
    expect(shown(live)).toEqual(['b'])
    expect(receiptVerdicts(live).get('a')).toBe('hide')
    // As saved before outcomes were kept: only the success carries the agent id from its result.
    const old: ReceiptCall[] = [
      { id: 'a', name: SPAWN, ref: { title: 'Approval strip shows the command' } },
      { id: 'b', name: SPAWN, ref: { title: 'Approval strip shows the command', chatId: 'c139' } }
    ]
    expect(shown(old)).toEqual(['b'])
    expect(old.find((c) => c.id === 'b')!.ref!.chatId).toBe('c139')
  })

  it('hides a failure retried with a reworded title right after', () => {
    const calls: ReceiptCall[] = [
      { id: 'a', name: SPAWN, ref: { title: 'Old title' }, outcome: 'failed' },
      { id: 'b', name: SPAWN, ref: { title: 'New title', chatId: 'c2' }, outcome: 'ok' }
    ]
    expect(receiptVerdicts(calls).get('a')).toBe('hide')
  })

  it('keeps a quiet failure line when nothing succeeded after it', () => {
    const calls: ReceiptCall[] = [
      { id: 'a', name: SPAWN, ref: { title: 'Fix header' }, outcome: 'failed', why: 'Refused' },
      { id: 'x', name: 'Bash' },
      { id: 'b', name: RENAME, ref: { ticket: 5, chatId: 'c5' }, outcome: 'ok' }
    ]
    const v = receiptVerdicts(calls)
    expect(v.get('a')).toBe('failed')
    expect(v.get('b')).toBe('show')
    expect(v.has('x')).toBe(false)
  })

  it('shows nothing while a call is pending', () => {
    expect(
      receiptVerdicts([{ id: 'a', name: SEND, ref: { ticket: 3 }, outcome: 'pending' }]).get('a')
    ).toBe('hide')
  })

  it('applies to sends: a failed send then a sent one to the same agent shows one Sent', () => {
    const calls: ReceiptCall[] = [
      { id: 'a', name: SEND, ref: { ticket: 3, chatId: 'c3' }, outcome: 'failed' },
      { id: 'm', name: SPAWN, ref: { title: 'Other', chatId: 'c4' }, outcome: 'ok' },
      { id: 'b', name: SEND, ref: { ticket: 3, chatId: 'c3' }, outcome: 'ok' }
    ]
    expect(shown(calls)).toEqual(['m', 'b'])
  })

  it('reads old transcripts by the agent id the result left', () => {
    expect(outcomeOf({ id: 'a', name: SPAWN, ref: { title: 'T' } })).toBe('failed')
    expect(outcomeOf({ id: 'a', name: SPAWN, ref: { title: 'T', chatId: 'c' } })).toBe('ok')
  })
})
