import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  STATUS_TOOL_RULE,
  DONE_BY_TOOL,
  foldStatusRows,
  askBlockOf,
  parseStatusCall,
  statusLineOf,
  statusOfRow,
  withStatus,
  withoutProtocol,
  type AgentStatusCall,
  type EventRow
} from './agent-status'
import { ASK_RULE, judgeReply, honestDone } from './conductor-state'
import { finishKind } from './conductor-finish'
import { askRisk, obviousPick } from './ask-answer'
import { extractAsk, pendingAsk } from './ask-block'
import { askThread } from './ask-link'
import { awaitsPerson } from './awaits-person'
import { VERIFY_BRIEF } from './conductor'

const REAL = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'agent-status-2026-12-01.json'), 'utf8')
) as { r253: string; r233Wait: string; r233Ask: string; reminder: string }
const MID = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'mid-work-218-2026-12-01.json'), 'utf8')
) as { replies: string[] }
const WIFI = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'self-answer-124-2026-12-01.json'), 'utf8')
) as { events: { seq: number; ts: number; kind: string; text: string }[] }

/** A chat's rows the way store.ts hands them out. */
let seq = 0
const row = (kind: string, data: Record<string, unknown>): EventRow => ({
  seq: ++seq,
  ts: seq,
  kind,
  data: JSON.stringify({ kind, ...data })
})
const user = (text: string): EventRow => row('user', { text })
const said = (text: string): EventRow => row('assistant', { id: `a${seq}`, text })
const status = (call: AgentStatusCall): EventRow =>
  row('tool', {
    id: `t${seq}`,
    name: 'mcp__cove-browser__agent_status',
    detail: '',
    agentStatus: call
  })
const textOf = (r: EventRow): string => (JSON.parse(r.data) as { text: string }).text
const lastReply = (rows: EventRow[]): string =>
  textOf([...rows].reverse().find((r) => r.kind === 'assistant')!)

/** The real ask of a reply as an agent_status ask. */
function askOf(reply: string): AgentStatusCall['ask'] {
  const a = pendingAsk(reply)!
  return {
    question: a.question!,
    options: a.options,
    multiple: a.multiple,
    ...(a.next ? { next: a.next } : {})
  }
}
const withoutAskBlock = (t: string): string => t.replace(/```ask\s*\n[\s\S]*?```/g, '').trim()

describe('agent_status input', () => {
  it('takes the five states and trims what it is given', () => {
    for (const state of ['done', 'needs_you', 'waiting_on', 'ready_to_check', 'working'])
      expect(parseStatusCall({ state, summary: 'x' })?.state).toBe(state)
    expect(parseStatusCall({ state: 'finished', summary: 'x' })).toBeNull()
    expect(parseStatusCall(null)).toBeNull()
    const c = parseStatusCall({
      state: 'needs_you',
      summary: '  pick  one ',
      ask: {
        question: 'Which?',
        options: [{ label: 'A', hint: 'first' }, 'B'],
        next: 'then I build it'
      }
    })
    expect(c).toEqual({
      state: 'needs_you',
      summary: 'pick one',
      ask: {
        question: 'Which?',
        options: [{ label: 'A', hint: 'first' }, { label: 'B' }],
        next: 'then I build it'
      }
    })
    // An ask with no options is no ask.
    expect(
      parseStatusCall({ state: 'needs_you', summary: 'x', ask: { question: 'Q', options: [] } })
        ?.ask
    ).toBeUndefined()
  })

  it('takes a structured wait', () => {
    expect(
      parseStatusCall({ state: 'waiting_on', summary: 's', wait: { kind: 'agent', agent: '#238' } })
        ?.wait
    ).toEqual({ kind: 'agent', agent: '#238' })
    expect(
      parseStatusCall({
        state: 'waiting_on',
        summary: 's',
        wait: { kind: 'release', product: 'desktop', version: 'beta.90' }
      })?.wait
    ).toEqual({ kind: 'release', product: 'desktop', version: 'beta.90' })
    expect(
      parseStatusCall({ state: 'waiting_on', summary: 's', wait: { kind: 'nope' } })?.wait
    ).toBeUndefined()
  })
})

