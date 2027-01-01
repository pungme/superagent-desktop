import { describe, expect, it } from 'vitest'
import { createAskLedger, type AskInChat, type AskRequest, type LedgerData } from './ask-ledger'
import type { ChoiceSpec } from '../shared/ask-block'
import { askRef } from '../shared/ask-link'

const OWN: ChoiceSpec = {
  question: "Merge advertiser PR #132 (Top pick box without the 'Why Top pick?' heading)?",
  options: [{ label: 'Yes, merge and deploy' }, { label: 'Not yet' }]
}
const RELAYED: ChoiceSpec = {
  ...OWN,
  question: `#123 WD-231 Recommendation score badge: ${OWN.question}`
}

/** A Conductor with Main `main` and agent #123 (`w`), a store, and a delivery log. */
function world(opts: { failDeliver?: boolean } = {}) {
  let saved: LedgerData = { records: {}, links: {} }
  const chats: Record<string, AskInChat[]> = {
    w: [{ spec: OWN, at: 1000 }],
    main: [{ spec: RELAYED, at: 2000 }]
  }
  let open: ChoiceSpec | undefined = OWN
  const sent: { chatId: string; text: string }[] = []
  const changed: string[][] = []
  let now = 5000
  const make = () =>
    createAskLedger({
      load: () => JSON.parse(JSON.stringify(saved)),
      save: (d) => (saved = JSON.parse(JSON.stringify(d))),
      workersOf: (id) =>
        id === 'main'
          ? [{ chatId: 'w', ticket: 123, title: 'Recommendation score badge', closed: false }]
          : null,
      asksIn: (id) => chats[id] ?? [],
      openAsk: (id) => (id === 'w' ? open : undefined),
      deliver: async (chatId, text) => {
        if (opts.failDeliver) return { ok: false, error: 'the agent could not be reached' }
        sent.push({ chatId, text })
        // The agent got it: its question is no longer open, the message follows the ask.
        open = undefined
        chats.w[chats.w.length - 1].nextText = text
        return { ok: true }
      },
      changed: (ids) => changed.push(ids),
      now: () => now++
    })
  return {
    make,
    sent,
    changed,
    chats,
    setOpen: (v: ChoiceSpec | undefined) => (open = v),
    saved: () => saved
  }
}

const copy = { chatId: 'main', at: 2000, spec: RELAYED }
const card = { chatId: 'w', at: null, spec: OWN, open: true }

