import { beforeEach, describe, expect, it } from 'vitest'
import type { ChoiceSpec } from '../shared/ask-block'
import { askRef, askSig, settledLine } from '../shared/ask-link'
import { IN_DECISION_CARD } from '../shared/decisions'
import { createAskLedger, type LedgerData } from './ask-ledger'
import { SELF_OFF, createAnswerer, type AnswerDeps } from './ask-answerer'

const MAIN = 'chat-main'
const AGENT = { chatId: 'chat-214', ticket: 214, name: 'WD-214 (#214)' }

const RERUN: ChoiceSpec = {
  question:
    '#214 Re-run the e2e suite: the first run hit a flaky timeout. Continue with the re-run?',
  multiple: false,
  options: [
    { label: 'Yes, re-run the suite', hint: 'Runs the same specs again' },
    { label: 'No, skip it', hint: 'Report with the one failure' }
  ],
  next: 'After you choose, it re-runs the specs.'
}
const MULTI: ChoiceSpec = {
  question: '#214 Which screens should I capture?',
  multiple: true,
  options: [{ label: 'Home' }, { label: 'Settings' }, { label: 'Conductor list' }]
}
const OTHER: ChoiceSpec = {
  question: '#214 What should the file be called?',
  multiple: false,
  options: [{ label: 'notes.md' }, { label: 'Other…', hint: 'Type your own' }]
}
const DHCP: ChoiceSpec = {
  question: "#214 OK to switch the Mac's Wi-Fi to DHCP?",
  multiple: false,
  options: [{ label: 'Yes, switch to DHCP' }, { label: 'No, leave it' }]
}

const ASKED = 1_000_000
let t = ASKED + 5 * 60_000
let open: ChoiceSpec | undefined
let delivered: { chat: string; text: string }[]
let changedCalls: string[][]
let notices: string[]
let selfLog: { at: number; sig: string }[]
let logged: unknown[]
let turn: { text: string; at: number }[]
let all: { text: string; at: number }[]
let permission = false
let seen: number | null
let setting = true
let rules: Record<string, { text: string; enabled: boolean }>
let memory: Record<string, { text: string; kind: string; updatedAt: number }>
let earlier: { choice: string; q: string; at: number } | null
let data: LedgerData

function build(): {
  answerer: ReturnType<typeof createAnswerer>
  ledger: ReturnType<typeof createAskLedger>
} {
  data = { records: {}, links: {} }
  const ledger = createAskLedger({
    load: () => data,
    save: (d) => {
      data = d
    },
    workersOf: () => null,
    asksIn: (chat) => (chat === AGENT.chatId && open ? [{ spec: open, at: ASKED }] : []),
    openAsk: (chat) => (chat === AGENT.chatId ? open : undefined),
    deliver: async (chat, text) => {
      delivered.push({ chat, text })
      return { ok: true }
    },
    changed: (ids) => changedCalls.push(ids),
    now: () => t
  })
  const deps: AnswerDeps = {
    openAsk: (c) => (c === AGENT.chatId ? open : undefined),
    askedAt: () => ASKED,
    hasPermission: () => permission,
    view: (chatId, spec) => ledger.viewOf({ chatId, at: null, spec, open: true }),
    turnPersonMessages: () => turn,
    personMessages: () => all,
    seenAt: () => seen,
    answer: async (chatId, spec, text, how) => {
      const r = await ledger.answer({ chatId, at: null, spec, open: true }, text, {
        via: how.via,
        deliver: true,
        ...(how.why ? { why: how.why } : {})
      })
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? 'not open' }
    },
    selfEnabled: () => setting,
    rule: (id) => rules[id] ?? null,
    memory: (k) => memory[k] ?? null,
    earlierAnswer: () => earlier,
    selfLog: () => selfLog,
    logSelf: (e) => {
      logged.push(e)
      selfLog.push({ at: e.at, sig: e.sig })
    },
    notice: (_m, line) => notices.push(line),
    now: () => t
  }
  return { answerer: createAnswerer(deps), ledger }
}

let answerer: ReturnType<typeof createAnswerer>
let ledger: ReturnType<typeof createAskLedger>
const viewNow = (): ReturnType<typeof ledger.viewOf> =>
  ledger.viewOf({ chatId: AGENT.chatId, at: null, spec: open!, open: true })
