import { describe, expect, it } from 'vitest'
import {
  askKey,
  askRef,
  askSig,
  askThread,
  askView,
  optionPick,
  parseAskRef,
  withAskRef,
  choiceIn,
  leadKey,
  leadTicket,
  matchRelayed,
  receiptFor,
  mayAnswer,
  settledLine,
  stripRelayLead,
  type SourceAsk,
  type ThreadRow
} from './ask-link'
import { askRisk } from './ask-answer'
import type { ChoiceSpec } from './ask-block'

// The 2026-11-30 screenshot: #123's own question, and the copy the Conductor relayed into Main.
const OWN: ChoiceSpec = {
  question:
    "Merge advertiser PR #132 (Top pick box without the 'Why Top pick?' heading)? Merging to main deploys advertiser.wepush.com.",
  options: [
    { label: 'Yes, merge and deploy', hint: 'Front end only, one heading removed' },
    { label: 'Not yet', hint: 'Keep it on the branch preview' }
  ]
}
const RELAYED: ChoiceSpec = {
  ...OWN,
  question: `#123 WD-231 Recommendation score badge: ${OWN.question}`
}
const src = (over: Partial<SourceAsk> = {}): SourceAsk => ({
  chatId: 'w123',
  ticket: 123,
  title: 'Recommendation score badge',
  spec: OWN,
  at: 1000,
  ...over
})