describe('a turn that ends with the agent_status call: the call says where it stands', () => {
  const report =
    'Fixed the header spacing and pushed 1a2b3c4d to main. Typecheck and the header tests pass.'

  it('done is Done, whatever words of the report sound like the person (#253)', () => {
    expect(
      judgeReply(withStatus(report, { state: 'done', summary: 'header fixed' }))
    ).toMatchObject({
      state: 'done',
      marked: true
    })
    // #253's real report: notes that say "until you pick an answer" never make it "your decision".
    const r = withStatus(REAL.r253.replace(/\n+DONE\s*$/, ''), {
      state: 'done',
      summary: 'beta.90 out'
    })
    expect(judgeReply(r).state).toBe('done')
    expect(finishKind(r)).toMatchObject({ report: true, kind: 'done' })
  })

  it('needs_you with an ask is Needs you, its ask the card question', () => {
    const ask = { question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'Not yet' }] }
    const r = withStatus(report, { state: 'needs_you', summary: 'a go', ask })
    expect(judgeReply(r).state).toBe('needs-you')
    expect(pendingAsk(r)?.question).toBe('Ship it?')
    expect(pendingAsk(r)?.options.map((o) => o.label)).toEqual(['Yes', 'Not yet'])
  })

  it('needs_you without an ask is a wait for the person, never amber', () => {
    const r = withStatus(report, { state: 'needs_you', summary: 'your go on the release' })
    expect(judgeReply(r)).toMatchObject({ state: 'waiting' })
  })

  it('waiting_on and ready_to_check say what', () => {
    expect(
      judgeReply(withStatus(report, { state: 'waiting_on', summary: 's', waiting_on: 'CI' }))
    ).toMatchObject({
      state: 'waiting',
      why: 'CI'
    })
    expect(
      judgeReply(
        withStatus(report, { state: 'ready_to_check', summary: 'the sidebar in dark mode' })
      )
    ).toMatchObject({ state: 'ready', why: 'the sidebar in dark mode' })
  })

  it('working is never a finish, whatever DONE line the words had', () => {
    const r = withStatus(`${report}\n\nDONE`, { state: 'working', summary: 'tests still running' })
    expect(judgeReply(r).state).not.toBe('done')
    expect(finishKind(r).report).toBe(false)
  })

  it("the call beats the reply's own status line", () => {
    const r = withStatus(`${report}\n\nDONE`, {
      state: 'waiting_on',
      summary: 's',
      waiting_on: 'CI'
    })
    expect(r).not.toMatch(/\nDONE$/)
    expect(judgeReply(r).state).toBe('waiting')
    expect(statusLineOf({ state: 'done', summary: '' })).toBe(DONE_BY_TOOL)
  })

  it('honest Done reads the call too (and still wants nothing running, nothing unread)', () => {
    const r = withStatus(report, { state: 'done', summary: 'done' })
    expect(
      honestDone({ reply: r, unread: 0, generating: false, background: 0, lastTurn: 'ok' })
    ).toEqual({ done: true })
    expect(
      honestDone({ reply: r, unread: 1, generating: false, background: 0, lastTurn: 'ok' }).done
    ).toBe(false)
  })
})

describe('a turn without the call: read from its words, as before (fallback)', () => {
  it('keeps the status-line rules', () => {
    expect(judgeReply('All set.\n\nDONE').state).toBe('done')
    expect(judgeReply('Building.\n\nWAITING ON CI')).toMatchObject({ state: 'waiting', why: 'CI' })
    expect(judgeReply(REAL.r233Ask).state).toBe('needs-you')
  })

  it('#253: a DONE report never reads as Waiting for words in passing', () => {
    expect(judgeReply(REAL.r253)).toMatchObject({ state: 'done' })
  })

  it('mid-turn narration never counts as finished (#218)', () => {
    for (const reply of MID.replies) {
      expect(judgeReply(reply).state).not.toBe('done')
      expect(finishKind(reply).report).toBe(false)
    }
  })
})

