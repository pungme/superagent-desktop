import { describe, it, expect } from 'vitest'
import { isRedirectResult, plainWhy, outcomeOfResult, outcomeOf, receiptVerdicts, type ReceiptCall } from './conductor-receipts'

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

describe('a change to a card', () => {
  const UPDATE = 'mcp__cove-browser__conductor_update_session'
  it('reads as made only when it was (a refused one said "Updated")', () => {
    const no = outcomeOfResult('#275 "Sums"\n- title: the person gave this title: it is theirs. [agent:c1]', true)
    expect(no.outcome).toBe('failed')
    const call = (outcome: 'ok' | 'failed'): ReceiptCall => ({ id: 'u', name: UPDATE, ref: { ticket: 275 }, outcome })
    expect(receiptVerdicts([call('failed')]).get('u')).toBe('failed')
    expect(shown([call('ok')])).toEqual(['u'])
    // A later change that went through does not take the refusal back.
    expect(receiptVerdicts([call('failed'), { ...call('ok'), id: 'v' }]).get('u')).toBe('failed')
  })
})

describe('a call that was cut is not a refusal (2026-12-24, "Not sent #149 The user doesn\'t want to proceed…")', () => {
  // Verbatim from the person's chat.
  const RAW =
    "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
  const RAN = `${RAW} Correction to the text above: this call was stopped while running, not refused before it ran. It may have run in part or in full`
  const saved = (why: string, id = 'a'): ReceiptCall => ({ id, name: SEND, ref: { ticket: 149 }, outcome: 'failed', why })

  it('says it was stopped before it ran, live and in a chat saved with the raw text', () => {
    expect(outcomeOfResult(RAW, true)).toEqual({ outcome: 'failed', why: 'It was stopped before it ran.' })
    expect(plainWhy(saved(RAW).why)).toBe('It was stopped before it ran.')
    expect(receiptVerdicts([saved(RAW)]).get('a')).toBe('failed')
  })
  it('shows nothing once it was sent after all, or when it was cut while running (it arrives)', () => {
    const again: ReceiptCall = { id: 'b', name: SEND, ref: { ticket: 149, chatId: 'c' }, outcome: 'ok' }
    expect([...receiptVerdicts([saved(RAW), again]).values()]).toEqual(['hide', 'show'])
    expect(receiptVerdicts([saved(RAN)]).get('a')).toBe('hide')
    expect(receiptVerdicts([{ ...saved(RAN), ...outcomeOfResult(RAN, true) }]).get('a')).toBe('hide')
  })
  it("Claude's other words: skipped never ran; the ones that do not say who ended it stay neutral", () => {
    const skipped =
      '[Tool call skipped: the turn ended to deliver the message that follows before this call ran. Nothing refused it; re-run it if still needed.]'
    expect(plainWhy(skipped)).toBe('It was stopped before it ran.')
    for (const w of [
      "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.",
      '[Request interrupted by user for tool use]'
    ]) {
      expect(outcomeOfResult(w, true)).toEqual({ outcome: 'failed', why: 'It was stopped before it finished.' })
      expect(receiptVerdicts([saved(w)]).get('a')).toBe('failed')
    }
  })
  it("the person's own No still reads as one", () => {
    const no = 'The user declined this action in Superagent.'
    const said = RAW.replace(/STOP.*/, 'To tell you how to proceed, the user said:\nnot this one')
    for (const w of [no, said]) {
      expect(outcomeOfResult(w, true)).toEqual({ outcome: 'failed', why: w })
      expect(receiptVerdicts([saved(w)]).get('a')).toBe('failed')
    }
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

import moff from '../../../shared/fixtures/held-twin-moff-2026-12-02.json'
import { collapseReceipts, receiptBrief, type ReceiptStep } from './conductor-receipts'

describe('one task, one receipt (MOFF 2026-12-02)', () => {
  const steps = moff.calls.map((c) => ({ ...c, turn: 1 }) as ReceiptStep)
  const run = (s: ReceiptStep[]): ReturnType<typeof collapseReceipts> =>
    collapseReceipts(s, receiptVerdicts(s))

  it('the real four receipts read as one Started line naming the agent left, with the real brief', () => {
    const { verdicts, merges } = run(steps)
    const shownIds = [...verdicts].filter(([, v]) => v === 'show').map(([id]) => id)
    expect(shownIds).toEqual([steps[0].id])
    const m = merges.get(steps[0].id)!
    expect(m.ref).toMatchObject({ chatId: steps[2].ref!.chatId, ticket: 167 })
    expect(m.text).toMatch(/^Pung \(MOFF/)
    expect(m.text).not.toMatch(/Start the held brief|Ignore the previous line/)
    expect(m.queued).toBe(false)
  })

  it('never shows a stub as a brief, and drops a re-send preamble', () => {
    expect(receiptBrief(steps[1].route!.text)).toBe('')
    expect(receiptBrief(steps[2].route!.text)).toMatch(/^Pung \(MOFF/)
    expect(receiptBrief('Fix the header.')).toBe('Fix the header.')
  })

  it('calls in different turns, or a send and a close without a spawn, stay apart', () => {
    const apart = steps.map((s, i) => ({ ...s, turn: i }))
    expect([...run(apart).verdicts].filter(([, v]) => v === 'show')).toHaveLength(4)
    const noSpawn = steps.slice(2)
    expect([...run(noSpawn).verdicts].filter(([, v]) => v === 'show')).toHaveLength(2)
  })

  it('two different new agents in one turn stay two lines', () => {
    const two: ReceiptStep[] = [
      { id: 'a', name: SPAWN, ref: { chatId: 'c1', title: 'Header' }, outcome: 'ok', turn: 1 },
      { id: 'b', name: SPAWN, ref: { chatId: 'c2', title: 'Footer' }, outcome: 'ok', turn: 1 }
    ]
    expect([...run(two).verdicts].filter(([, v]) => v === 'show')).toHaveLength(2)
  })
})

describe('a spawn Superagent sent to the agent that had it (route-match, 2026-12-07)', () => {
  it('reads as a send, and a later send to the same agent stays its own line', () => {
    const text =
      'Sent to #169. This went to #169 instead of starting a new agent: you quoted a message about #169. [agent:c169]'
    expect(isRedirectResult(text)).toBe(true)
    expect(isRedirectResult('Started #170 (id c170). Its agent is on it. [agent:c170]')).toBe(false)
    expect(outcomeOfResult(text, false).outcome).toBe('ok')
    const s: ReceiptStep[] = [
      { id: 'a', name: SPAWN, ref: { title: 'Ticket for the spike', chatId: 'c169' }, outcome: 'ok', redirected: true, turn: 1 },
      { id: 'b', name: SEND, ref: { ticket: 169, chatId: 'c169' }, outcome: 'ok', turn: 1 }
    ]
    const { verdicts, merges } = collapseReceipts(s, receiptVerdicts(s))
    expect(verdicts.get('a')).toBe('show')
    expect(verdicts.get('b')).toBe('show')
    expect(merges.size).toBe(0)
  })
})

import { foldRefusals, refusalReason } from './conductor-receipts'

describe('refused closes fold into one quiet line', () => {
  const CLOSE = 'mcp__cove-browser__conductor_close_session'
  const no = (id: string, ticket: number, why: string, turn = 1): ReceiptStep => ({
    id, name: CLOSE, ref: { ticket }, outcome: 'failed', why, turn
  })
  const WHY =
    'Not closed: Not finished: unmerged work (commits that are not on main yet: its folder). Ask the person exactly this, as an ask block, and only on "Close anyway" call this again'
  const fold = (s: ReceiptStep[]): ReturnType<typeof foldRefusals> => foldRefusals(s, receiptVerdicts(s))

  it('one turn of refusals is one line, an agent tried twice counts once', () => {
    const { verdicts, folds } = fold([no('a', 280, WHY), no('b', 281, WHY), no('c', 280, WHY)])
    expect([...verdicts.values()]).toEqual(['failed', 'hide', 'hide'])
    expect(folds.get('a')).toEqual({
      names: ['#280', '#281'],
      why: 'unmerged work (commits that are not on main yet: its folder)',
      detail:
        '#280: unmerged work (commits that are not on main yet: its folder)\n#281: unmerged work (commits that are not on main yet: its folder)'
    })
  })
  it('different reasons go to the tooltip; one refusal and other turns stay apart', () => {
    expect(fold([no('a', 1, 'Not closed: It is still working.'), no('b', 2, WHY)]).folds.get('a')!.why).toBe('')
    expect(fold([no('a', 1, WHY, 1), no('b', 2, WHY, 2)]).folds.size).toBe(0)
  })
  it('one that then closed is not told as refused', () => {
    const { folds } = fold([no('a', 1, WHY), no('b', 2, WHY), { ...no('c', 1, ''), outcome: 'ok', ref: { ticket: 1 } }])
    expect(folds.size).toBe(0)
  })
  it('what is meant for the Conductor stays out of the chat', () => {
    expect(refusalReason('Not closed: It is still working. Next: nothing. Do not ask')).toBe('It is still working')
  })
})