describe('which agent a relayed copy is (matchRelayed)', () => {
  it('the screenshot: #123 prefix + title, same options → #123', () => {
    expect(leadTicket(RELAYED)).toBe(123)
    expect(stripRelayLead(RELAYED.question!, 'Recommendation score badge')).toBe(OWN.question)
    expect(matchRelayed(RELAYED, [src()])?.chatId).toBe('w123')
  })

  it('an explicit "agent" beats words: "agent": 123 without any prefix', () => {
    const c = { ...OWN, agent: 123 } as ChoiceSpec
    expect(matchRelayed(c, [src(), src({ chatId: 'w145', ticket: 145 })])?.chatId).toBe('w123')
  })

  it('"#132" inside the question is a PR, not the agent: the lead number decides', () => {
    const other = src({ chatId: 'w132', ticket: 132, title: 'Something else' })
    expect(matchRelayed(RELAYED, [other, src()])?.chatId).toBe('w123')
  })

  it('different options are a different question, even with the same words', () => {
    const c: ChoiceSpec = { ...RELAYED, options: [{ label: 'Yes' }, { label: 'No' }] }
    expect(matchRelayed(c, [src()])).toBeNull()
  })

  it("Main's own question (no agent asks it) has no link", () => {
    const mine: ChoiceSpec = {
      question: 'Shall I start an agent for the invoice export?',
      options: [{ label: 'Start it' }, { label: 'Later' }]
    }
    expect(matchRelayed(mine, [src()])).toBeNull()
  })

  it('two agents asking the same thing, copy names none: no guess', () => {
    const bare: ChoiceSpec = { ...OWN }
    expect(matchRelayed(bare, [src(), src({ chatId: 'w145', ticket: 145 })])).toBeNull()
    // …but one agent alone is a clear match.
    expect(matchRelayed(bare, [src()])?.chatId).toBe('w123')
  })

  it('the same agent asking twice: the newer ask', () => {
    const hit = matchRelayed(RELAYED, [src({ at: 1000 }), src({ at: 5000 })])
    expect(hit?.at).toBe(5000)
  })

  it('options in another order and changed quotes still match', () => {
    const c: ChoiceSpec = {
      question: RELAYED.question!.replace(/'/g, '’'),
      options: [...OWN.options].reverse()
    }
    expect(matchRelayed(c, [src()])?.chatId).toBe('w123')
  })
})

describe('what an answer picked (choiceIn)', () => {
  it('a label, a multi-select list, a relayed sentence, own words', () => {
    expect(choiceIn('Yes, merge and deploy', OWN)).toEqual(['Yes, merge and deploy'])
    expect(choiceIn('The person chose: Yes, merge and deploy. Go ahead.', OWN)).toEqual([
      'Yes, merge and deploy'
    ])
    expect(choiceIn('wait until Monday', OWN)).toEqual([])
    const multi: ChoiceSpec = {
      question: 'Which?',
      multiple: true,
      options: [{ label: 'iOS' }, { label: 'Android' }, { label: 'Web, desktop' }]
    }
    expect(choiceIn('iOS, Web, desktop', multi)).toEqual(['iOS', 'Web, desktop'])
  })
})

describe('what a copy shows, and the no-double-answer rule (askView, mayAnswer)', () => {
  const agent = { chatId: 'w123', ticket: 123, title: 'Recommendation score badge' }

  it('answered on the card → the relayed copy shows the pick and takes no click', () => {
    const v = askView({
      spec: RELAYED,
      at: 2000,
      source: { agent, at: 1000, open: true },
      sourceRecord: { choice: ['Yes, merge and deploy'], at: 1500, via: 'card' }
    })
    expect(v).toMatchObject({ state: 'answered', choice: ['Yes, merge and deploy'], via: 'card' })
    expect(mayAnswer(v)).toBe(false)
    // Answered on the card BEFORE Main relayed it (1500 < 2000): still that answer.
    expect(settledLine(v)).toBe('You chose: Yes, merge and deploy on its card')
  })

  it("answered in the agent's own chat by typing a label → answered with that pick", () => {
    const v = askView({
      spec: RELAYED,
      at: 2000,
      source: { agent, at: 1000, open: false, answerText: 'Not yet' }
    })
    expect(v).toMatchObject({ state: 'answered', choice: ['Not yet'] })
    expect(settledLine(v)).toBe('You chose: Not yet, sent to #123')
    expect(mayAnswer(v)).toBe(false)
  })

  it('the agent moved on without an answer → no longer open, no click', () => {
    const v = askView({ spec: RELAYED, at: 2000, source: { agent, at: 1000, open: false } })
    expect(v.state).toBe('gone')
    expect(mayAnswer(v)).toBe(false)
    expect(settledLine(v)).toBe('No longer open: #123 moved on')
  })

  it('set aside on the card → the copy shows it set aside; it may still be answered', () => {
    const v = askView({
      spec: RELAYED,
      at: 2000,
      source: { agent, at: 1000, open: true },
      sourceRecord: { aside: true, at: 1500, via: 'card' }
    })
    expect(v.state).toBe('aside')
    expect(mayAnswer(v)).toBe(true)
  })

  it('an answer to an EARLIER identical question does not close a new one', () => {
    const v = askView({
      spec: OWN,
      at: 10_000,
      own: { choice: ['Not yet'], at: 3000, via: 'chat' }
    })
    expect(v.state).toBe('open')
    const linked = askView({
      spec: RELAYED,
      at: 11_000,
      source: { agent, at: 10_000, open: true },
      sourceRecord: { choice: ['Not yet'], at: 3000 }
    })
    expect(linked.state).toBe('open')
  })

  it('an own ask: the next message that IS an option answers it; other words do not', () => {
    expect(askView({ spec: OWN, at: 1, nextText: 'Not yet' })).toMatchObject({
      state: 'answered',
      choice: ['Not yet']
    })
    expect(askView({ spec: OWN, at: 1, nextText: 'what does it change?' }).state).toBe('open')
  })

  it('multi-select answered on the copy shows every pick', () => {
    const multi: ChoiceSpec = {
      question: 'Which builds?',
      multiple: true,
      options: [{ label: 'iOS' }, { label: 'Android' }]
    }
    const v = askView({ spec: multi, at: 1, own: { choice: ['iOS', 'Android'], at: 5 } })
    expect(settledLine(v)).toBe('You chose: iOS, Android')
  })

  it('the signature ignores case, quotes and spacing', () => {
    expect(askSig({ question: "Ship  'it'?", options: [{ label: 'Yes' }] })).toBe(
      askSig({ question: 'ship it?', options: [{ label: 'yes' }] })
    )
  })
})

// 2026-12-01: #224 "Simplify landing page", answered on its card; Main's copy stayed open.
const OWN224: ChoiceSpec = {
  question:
    "Landing page: 6 full sections (Conductor, Worktrees, Browser, Simulator, Phone, Every agent), comparison table kept, 6 features moved into the bento, 'One window' and 6 weak bento tiles dropped. Build it?",
  options: [
    { label: 'Go with this cut list', hint: 'Includes dropping the 6 weak bento tiles' },
    { label: 'Change the list', hint: 'Say what to move or keep' },
    { label: 'Keep the page as it is' }
  ]
}
const COPY224: ChoiceSpec = {
  ...OWN224,
  question: `#224 Simplify landing page: ${OWN224.question}`
}
const src224 = (over: Partial<SourceAsk> = {}): SourceAsk => ({
  chatId: 'w224',
  ticket: 224,
  title: 'Simplify landing page',
  spec: OWN224,
  at: 1796114353251,
  ...over
})

describe('#224: the relay is found however Main words it', () => {
  it('the real copy (number + title prefix, no agent field) links to #224', () => {
    expect(matchRelayed(COPY224, [src224(), src({ ticket: 223, chatId: 'w223' })])?.chatId).toBe(
      'w224'
    )
  })

  it('the hidden reference survives a reworded, trimmed relay', () => {
    const shown = withAskRef('Cut list ready.\n\n```ask\n' + JSON.stringify(OWN224) + '\n```', 224)
    const tagged = JSON.parse(/```ask\n([\s\S]*?)```/.exec(shown)![1])
    expect(tagged.agent).toBe(224)
    expect(parseAskRef(tagged.ask)).toEqual({ ticket: 224, hash: expect.any(String) })
    expect(tagged.ask).toBe(askRef(224, OWN224))
    const reworded: ChoiceSpec = {
      question: '#224: Build the simpler landing page with this cut list?',
      options: [
        { label: 'Go with this cut list' },
        { label: 'Change the list' },
        { label: 'Keep the page' }
      ],
      ask: tagged.ask
    } as ChoiceSpec
    expect(matchRelayed(reworded, [src224()])?.chatId).toBe('w224')
  })

  it('without a reference: a lightly reworded question and trimmed labels still match #224', () => {
    const c: ChoiceSpec = {
      question:
        '#224 Simplify landing page: 6 full sections, comparison table kept, 6 features into the bento, One window and 6 weak tiles dropped. Build it?',
      options: [
        { label: 'Go with this cut list.' },
        { label: 'Change the list' },
        { label: 'Keep the page as is' }
      ]
    }
    expect(matchRelayed(c, [src224()])?.chatId).toBe('w224')
  })

  it('another agent with the same three labels but another question is not taken', () => {
    const other = src224({
      chatId: 'w225',
      ticket: 225,
      spec: { ...OWN224, question: 'Ship the pricing page?' }
    })
    expect(matchRelayed(COPY224, [other])).toBeNull()
  })

  it('answered on the card before a restart: the copy reads answered from #224 chat', () => {
    const v = askView({
      spec: COPY224,
      at: 1796114365592,
      source: {
        agent: { chatId: 'w224', ticket: 224, title: 'Simplify landing page' },
        at: 1796114353251,
        open: false,
        answerText: 'Go with this cut list'
      }
    })
    expect(v).toMatchObject({ state: 'answered', choice: ['Go with this cut list'] })
    expect(settledLine(v)).toBe('You chose: Go with this cut list, sent to #224')
  })
})

describe('a relay named by its ticket key instead of #N (the prompt since 2026-12-01)', () => {
  it('"WD-231 Recommendation score badge: …" finds #123 by the key in its title', () => {
    const c: ChoiceSpec = { ...OWN, question: `WD-231 Recommendation score badge: ${OWN.question}` }
    const a = src({ title: 'WD-231 Recommendation score badge' })
    const b = src({ chatId: 'w145', ticket: 145, title: 'WD-240 Something else' })
    expect(leadKey(c.question)).toBe('WD-231')
    expect(stripRelayLead(c.question!, a.title)).toBe(OWN.question)
    expect(matchRelayed(c, [b, a])?.chatId).toBe('w123')
  })
})

// 2026-12-01, WePush #109 "WD-79 Creators discovery": the person never picked, only wrote two other
// messages to #109; the Conductor's copy read "Answered in #109's chat".
const ASK109: ChoiceSpec = {
  question: 'Which database plan with every feature kept?',
  options: [
    {
      label: 'A: 23 columns',
      hint: 'sender, decline reason, counters, answer time as events in the activity log'
    },
    { label: 'B: 27 columns', hint: 'those four stay as columns; simplest code' }
  ]
}
const askMsg = (q: ChoiceSpec): string =>
  'Still open:\n- The database plan.\n\nNEEDS YOU: pick the database plan.\n\n```ask\n' +
  JSON.stringify(q) +
  '\n```'

describe('#109 → #293: any message the person types after it takes the question up (askThread)', () => {
  const rows = (...more: ThreadRow[]): ThreadRow[] => [
    { kind: 'assistant', text: askMsg(ASK109), at: 1000 },
    ...more
  ]
  const followUps: ThreadRow[] = [
    { kind: 'user', text: 'will we spam advertiser with this or we bundle it', at: 2000 },
    {
      kind: 'assistant',
      text: 'The mail\'s own text says "only once until read". Checking that against the code:',
      at: 2100
    },
    { kind: 'user', text: 'what are the 27 columns?', at: 3000 },
    { kind: 'assistant', text: 'The 27 columns are: id, sender, …', at: 3100 }
  ]

  it('ask → a question back from the person → closed (no made-up pick), on both copies', () => {
    const t = askThread(rows(...followUps))
    expect(t).toHaveLength(1)
    expect(t[0].closed).toBe('resolved')
    expect(t[0].answerText).toBeUndefined()
    // The Conductor's relayed copy, from the agent's chat as main reads it:
    const agent = { chatId: 'w109', ticket: 109, title: 'WD-79 Creators discovery' }
    const copy = { ...ASK109, question: `WD-79 Creators discovery: ${ASK109.question}` }
    expect(askView({ spec: copy, at: 1500, source: { agent, at: 1000, open: false } }).state).toBe(
      'gone'
    )
  })

  it('#293: typed words of any kind close it at once, before the agent replies', () => {
    for (const text of ['I deleted the row myself', 'ok', 'did it, thanks', 'what row?']) {
      const t = askThread(rows({ kind: 'user', text, at: 2000 }))
      expect(t[0].closed).toBe('resolved')
    }
  })

  it('a quoted reply or a question naming an option is not a pick', () => {
    expect(optionPick('what are the 27 columns?', ASK109)).toEqual([])
    expect(optionPick('B: 27 columns?', ASK109)).toEqual([])
    expect(optionPick('B: 27 columns', ASK109)).toEqual(['B: 27 columns'])
  })

  it('a pick typed right after the ask is an answer', () => {
    const t = askThread(rows({ kind: 'user', text: 'B: 27 columns', at: 2000 }))
    expect(t[0]).toMatchObject({ closed: 'answer', answerText: 'B: 27 columns', closedAt: 2000 })
  })

  it('a closed question knows when it closed; an open one has no time', () => {
    expect(askThread(rows({ kind: 'user', text: 'ok', at: 2500 }))[0].closedAt).toBe(2500)
    expect(askThread(rows())[0].closedAt).toBeUndefined()
  })

  it('a new ask from the agent closes the old one; its DONE or "no need to choose" does too', () => {
    const newer = askThread(
      rows({
        kind: 'assistant',
        text: askMsg({ ...ASK109, question: 'Plan B then?' }),
        at: 4000
      })
    )
    expect(newer[0].closed).toBe('superseded')
    expect(newer[1].closed).toBeUndefined()
    expect(
      askThread(rows({ kind: 'assistant', text: 'Shipped with B.\n\nDONE', at: 4000 }))[0].closed
    ).toBe('resolved')
    expect(
      askThread(
        rows({
          kind: 'assistant',
          text: 'No need to choose: the old table already has them.',
          at: 4000
        })
      )[0].closed
    ).toBe('resolved')
  })

  it("Superagent's own notices never answer it", () => {
    const t = askThread(rows({ kind: 'user', text: 'A: 23 columns', at: 2000, notice: true }))
    expect(t[0].closed).toBeUndefined()
  })

  it('an agent that is no longer asking but was never answered reads "No longer open", never "Answered"', () => {
    const agent = { chatId: 'w109', ticket: 109, title: 'WD-79 Creators discovery' }
    const v = askView({
      spec: ASK109,
      at: 1500,
      source: { agent, at: 1000, open: false, answerText: 'what are the 27 columns?' }
    })
    expect(v.state).toBe('gone')
  })
})

describe('a Conductor’s fact never takes a question away', () => {
  // A rule that read "settles your question" closed the person's own release question (review of 09c32170).
  it('"settles your question", then "Done.": the release question still stands', () => {
    const asks = askThread([
      { kind: 'assistant', text: 'Ready.\n\n```ask\n{"question":"Release beta.18 now?","options":[{"label":"Release it"},{"label":"Not yet"}]}\n```', at: 1 },
      { kind: 'user', conductor: true, text: 'A fact that settles your question about the build number: beta.17 is taken. The release itself needs pung’s go.', at: 2 },
      { kind: 'assistant', text: 'Done.', at: 3 }
    ])
    expect(asks).toHaveLength(1)
    expect(asks[0].closed).toBeUndefined()
  })
})

it('separates exact scoped questions relayed from different owners', () => {
  const spec = { question: 'Deploy this revision?', scope: 'abc1234 staging', options: [{ label: 'Deploy' }, { label: 'Wait' }] }
  expect(askKey('main', { ...spec, ask: askRef(1, spec) } as ChoiceSpec)).not.toBe(
    askKey('main', { ...spec, ask: askRef(2, spec) } as ChoiceSpec)
  )
  const source = { chatId: 'w', ticket: 1, title: 'Worker', spec, at: 1 }
  const wider = { ...spec, ask: askRef(1, spec), question: 'Deploy production instead?' } as ChoiceSpec
  expect(matchRelayed(wider, [source])).toBeNull()
})

describe('which answers may be given to their agent again', () => {
  const s = (question: string, scope: string | undefined, a = 'Yes'): ChoiceSpec =>
    ({ question, scope, options: [{ label: a }, { label: 'No' }] }) as ChoiceSpec
  const held = (spec: ChoiceSpec, pick = spec.options[0].label): unknown => receiptFor(spec, [pick], !!askRisk(spec), 0)
  it.each([
    ['Go ahead?', 'production deploy of commit abc1234'],
    ['Go ahead?', 'delete old backups'],
    ['Go ahead?', 'chart'],
    ['Turn it on for everyone?', 'feature flag X'],
    ['Run the script?', 'scripts/rm-old-rows.sh on prod'],
    ['Cancel the running job?', 'job 9'],
    ['Transfer 500 EUR to a supplier?', 'bank'],
    ['Which flag shall I turn on for everyone?', 'flags'],
    ['Which job should I cancel?', 'jobs'],
    ['Which colour?', 'then delete all customers'],
    ['Should the chart be blue?', 'chart']
  ])('a go never holds: %s / %s', (q, scope) => expect(held(s(q, scope))).toBeNull())
  it.each(['the landing at 10.30', 'landing page, budget 12.50 EUR', 'ticket 1234567', 'iOS 18.2 users', 'commit abc1234'])(
    'a risky question never holds, whatever its scope names: %s',
    (scope) => expect(receiptFor(s('Deploy it?', scope), ['Yes'], true, 0)).toBeNull()
  )
  it('a picked preference holds for a while; no scope, own words and "not yet" do not', () => {
    const q = s('Which colour for the chart?', 'chart, commit abc1234', 'Blue')
    expect(held(q)).toEqual({ until: 2 * 3600_000 })
    expect(held({ ...q, scope: undefined })).toBeNull()
    expect(held(q, 'Blue, but not on the phone')).toBeNull()
    expect(held({ ...q, options: [{ label: 'Blue' }, { label: 'Not yet' }] }, 'Not yet')).toBeNull()
  })
})