describe('folding the call into the stored rows (what every reader in main gets)', () => {
  it('applies to the turn’s last reply, whether the call came before or after it', () => {
    const after = foldStatusRows([
      user('go'),
      said('Working on it.'),
      said('Fixed.'),
      status({ state: 'done', summary: 'fixed' })
    ])
    expect(after.map((r) => r.kind)).toEqual(['user', 'assistant', 'assistant'])
    expect(lastReply(after)).toBe(`Fixed.\n\n${DONE_BY_TOOL}`)
    const before = foldStatusRows([
      user('go'),
      status({ state: 'done', summary: 'fixed' }),
      said('Fixed.')
    ])
    expect(lastReply(before)).toBe(`Fixed.\n\n${DONE_BY_TOOL}`)
  })

  it('a turn that only called it reads as its summary', () => {
    const rows = foldStatusRows([
      user('go'),
      status({ state: 'waiting_on', summary: 'CI runs', waiting_on: 'CI' })
    ])
    expect(lastReply(rows)).toBe('CI runs\n\nWAITING ON CI')
  })

  it('a call belongs to its own turn only', () => {
    const rows = foldStatusRows([
      user('a'),
      said('first'),
      status({ state: 'done', summary: 'x' }),
      user('b'),
      said('Now the UI tests…')
    ])
    expect(lastReply(rows)).toBe('Now the UI tests…')
    expect(judgeReply(lastReply(rows)).state).not.toBe('done')
  })

  it('rows without a call are returned as they were', () => {
    const rows = [user('a'), said('b')]
    expect(foldStatusRows(rows)).toBe(rows)
  })

  it("#233's real ask given only to the tool opens the same question as the ask block did", () => {
    const ask = askOf(REAL.r233Ask)
    const rows = foldStatusRows([
      user('measure it'),
      said(withoutAskBlock(REAL.r233Ask).replace(/\n*NEEDS YOU:.*$/, '')),
      status({ state: 'needs_you', summary: 'a restart into beta.88', ask })
    ])
    const text = lastReply(rows)
    expect(pendingAsk(text)?.question).toBe(pendingAsk(REAL.r233Ask)?.question)
    expect(pendingAsk(text)?.options).toEqual(pendingAsk(REAL.r233Ask)?.options)
    expect(judgeReply(text).state).toBe('needs-you')
    // The thread (the card, the ask sync) sees it open until a pick.
    const thread = askThread(
      rows
        .filter((r) => r.kind !== 'tool')
        .map((r) => ({ kind: r.kind, text: textOf(r), at: r.ts })) as never
    )
    expect(thread.at(-1)?.closed).toBeFalsy()
    // The nudge gate (#247): nothing automatic may answer it.
    expect(
      awaitsPerson({ rows: rows.map((r) => ({ kind: r.kind, text: textOf(r) })) })
    ).not.toBeNull()
  })

  it("#124's Wi-Fi ask through the tool keeps the nudge gate shut", () => {
    const asked = WIFI.events.find((e) => e.kind === 'assistant')!.text
    const rows = foldStatusRows([
      user('(the brief)'),
      said(withoutAskBlock(asked).replace(/\n*NEEDS YOU:.*$/, '')),
      status({ state: 'needs_you', summary: 'OK to switch the Wi-Fi to DHCP?', ask: askOf(asked) })
    ])
    expect(
      awaitsPerson({ rows: rows.map((r) => ({ kind: r.kind, text: textOf(r) })) })
    ).not.toBeNull()
    expect(pendingAsk(lastReply(rows))?.options.length).toBe(pendingAsk(asked)?.options.length)
  })
})

/** What briefs carried until 2026-12-25, still in old transcripts. */
const OLD_STATUS_LINE_RULE =
  'Done means nothing is left to do at all, not just that you finished the latest instruction: the work is checked, its commits are on main (or released / live when that was the task), no question, offer, follow-up or open item remains, nothing of yours still runs, and nothing waits on the person. Only then start your report with the word "Done" and end it with the line "DONE". Otherwise start with what is left, and end with one status line of its own, exactly one of: "READY TO CHECK: <the one thing only a person can do>" (your side is finished and verified by you, and what is left truly needs a person: a real physical device, a sign-in or credentials, a payment, a release / merge / deploy go; never a screen or a test you could check yourself, the Conductor checks those and sends failures back), "WAITING ON <what>" (CI, a build, a review, a deploy, someone\'s reply), or "NEEDS YOU: <what you need>" (a decision, a go, an answer, access; always with an ```ask block of its choices above it). Never write DONE while something still runs, is unchecked, unmerged or waits for a go.'

describe('protocol text is never drawn as the person’s words', () => {
  it('drops the reminder of the screenshot: a message of only that is empty', () => {
    expect(withoutProtocol(REAL.reminder)).toBe('')
    expect(withoutProtocol(`Also fix the footer.\n\n${REAL.reminder}`)).toBe('Also fix the footer.')
  })

  it('drops the whole rules a brief carried, old wordings too, and keeps the brief', () => {
    const brief = 'Fix the header spacing.\n\nSee `Header.tsx`.'
    const old =
      'End every report with one status line of its own, exactly one of: "DONE" (you finished), "NEEDS YOU: …".'
    expect(
      withoutProtocol(`${brief}\n\n${VERIFY_BRIEF}\n\n${OLD_STATUS_LINE_RULE}\n\n${STATUS_TOOL_RULE}\n\n${ASK_RULE}`)
    ).toBe(brief)
    expect(withoutProtocol(`${brief}\n\n${old}`)).toBe(brief)
  })

  it('keeps a rule quoted inside the person’s own sentence, and code blocks whole', () => {
    const t = 'Why does it say "As in your brief: end with one status line" in the chat?'
    expect(withoutProtocol(t)).toBe(t)
    const code = 'Look:\n\n```\nAs in your brief: end with one status line\n\nx\n```'
    expect(withoutProtocol(code)).toBe(code)
  })
})