const person = (text: string, at = ASKED + 60_000): void => {
  turn = [{ text, at }]
  all = [{ text, at }]
}

beforeEach(() => {
  open = RERUN
  delivered = []
  changedCalls = []
  notices = []
  selfLog = []
  logged = []
  turn = []
  all = []
  permission = false
  seen = null
  setting = true
  rules = {}
  memory = {}
  earlier = null
  ;({ answerer, ledger } = build())
})

describe('relay: the person answered in words', () => {
  it('a clear match is delivered like a click and closes the card', async () => {
    person('yes, re-run the suite')
    const r = await answerer.relay({
      mainChatId: MAIN,
      agent: AGENT,
      ask: askRef(214, RERUN),
      quote: 'yes, re-run the suite'
    })
    expect(r.ok).toBe(true)
    // The same message a click on the card sends: the label.
    expect(delivered).toEqual([{ chat: AGENT.chatId, text: 'Yes, re-run the suite' }])
    const v = viewNow()
    expect(v).toMatchObject({
      state: 'answered',
      choice: ['Yes, re-run the suite'],
      via: 'conductor'
    })
    expect(settledLine(v)).toContain('You chose: Yes, re-run the suite')
    // Desktop cards and the phone look again.
    expect(changedCalls.flat()).toContain(AGENT.chatId)
  })

  it('a short "yes" and "the second one" pick one option', async () => {
    person('no')
    const r = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'no' })
    expect(r).toMatchObject({ ok: true, label: 'No, skip it' })
  })

  it('ambiguous or no match: refused, nothing sent, the card stays open', async () => {
    for (const words of ["I'll click it myself", 'whatever', 'yes and no', 'not the first one']) {
      person(words)
      const r = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: words })
      expect(r.ok).toBe(false)
    }
    expect(delivered).toEqual([])
    expect(viewNow().state).toBe('open')
  })

  it('no proof: no quote, a quote the person never wrote, or a turn with no message of theirs', async () => {
    person('yes, re-run the suite')
    expect((await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: '' })).ok).toBe(false)
    expect(
      (await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes please go ahead' })).ok
    ).toBe(false)
    // An automatic nudge / heartbeat turn: nothing from the person.
    turn = []
    const r = await answerer.relay({
      mainChatId: MAIN,
      agent: AGENT,
      quote: 'yes, re-run the suite'
    })
    expect(r.ok).toBe(false)
    expect((r as { refused: string }).refused).toContain('nothing in this turn')
    expect(delivered).toEqual([])
  })

  it('words from before the agent asked are not its answer', async () => {
    person('yes', ASKED - 10_000)
    expect((await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes' })).ok).toBe(false)
  })

  it('already answered (by a click or by an earlier relay): refused, sent once', async () => {
    person('yes')
    expect((await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes' })).ok).toBe(true)
    const again = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes' })
    expect(again.ok).toBe(false)
    expect(delivered).toHaveLength(1)
    // answered on the card first
    ;({ answerer, ledger } = build())
    delivered = []
    await ledger.answer(
      { chatId: AGENT.chatId, at: null, spec: RERUN, open: true },
      'No, skip it',
      { via: 'card', deliver: true }
    )
    person('yes')
    const r = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes' })
    expect(r.ok).toBe(false)
    expect((r as { refused: string }).refused).toContain('already answered')
    expect(delivered).toHaveLength(1)
  })

  it('an unclear answer is never taken as a pick, and the question is not asked a second time', async () => {
    for (const quote of ['maybe', 'yes but not now', "I don't know"]) {
      person(quote)
      const r = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote })
      expect(r.ok, quote).toBe(false)
      expect((r as { refused: string }).refused).toContain(IN_DECISION_CARD)
    }
    expect(delivered).toEqual([])
    expect(viewNow().state).toBe('open')
  })

  it('no longer open: the agent has no question, or asked a newer one', async () => {
    person('yes')
    open = undefined
    expect((await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes' })).ok).toBe(false)
    open = RERUN
    const stale = askRef(214, { question: 'something older', options: [{ label: 'A' }] })
    expect(
      (await answerer.relay({ mainChatId: MAIN, agent: AGENT, ask: stale, quote: 'yes' })).ok
    ).toBe(false)
    expect(
      (
        await answerer.relay({
          mainChatId: MAIN,
          agent: AGENT,
          ask: askRef(999, RERUN),
          quote: 'yes'
        })
      ).ok
    ).toBe(false)
  })

  it('a permission prompt is never answered through it', async () => {
    permission = true
    person('yes')
    const r = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes' })
    expect(r.ok).toBe(false)
    expect((r as { refused: string }).refused).toContain('permission')
    expect(delivered).toEqual([])
    const s = await answerer.self({
      mainChatId: MAIN,
      agent: AGENT,
      basis: { kind: 'rule', ref: 'r1' },
      mentioned: false
    })
    expect(s.ok).toBe(false)
  })

  it('multiple choice with several picks sends them joined like a click', async () => {
    open = MULTI
    person('Home and the Conductor list')
    const r = await answerer.relay({
      mainChatId: MAIN,
      agent: AGENT,
      quote: 'Home and the Conductor list'
    })
    expect(r).toMatchObject({ ok: true, label: 'Home, Conductor list' })
    expect(delivered[0].text).toBe('Home, Conductor list')
    expect(viewNow()).toMatchObject({ state: 'answered', choice: ['Home', 'Conductor list'] })
  })

  it('free text only where the ask takes it, and verbatim', async () => {
    open = OTHER
    const words = 'call it release-notes-draft.md'
    person(words)
    expect((await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: words })).ok).toBe(false)
    const r = await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: words, freeText: true })
    expect(r.ok).toBe(true)
    expect(delivered[0].text).toBe(words)
    // an ask with no Other… takes no free words
    ;({ answerer, ledger } = build())
    open = RERUN
    delivered = []
    person('call it something')
    expect(
      (
        await answerer.relay({
          mainChatId: MAIN,
          agent: AGENT,
          quote: 'call it something',
          freeText: true
        })
      ).ok
    ).toBe(false)
    expect(delivered).toEqual([])
  })

  it("words about another agent are not this one's answer", async () => {
    person('yes for #300')
    expect(
      (await answerer.relay({ mainChatId: MAIN, agent: AGENT, quote: 'yes for #300' })).ok
    ).toBe(false)
  })
})