describe('one question across its copies (ask ledger)', () => {
  it('answered on the card → the Conductor copy is answered with that pick, and refuses a click', async () => {
    const w = world()
    const l = w.make()
    expect(l.viewOf(copy).state).toBe('open')
    const r = await l.answer(card, 'Yes, merge and deploy', { via: 'card', deliver: true })
    expect(r.ok && r.route).toBe('agent')
    expect(w.sent).toEqual([{ chatId: 'w', text: 'Yes, merge and deploy' }])
    expect(l.viewOf(copy)).toMatchObject({
      state: 'answered',
      choice: ['Yes, merge and deploy'],
      via: 'card'
    })
    // The stale copy: no second answer reaches the agent.
    const again = await l.answer(copy, 'Not yet', { via: 'chat' })
    expect(again.ok).toBe(false)
    expect(w.sent).toHaveLength(1)
  })

  it('says when a relayed question was closed at its agent, and nothing while it is open', async () => {
    const w = world()
    const l = w.make()
    expect(l.closedElsewhere(copy)).toBeUndefined()
    await l.answer(card, 'Yes, merge and deploy', { via: 'card', deliver: true })
    expect(l.closedElsewhere(copy)).toBeGreaterThanOrEqual(5000)
    // Closed by words in the agent's chat, no click anywhere.
    const v = world()
    v.setOpen(undefined)
    v.chats.w[0] = { ...v.chats.w[0], closed: 'resolved', closedAt: 3000 }
    expect(v.make().closedElsewhere(copy)).toBe(3000)
    // Main's own question has no other place.
    expect(l.closedElsewhere({ ...copy, spec: { question: 'Which colour?', options: [{ label: 'Red' }] } })).toBeUndefined()
  })

  it('answered on the Conductor copy → sent straight to the agent, its card and chat show it', async () => {
    const w = world()
    const l = w.make()
    const r = await l.answer(copy, 'Not yet', { via: 'chat' })
    expect(r.ok && r.route).toBe('agent')
    expect(w.sent).toEqual([{ chatId: 'w', text: 'Not yet' }])
    expect(l.viewOf(card)).toMatchObject({
      state: 'answered',
      choice: ['Not yet'],
      via: 'conductor'
    })
    expect(l.viewOf({ chatId: 'w', at: 1000, spec: OWN })).toMatchObject({ state: 'answered' })
    expect((await l.answer(card, 'Yes, merge and deploy', { via: 'card', deliver: true })).ok).toBe(
      false
    )
    expect(w.sent).toHaveLength(1)
  })

  it('the agent asked something newer: the old card answers nothing', async () => {
    const w = world()
    const l = w.make()
    const RELEASE: ChoiceSpec = { question: 'Release 3.0 to everyone?', options: [{ label: 'Yes' }, { label: 'No' }] }
    w.chats.w[0].closed = 'superseded'
    w.chats.w.push({ spec: RELEASE, at: 3000 })
    w.setOpen(RELEASE)
    for (const at of [null, 1000]) {
      const r = await l.answer({ ...card, at }, 'Yes', { via: 'card', deliver: true })
      expect(r).toMatchObject({ ok: false, view: { state: 'gone' } })
    }
    // A phone's answer that waited for the link: the same.
    expect((await l.answer({ chatId: 'w', at: 1000, spec: OWN }, 'Yes', { via: 'phone', deliver: true })).ok).toBe(false)
    expect(w.sent).toEqual([])
    expect((await l.answer({ chatId: 'w', at: 3000, spec: RELEASE, open: true }, 'No', { via: 'card', deliver: true })).ok).toBe(true)
    expect(w.sent).toEqual([{ chatId: 'w', text: 'No' }])
  })

  it('answered in words, then pressed on the card that was still up: not a second answer', async () => {
    const w = world()
    const l = w.make()
    w.chats.w[0].closed = 'answer'
    w.setOpen(undefined)
    expect((await l.answer({ ...card, at: 1000 }, 'Not yet', { via: 'card', deliver: true })).ok).toBe(false)
    expect(w.sent).toEqual([])
  })

  it('a question longer than what a window sends back can still be answered', async () => {
    const LONG: ChoiceSpec = { ...OWN, question: 'Why? '.repeat(600) }
    const cut = (s: ChoiceSpec): ChoiceSpec => ({ ...s, question: s.question!.slice(0, 2000) })
    const sent: string[] = []
    const l = createAskLedger({
      load: () => ({ records: {}, links: {} }),
      save: () => undefined,
      workersOf: () => null,
      asksIn: () => [{ spec: LONG, at: 1000 }],
      openAsk: () => LONG,
      asSent: cut,
      deliver: async (_c, t) => (sent.push(t), { ok: true }),
      changed: () => undefined,
      now: () => 5000
    })
    expect((await l.answer({ chatId: 'w', at: 1000, spec: cut(LONG), open: true }, 'Not yet', { via: 'card', deliver: true })).ok).toBe(true)
    expect(sent).toEqual(['Not yet'])
  })

  it('the very same question asked again right after is still that question', async () => {
    const w = world()
    const l = w.make()
    w.chats.w[0].closed = 'superseded'
    w.chats.w.push({ spec: OWN, at: 3000 })
    expect((await l.answer({ ...card, at: 1000 }, 'Not yet', { via: 'card', deliver: true })).ok).toBe(true)
  })

  it('two clicks at once (card and copy): exactly one answer is sent', async () => {
    const w = world()
    const l = w.make()
    const [a, b] = await Promise.all([
      l.answer(card, 'Yes, merge and deploy', { via: 'card', deliver: true }),
      l.answer(copy, 'Not yet', { via: 'chat' })
    ])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect(w.sent).toHaveLength(1)
  })

  it("answered by typing in the agent's chat (no click anywhere) → the copy is answered, no click", async () => {
    const w = world()
    const l = w.make()
    w.chats.w[0].nextText = 'Not yet'
    w.setOpen(undefined)
    expect(l.viewOf(copy)).toMatchObject({ state: 'answered', choice: ['Not yet'] })
    expect((await l.answer(copy, 'Yes, merge and deploy', { via: 'chat' })).ok).toBe(false)
    expect(w.sent).toHaveLength(0)
  })

  it('Not now on the card shows on the copy, Show brings it back, and it can still be answered', async () => {
    const w = world()
    const l = w.make()
    await l.answer(card, { aside: true }, { via: 'card' })
    expect(l.viewOf(copy).state).toBe('aside')
    await l.answer(copy, { aside: false }, { via: 'chat' })
    expect(l.viewOf(card).state).toBe('open')
    await l.answer(card, { aside: true }, { via: 'card' })
    const r = await l.answer(copy, 'Not yet', { via: 'chat' })
    expect(r.ok).toBe(true)
    expect(l.viewOf(card).state).toBe('answered')
  })

  it('survives a restart: a new ledger on the same store knows the answer and the link', async () => {
    const w = world()
    const l = w.make()
    l.viewOf(copy) // the Conductor chat on screen links its copy once
    await l.answer(card, 'Yes, merge and deploy', { via: 'card', deliver: true })
    expect(Object.keys(w.saved().links)).toHaveLength(1)
    // The agent's chat history has moved on past the question: the saved link still knows it.
    w.chats.w = []
    const after = w.make()
    expect(after.viewOf(copy)).toMatchObject({
      state: 'answered',
      choice: ['Yes, merge and deploy']
    })
  })

  it('a failed send leaves the question open everywhere', async () => {
    const w = world({ failDeliver: true })
    const l = w.make()
    const r = await l.answer(copy, 'Not yet', { via: 'chat' })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain('could not be reached')
    expect(l.viewOf(copy).state).toBe('open')
    expect(l.viewOf(card).state).toBe('open')
  })

  it('the agent asks the same question again later: the new one is open, the old answer stays on the old', async () => {
    const w = world()
    const l = w.make()
    await l.answer(card, 'Not yet', { via: 'card', deliver: true })
    w.chats.w.push({ spec: OWN, at: 9_000 })
    w.setOpen(OWN)
    expect(l.viewOf(card).state).toBe('open')
    expect(l.viewOf({ chatId: 'w', at: 1000, spec: OWN }).state).toBe('answered')
    // Main's OLD copy (written before the new ask) still shows the old answer, not open.
    expect(l.viewOf(copy)).toMatchObject({ state: 'answered', choice: ['Not yet'] })
    // A NEW copy relaying the new ask is open, and may be answered.
    w.chats.main.push({ spec: RELAYED, at: 10_000 })
    expect(l.viewOf({ chatId: 'main', at: 10_000, spec: RELAYED }).state).toBe('open')
  })

  it("Main's own question is not linked: the caller sends it, once", async () => {
    const w = world()
    const mine: ChoiceSpec = {
      question: 'Start an agent for invoices?',
      options: [{ label: 'Start it' }, { label: 'Later' }]
    }
    w.chats.main.push({ spec: mine, at: 3000 })
    const l = w.make()
    const req = { chatId: 'main', at: 3000, spec: mine }
    const r = await l.answer(req, 'Later', { via: 'chat' })
    expect(r.ok && r.route).toBe('self')
    expect(w.sent).toHaveLength(0)
    expect((await l.answer(req, 'Start it', { via: 'chat' })).ok).toBe(false)
  })

  it('a multi-select answer records every pick', async () => {
    const w = world()
    const multi: ChoiceSpec = {
      question: 'Which builds?',
      multiple: true,
      options: [{ label: 'iOS' }, { label: 'Android' }]
    }
    w.chats.w = [{ spec: multi, at: 1000 }]
    w.setOpen(multi)
    w.chats.main = [{ spec: { ...multi, question: '#123 Builds: Which builds?' }, at: 2000 }]
    const l = w.make()
    await l.answer({ chatId: 'w', at: null, spec: multi, open: true }, 'iOS, Android', {
      via: 'card',
      deliver: true
    })
    expect(
      l.viewOf({
        chatId: 'main',
        at: 2000,
        spec: { ...multi, question: '#123 Builds: Which builds?' }
      })
    ).toMatchObject({
      state: 'answered',
      choice: ['iOS', 'Android']
    })
  })
})