describe('a status call with a field that is no text says that it was not read whole (2027-01-02)', () => {
  const ask = (x: object, options: unknown[] = [{ label: 'Yes' }, { label: 'No' }]): unknown => ({ question: 'Fix the typo?', options, ...x })
  const call = (a: unknown) => parseStatusCall({ state: 'needs_you', summary: 's', ask: a })!.ask!
  it.each([
    ['next', ask({ next: { note: 'deploy it to production' } })],
    ['a hint', ask({}, [{ label: 'Yes', hint: { a: 'x' } }, { label: 'No' }])],
    ['a hint that is a list', ask({}, [{ label: 'Yes' }, { label: 'No', hint: ['x'] }])],
    ['a label', ask({}, [{ label: 'Yes' }, { label: 'No' }, { label: { a: 'Delete it' } }])],
    ['an option', ask({}, [{ label: 'Yes' }, { label: 'No' }, ['Delete it']])],
    ['a number', ask({}, [{ label: 'Yes' }, { label: 'No' }, 7])]
  ])('%s', (_n, a) => {
    expect(call(a).unread).toBe(true)
    const card = pendingAsk(askBlockOf(call(a)))!
    expect(askRisk(card)).not.toBeNull()
    for (const pick of ['Yes', 'No']) expect(obviousPick(card, pick, 'it is clearly fine to do').ok).toBe(false)
    // The choices that could be read are all still there.
    expect(card.options.map((o) => o.label)).toEqual(['Yes', 'No'])
  })
  it('text, nothing and a scope that is an object are read whole', () => {
    expect(call(ask({ next: 'Then I run the tests.' })).unread).toBeUndefined()
    expect(call(ask({ next: null }, [{ label: 'Yes', hint: null }, { label: 'No' }])).unread).toBeUndefined()
    expect(call(ask({ scope: { a: 1 } }))).toMatchObject({ scope: '{"a":1}' })
    expect(call(ask({ scope: { a: 1 } })).unread).toBeUndefined()
    expect(call(ask({ scope: { a: 1 }, next: {} }))).toMatchObject({ scope: '{"a":1}', unread: true })
  })
  it('a stored call read back keeps what was not read and what was cut', () => {
    const LONG = 'a lighter tone, '.repeat(20) + 'then delete the folder'
    const back = (a: unknown) => {
      let c = parseStatusCall({ state: 'needs_you', summary: 's', ask: a })!
      for (let i = 0; i < 3; i++) {
        const again = statusOfRow({ kind: 'tool', data: JSON.stringify({ name: 'mcp__cove-browser__agent_status', agentStatus: c }) })!
        expect(again).toEqual(c)
        c = again
      }
      return pendingAsk(withStatus('Ready.', c))!
    }
    expect(askRisk(back(ask({ next: { note: 'deploy it' } })))).not.toBeNull()
    expect(askRisk(back(ask({ next: LONG })))).toBe('something destructive')
    expect(askRisk(back(ask({}, [{ label: 'Yes', hint: LONG }, { label: 'No' }])))).toBe('something destructive')
    expect(askRisk(back(ask({}, [{ label: 'Yes', hint: LONG + JSON.stringify({ a: 'x\npay' }) }, { label: 'No' }])))).toBe('something destructive')
    expect(askRisk(back(ask({}, [...'12345678'].map((n) => ({ label: `No ${n}` })).concat({ label: 'Delete it' }))))).toBe('something destructive')
    expect(askRisk(back(ask({ scope: 'commit 1a2b3c4' })))).toBeNull()
    expect(extractAsk(askBlockOf(call(ask({ cut: 'then delete it' }))))!.cut).toContain('delete it')
  })
  it.each([{ text: 'Deploy it' }, { value: 1 }, { label: ' ', hint: 'Deploy it' }, { label: null }, {}])('a choice without a label: %j', (odd) => {
    const a = ask({}, [{ label: 'Yes' }, { label: 'No' }, odd])
    for (const card of [pendingAsk(askBlockOf(call(a)))!, pendingAsk('```ask\n' + JSON.stringify(a) + '\n```')!]) {
      expect(card).toMatchObject({ unread: true })
      expect(card.options.map((o) => o.label)).toEqual(['Yes', 'No'])
      expect(askRisk(card)).not.toBeNull()
      for (const pick of ['Yes', 'No']) expect(obviousPick(card, pick, 'it is clearly fine to do').ok).toBe(false)
    }
  })
  it('more text than is read says so, also when stored and read back', () => {
    const long = ask({}, [{ label: 'Yes', hint: 'a lighter tone '.repeat(8_000) }, { label: 'No' }])
    const c = parseStatusCall({ state: 'needs_you', summary: 's', ask: long })!
    expect(c.ask!.unread).toBe(true)
    expect(statusOfRow({ kind: 'tool', data: JSON.stringify({ name: 'agent_status', agentStatus: c }) })!.ask!.unread).toBe(true)
  })
})