describe('self: a saved decision settles a low-risk question', () => {
  const rule = { text: 'Re-run the e2e suite when a run is flaky', enabled: true }
  const run = (
    basis: { kind: 'rule' | 'memory' | 'person_message' | 'earlier_answer'; ref: string } = {
      kind: 'rule',
      ref: 'r1'
    },
    mentioned = false
  ): ReturnType<typeof answerer.self> =>
    answerer.self({ mainChatId: MAIN, agent: AGENT, basis, mentioned })

  it("answers, announces in one line, logs the reason, and marks the card as the Conductor's", async () => {
    rules = { r1: rule }
    const r = await run()
    expect(r).toMatchObject({ ok: true, label: 'Yes, re-run the suite' })
    expect(delivered).toEqual([{ chat: AGENT.chatId, text: 'Yes, re-run the suite' }])
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(
      /^Answered WD-214 \(#214\)'s question with "Yes, re-run the suite" because rule: /
    )
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ label: 'Yes, re-run the suite', ticket: 214 })
    const v = viewNow()
    expect(v).toMatchObject({ state: 'answered', via: 'auto' })
    expect(settledLine(v)).toMatch(
      /^Answered by the Conductor: Yes, re-run the suite, because rule/
    )
  })

  it('a rule that does not exist (made up by the caller) is no basis', async () => {
    const r = await run({ kind: 'rule', ref: 'invented' })
    expect(r.ok).toBe(false)
    expect(delivered).toEqual([])
  })

  it('switched off in Settings (the default since 2026-12-21): refused before anything is looked at', async () => {
    rules = { r1: rule }
    setting = false
    const r = await run()
    expect(r).toEqual({ ok: false, refused: `Not answered: ${SELF_OFF}` })
    expect(delivered).toEqual([])
    expect(notices).toEqual([])
    expect(logged).toEqual([])
    expect(viewNow()?.state).not.toBe('answered')
    // Even an "obvious" pick, the class the switch is about, is refused.
    const o = await answerer.self({
      mainChatId: MAIN,
      agent: AGENT,
      basis: { kind: 'obvious', ref: 'No, skip it', reason: 'nothing to gain' },
      mentioned: false
    })
    expect(o.ok).toBe(false)
    expect(delivered).toEqual([])
  })

  it('never a risky question, even when a rule seems to name it', async () => {
    open = DHCP
    rules = { r1: { text: 'switch the Mac to DHCP', enabled: true } }
    const r = await run()
    expect(r.ok).toBe(false)
    expect(delivered).toEqual([])
    open = {
      question: '#214 Merge to main and release?',
      options: [{ label: 'Yes, merge and release' }, { label: 'No' }]
    }
    rules = { r1: { text: 'merge and release when green', enabled: true } }
    expect((await run()).ok).toBe(false)
  })

  it('a coin flip: no option is named by the decision', async () => {
    open = {
      question: '#214 Which of two equal layouts?',
      options: [{ label: 'Compact row' }, { label: 'Two-line row' }]
    }
    rules = { r1: { text: 'keep the sidebar tidy', enabled: true } }
    expect((await run()).ok).toBe(false)
    rules = { r1: { text: 'use the compact row for the sidebar', enabled: true } }
    expect(await run()).toMatchObject({ ok: true, label: 'Compact row' })
  })

  it('leaves it to the person when they look at the agent, write about it, or it is fresh', async () => {
    rules = { r1: rule }
    seen = ASKED + 1000
    expect((await run()).ok).toBe(false)
    seen = null
    expect((await run({ kind: 'rule', ref: 'r1' }, true)).ok).toBe(false)
    t = ASKED + 10_000
    expect((await run()).ok).toBe(false)
    t = ASKED + 5 * 60_000
    expect(delivered).toEqual([])
  })

  it("a multiple-choice question is the person's", async () => {
    open = MULTI
    rules = { r1: { text: 'capture home and settings', enabled: true } }
    expect((await run()).ok).toBe(false)
  })

  it('a saved note written after the question, or that is not a decision, is no basis', async () => {
    memory = {
      late: { text: 'Re-run the suite', kind: 'decision', updatedAt: ASKED + 1 },
      fact: { text: 'Re-run the suite', kind: 'fact', updatedAt: ASKED - 1 },
      good: { text: 'Re-run the suite when flaky', kind: 'decision', updatedAt: ASKED - 100 }
    }
    expect((await run({ kind: 'memory', ref: 'late' })).ok).toBe(false)
    expect((await run({ kind: 'memory', ref: 'fact' })).ok).toBe(false)
    expect((await run({ kind: 'memory', ref: 'good' })).ok).toBe(true)
  })

  it('an earlier answer to the very same question is a basis', async () => {
    earlier = { choice: 'No, skip it', q: 'x', at: ASKED - 10 }
    const r = await run({ kind: 'earlier_answer', ref: 'x' })
    expect(r).toMatchObject({ ok: true, label: 'No, skip it' })
  })

  it('what the person wrote can be the basis only when they really wrote it', async () => {
    all = [{ text: 'always re-run the suite when it is flaky please', at: ASKED - 5000 }]
    expect((await run({ kind: 'person_message', ref: 'invented words from the model' })).ok).toBe(
      false
    )
    expect(
      (await run({ kind: 'person_message', ref: 're-run the suite when it is flaky' })).ok
    ).toBe(true)
  })

  it('asked again after a self-answer, or too many in an hour: left to the person', async () => {
    rules = { r1: rule }
    expect((await run()).ok).toBe(true)
    // the agent asks the same thing once more, later
    ;({ answerer, ledger } = build())
    selfLog = [{ at: ASKED - 1000, sig: ledgerSig() }]
    expect((await run()).ok).toBe(false)
    // Also with another scope, or with none where there was one: the agent writes it.
    open = { ...RERUN, scope: 'commit 1a2b3c4' }
    expect((await run()).ok).toBe(false)
    selfLog = [{ at: ASKED - 1000, sig: askSig({ ...RERUN, scope: 'commit 1a2b3c5' }) }]
    expect((await run()).ok).toBe(false)
    open = RERUN
    expect((await run()).ok).toBe(false)
    selfLog = [
      { at: t - 1000, sig: 'a' },
      { at: t - 2000, sig: 'b' },
      { at: t - 3000, sig: 'c' }
    ]
    expect((await run()).ok).toBe(false)
  })
})

function ledgerSig(): string {
  // the same signature the answerer logs
  return `${(RERUN.question ?? '').toLowerCase().replace(/\s+/g, ' ').trim()}|${RERUN.options
    .map((o) => o.label.toLowerCase())
    .join('|')}`
}