describe('a copy with no time (newer assistant ids carry none, 2026-12-01 #224)', () => {
  it('finds its time in the chat log and settles from the agent chat', () => {
    const w = world()
    w.chats.w[0].nextText = 'Not yet' // answered on the card, before the app restarted
    w.setOpen(undefined)
    const l = w.make()
    expect(l.viewOf({ chatId: 'main', at: null, spec: RELAYED })).toMatchObject({
      state: 'answered',
      choice: ['Not yet']
    })
  })

  it('no time and still open: open, and a click goes to the agent once', async () => {
    const w = world()
    const l = w.make()
    const req = { chatId: 'main', at: null, spec: RELAYED }
    expect(l.viewOf(req).state).toBe('open')
    expect((await l.answer(req, 'Not yet', { via: 'chat' })).ok).toBe(true)
    expect(w.sent).toEqual([{ chatId: 'w', text: 'Not yet' }])
    expect((await l.answer(req, 'Yes, merge and deploy', { via: 'chat' })).ok).toBe(false)
  })
})

describe('#109: follow-ups leave the question open in the ledger too', () => {
  it('no pick in the agent chat: the copy stays open and a click still answers it once', async () => {
    const w = world()
    // The agent's chat as main reads it: asked, then two follow-ups (no pick); still its open ask.
    w.chats.w[0].nextText = undefined
    const l = w.make()
    expect(l.viewOf(copy).state).toBe('open')
    expect(l.viewOf(card).state).toBe('open')
    expect((await l.answer(copy, 'Not yet', { via: 'chat' })).ok).toBe(true)
    expect(w.sent).toEqual([{ chatId: 'w', text: 'Not yet' }])
  })

  it('the agent moved on with a newer ask: the old copy is "No longer open", never "Answered"', () => {
    const w = world()
    w.chats.w[0].closed = 'superseded'
    w.setOpen(undefined)
    expect(w.make().viewOf(copy).state).toBe('gone')
  })

  it('a notification button (phone, deliver): the Mac sends it once; a second tap or a stale question sends nothing', async () => {
    const w = world()
    const l = w.make()
    // The push for the agent's own question, answered from its button with no chat open.
    const push = { chatId: 'w', at: null, spec: OWN }
    const r = await l.answer(push, 'Not yet', { via: 'phone', deliver: true })
    expect(r.ok).toBe(true)
    expect(w.sent).toEqual([{ chatId: 'w', text: 'Not yet' }])
    // The same button again (a double tap, or a second phone): claimed already, nothing sent.
    const again = await l.answer(push, 'Yes, merge and deploy', { via: 'phone', deliver: true })
    expect(again.ok).toBe(false)
    expect(w.sent).toHaveLength(1)
  })
})

