import { describe, expect, it } from 'vitest'
import {
  askSig,
  askView,
  choiceIn,
  leadTicket,
  matchRelayed,
  mayAnswer,
  settledLine,
  stripRelayLead,
  type SourceAsk
} from './ask-link'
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