describe("the Conductor's own question that reads like an agent's closed one (2026-12-21, opencrew)", () => {
  const AGENT: ChoiceSpec = {
    question:
      'The garbled names in the degrees graph are fixed and merged to main (65aebd5a), but not live yet. Deploy the landing to opencrew.eu?',
    options: [{ label: 'Deploy' }, { label: 'Not yet' }]
  }
  const MINE: ChoiceSpec = {
    question: 'Deploy the landing to opencrew.eu now?',
    options: [{ label: 'Deploy now' }, { label: 'Not yet' }]
  }
  const H = 3_600_000
  /** #387 asked at 9h, the person answered at 10h, the agent was closed at 15h. */
  function opencrew(saved: LedgerData = { records: {}, links: {} }) {
    let store = saved
    const sent: { chatId: string; text: string }[] = []
    const l = createAskLedger({
      load: () => JSON.parse(JSON.stringify(store)),
      save: (d) => (store = JSON.parse(JSON.stringify(d))),
      workersOf: (id) =>
        id === 'main'
          ? [
              {
                chatId: 'w387',
                ticket: 387,
                title: 'Longer landing example profile',
                closed: true,
                closedAt: 15 * H
              }
            ]
          : null,
      asksIn: (id) =>
        id === 'w387'
          ? [{ spec: AGENT, at: 9 * H, closed: 'resolved', closedAt: 10 * H }]
          : [
              { spec: MINE, at: 15 * H + 14_000 },
              { spec: MINE, at: 18 * H }
            ],
      openAsk: () => undefined,
      deliver: async (chatId, text) => {
        sent.push({ chatId, text })
        return { ok: true }
      },
      changed: () => undefined,
      now: () => 18 * H + 60_000
    })
    return { l, sent, store: () => store }
  }
  const mine = { chatId: 'main', at: 18 * H, spec: MINE }

  it('stays open and clickable: no link to #387', async () => {
    const { l, sent, store } = opencrew()
    expect(l.viewOf(mine)).toEqual({ state: 'open' })
    expect(l.sourceOf(mine)).toBeNull()
    expect(Object.keys(store().links)).toHaveLength(0)
    const r = await l.answer(mine, 'Deploy now', { via: 'chat' })
    expect(r.ok && r.route).toBe('self')
    expect(sent).toHaveLength(0)
  })

  it('a link saved by the old matcher does not grey it out either', () => {
    const ownKey = `main#deploy the landing to opencrew.eu now?|deploy now|not yet`
    const { l } = opencrew({
      records: {},
      links: { [ownKey]: `w387#${AGENT.question!.toLowerCase()}|deploy|not yet` }
    })
    expect(l.viewOf(mine).state).toBe('open')
  })

  it('a copy relayed while #387 still asked stays linked: answered there, it greys out', () => {
    const { l } = opencrew()
    const relayed = { chatId: 'main', at: 9 * H + 60_000, spec: { ...AGENT, question: `#387 ${AGENT.question}` } }
    expect(l.sourceOf(relayed)?.chatId).toBe('w387')
    expect(l.viewOf(relayed)).toMatchObject({ state: 'gone', agent: { ticket: 387 } })
  })

  it("Main's hidden reference to the agent's ask is a relay, whenever it was written", () => {
    const { l } = opencrew()
    const tagged = { chatId: 'main', at: 18 * H, spec: { ...AGENT, ask: askRef(387, AGENT) } }
    expect(l.sourceOf(tagged)?.chatId).toBe('w387')
    expect(l.viewOf(tagged).state).toBe('gone')
  })
})

describe('which agents a copy looks at', () => {
  const at = 1_000_000
  const ledger = (read: string[], spec: ChoiceSpec) => ({
    l: createAskLedger({
      load: () => ({ records: {}, links: {} }),
      save: () => undefined,
      workersOf: () => [
        { chatId: 'old', ticket: 1, title: 'Closed long before', closed: true, closedAt: at - 60_000 },
        { chatId: 'late', ticket: 2, title: 'Closed after', closed: true, closedAt: at + 1 },
        { chatId: 'open', ticket: 3, title: 'Open', closed: false }
      ],
      asksIn: (id) => (id === 'main' ? [] : (read.push(id), [])),
      openAsk: () => undefined,
      deliver: async () => ({ ok: true }),
      changed: () => undefined,
      now: () => at
    }),
    spec
  })

  it('does not read the messages of one closed before the copy was written', () => {
    const read: string[] = []
    const { l, spec } = ledger(read, OWN)
    l.viewOf({ chatId: 'main', at, spec })
    expect(read).toEqual(['late', 'open'])
  })
  it('does when the copy has no time to judge by', () => {
    const read: string[] = []
    const { l, spec } = ledger(read, OWN)
    l.viewOf({ chatId: 'main', at: null, spec })
    expect(read).toContain('old')
  })
})


describe('an answer counts for its exact scope and the asking it was given to', () => {
  const ASK: ChoiceSpec = {
    question: 'Which colour for the chart?',
    scope: 'chart legend, commit abc1234',
    options: [{ label: 'Blue' }, { label: 'Green' }]
  }
  const GO: ChoiceSpec = {
    question: 'Deploy the site now?',
    scope: 'commit abc1234, staging',
    options: [{ label: 'Deploy' }, { label: 'Not yet' }]
  }
  const asks = (w: ReturnType<typeof world>, spec: ChoiceSpec, at: number): void => {
    w.chats.w.push({ spec, at })
    w.setOpen(spec)
  }
  const on = (spec: ChoiceSpec): AskRequest => ({ chatId: 'w', at: null, spec, open: true })

  it.each([
    ['a colour', ASK, 'Blue'],
    ['a go', GO, 'Deploy'],
    ['a go for a version', { ...GO, scope: 'version 2.1.3' }, 'Deploy'],
    ['a "not yet"', GO, 'Not yet']
  ])('%s, asked again after its answer arrived, is open, also after a restart', async (_n, spec, pick) => {
    const w = world()
    asks(w, spec, 3000)
    const l = w.make()
    expect((await l.answer(on(spec), pick, { via: 'card', deliver: true })).ok).toBe(true)
    expect(w.make().viewOf({ ...on(spec), at: 3000 }).state).toBe('answered')
    asks(w, spec, 90_000)
    for (const x of [l, w.make()]) {
      expect(x.viewOf(on(spec)).state).toBe('open')
      expect(x.answeredRecord('w', spec, 90_000)).toBeUndefined()
    }
    expect((await w.make().answer(on(spec), pick, { via: 'phone', deliver: true })).ok).toBe(true)
    expect(w.sent).toHaveLength(2)
  })
  it('an answer that did not arrive holds for nothing', async () => {
    const w = world({ failDeliver: true })
    asks(w, ASK, 3000)
    await w.make().answer(on(ASK), 'Blue', { via: 'card', deliver: true })
    expect(w.make().viewOf(on(ASK)).state).toBe('open')
    expect(w.make().answeredRecord('w', ASK, 3000)).toBeUndefined()
  })
  it.each([
    ['another commit', { scope: 'chart legend, commit def5678' }],
    ['another target', { scope: 'chart title, commit abc1234' }],
    ['another next step', { next: 'Then draw the title too' }],
    ['another hint', { options: [{ label: 'Blue', hint: 'the dark one' }, { label: 'Green' }] }],
    ['no scope said', { scope: undefined }]
  ])('%s is a new question', async (_n, change) => {
    const w = world()
    asks(w, ASK, 3000)
    await w.make().answer(on(ASK), 'Blue', { via: 'card', deliver: true })
    const next = { ...ASK, ...change } as ChoiceSpec
    // Even with no later time to tell them apart.
    expect(w.make().answeredRecord('w', ASK, 0)).toBeDefined()
    expect(w.make().answeredRecord('w', next, 0)).toBeUndefined()
    asks(w, next, 90_000)
    expect(w.make().viewOf({ ...on(next), at: 90_000 }).state).toBe('open')
  })
  it('no other agent has it', async () => {
    const w = world()
    asks(w, ASK, 3000)
    await w.make().answer(on(ASK), 'Blue', { via: 'card', deliver: true })
    expect(w.make().answeredRecord('another', ASK, 0)).toBeUndefined()
  })
  it('a phone that drops the scope still answers it, but not when two scopes share the words', async () => {
    const w = world()
    const bare: ChoiceSpec = { question: GO.question, options: GO.options }
    asks(w, GO, 3000)
    const r = await w.make().answer(on(bare), 'Deploy', { via: 'phone', deliver: true })
    expect(r.ok).toBe(true)
    expect(w.make().answeredRecord('w', GO, 3000)?.choice).toEqual(['Deploy'])
    const other = { ...GO, scope: 'commit def5678, production' }
    asks(w, other, 90_000)
    expect((await w.make().answer(on(bare), 'Deploy', { via: 'phone', deliver: true })).ok).toBe(false)
    expect(w.sent).toHaveLength(1)
  })
})
