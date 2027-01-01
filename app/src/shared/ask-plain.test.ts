import { describe, expect, it } from 'vitest'
import { askBlockOf, parseStatusCall, withStatus } from './agent-status'
import { extractAsk, pendingAsk } from './ask-block'
import { askSig } from './ask-link'
import { looksTechnical, PLAIN_MAX, PLAIN_RULE, plainOf } from './ask-plain'
import { decisionFeed, goWord, harmless, phoneFeed, toDecision } from './decisions'
import { askRisk } from './ask-answer'
import type { ChoiceSpec } from './ask-block'
import questions from './fixtures/plain-questions.json'
import { ASK_RULE } from './conductor-state'
import { conductorPrompt, type ConductorSession } from './conductor'
import { askQuestion, pushAskOf } from './push-digest'

const Q = {
  question: 'Rebase `feat/export` onto main and force-push, or merge main into it (3c763246)?',
  options: [{ label: 'Merge main into it', hint: 'Recommended' }, { label: 'Rebase and force-push' }]
}
const PLAIN = 'How should the export work catch up with the newest version? The first choice keeps the full history and is safe.'
const block = (o: object): string => '```ask\n' + JSON.stringify(o) + '\n```'

describe('a technical question in plain words', () => {
  it('goes along beside the question, and changes nothing of it', () => {
    const without = pendingAsk(block(Q))!
    const withIt = pendingAsk(block({ ...Q, plain: PLAIN }))!
    expect(withIt).toEqual({ ...without, plain: PLAIN })
    expect(without).not.toHaveProperty('plain')
    expect(askSig(withIt)).toBe(askSig(without))
  })

  it('is one run of plain text, short, with nothing hidden in it', () => {
    const of = (plain: unknown, question = 'Q?'): string | undefined => plainOf({ plain, question })
    expect(of('  Two\n\nlines\u0007 **here** `now` ')).toBe('Two lines here now')
    expect(of('safe\u202egnp.exe\u200b\u2066!')).toBe('safegnp.exe!')
    expect(of('a'.repeat(900))).toHaveLength(PLAIN_MAX)
    expect(of('a'.repeat(900))!.endsWith('…')).toBe(true)
    for (const bad of [undefined, null, 3, {}, ['x'], '', ' \n ', '\u200b']) expect(of(bad)).toBeUndefined()
    // The question again, or no question to explain.
    expect(of('which one?', 'Which  one?')).toBeUndefined()
    expect(of('Words', '')).toBeUndefined()
  })

  it('a block never hands on anything else under that name', () => {
    for (const plain of [{ a: 1 }, 7, '', null]) expect(extractAsk(block({ ...Q, plain }))).toEqual(Q)
    expect(extractAsk(block({ ...Q, plain: 'a\u202eb' }))!.plain).toBe('ab')
  })

  const of = (plain: string): string | undefined => plainOf({ plain, question: 'Q?' })
  const broken = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  it('is never cut inside an emoji, and holds no half one', () => {
    for (let n = 390; n <= 402; n++)
      for (const e of ['😀', '🇩🇪', '👍🏽', 'e\u0301']) {
        const t = of('a'.repeat(n) + e + 'b'.repeat(40))!
        expect(t).toMatch(new RegExp(`^a+(?:${e}b*)?…$`, 'u'))
        expect(t).not.toMatch(broken)
        expect(t.length).toBeLessThanOrEqual(PLAIN_MAX)
      }
    expect(of('half \ud83d one')).toBe('half one')
  })

  it('needs a letter or a digit, and no smear of accents', () => {
    for (const t of ['\u3164', '\u2800\u2800', '\u115f', '…', '😀', '- - -', '\u0301']) expect(of(t), JSON.stringify(t)).toBeUndefined()
    expect(of('4')).toBe('4')
    expect(of('a' + '\u0301'.repeat(3000))).toBe('a\u0301\u0301')
    expect(of('I ❤️ it')).toBe('I ❤️ it')
  })

  it('too long is cut, agent_status still takes the call', () => {
    const c = parseStatusCall({ state: 'needs_you', summary: 's', ask: { ...Q, plain: 'word '.repeat(300) } })!
    expect(c.ask!.question).toBe(Q.question)
    expect(c.ask!.plain!.length).toBeLessThanOrEqual(PLAIN_MAX)
  })

  const fed = (ask: object): ChoiceSpec =>
    phoneFeed(
      decisionFeed('m', [{ chatId: 'a', title: 'T', ticket: 1, summary: '', status: 'needs-you', updatedAt: 1, askAt: 1, ask } as unknown as ConductorSession])
    ).open[0].ask!
  it.each(questions.risky as ChoiceSpec[])('never cut: $question', (q) => {
    expect(harmless(q)).toBe(false)
    expect(fed({ ...q, plain: PLAIN })).toEqual({ ...q, plain: PLAIN })
    // Not by the agent's word either.
    expect(fed({ ...q, plain: PLAIN, harmless: true })).not.toHaveProperty('harmless')
    expect(pendingAsk(block({ ...q, plain: PLAIN, harmless: true }))).not.toHaveProperty('harmless')
    // All but the one the check cannot read are found by askRisk itself.
    if (!/[а-я]/i.test(q.question!)) expect(askRisk(q)).not.toBeNull()
  })
  it.each(questions.harmless as ChoiceSpec[])('may be cut: $question', (q) => {
    expect(fed({ ...q, plain: PLAIN })).toEqual({ ...q, plain: PLAIN, harmless: true })
    expect(fed(q)).toEqual(q)
    expect(goWord(q)).toBeNull()
  })

  it('agent_status carries it, also into a block the reply already has', () => {
    const call = parseStatusCall({ state: 'needs_you', summary: 's', ask: { ...Q, plain: PLAIN } })!
    expect(extractAsk(askBlockOf(call.ask!))!.plain).toBe(PLAIN)
    expect(extractAsk(withStatus('Ready.', call))!.plain).toBe(PLAIN)
    const merged = withStatus(`Ready.\n\n${block({ ...Q, next: 'Then the tests.' })}\n\nPick one.`, call)
    expect(merged.match(/```ask/g)).toHaveLength(1)
    expect(extractAsk(merged)).toEqual({ ...Q, next: 'Then the tests.', plain: PLAIN })
    expect(merged).toContain('Pick one.')
    // Its own stays; another question's is never put on it.
    expect(extractAsk(withStatus(block({ ...Q, plain: 'Mine.' }), call))!.plain).toBe('Mine.')
    expect(extractAsk(withStatus(block({ ...Q, question: 'Another?' }), call))).not.toHaveProperty('plain')
    expect(parseStatusCall({ state: 'needs_you', ask: { ...Q, plain: { a: 1 } } })!.ask).not.toHaveProperty('plain')
  })

  it('reaches the phone with the question, never changes what kind it is, and never a push', () => {
    const s = (ask: object): ConductorSession =>
      ({ chatId: 'a', title: 'T', ticket: 1, summary: '', status: 'needs-you', updatedAt: 1, askAt: 1, ask }) as unknown as ConductorSession
    const open = (ask: object): ReturnType<typeof phoneFeed>['open'] => phoneFeed(decisionFeed('m', [s(ask)])).open
    expect(open({ ...Q, plain: PLAIN })[0].ask!.plain).toBe(PLAIN)
    expect(open({ ...Q, plain: PLAIN })[0].id).toBe(open(Q)[0].id)
    const calm = { question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }
    expect(toDecision(s({ ...calm, plain: 'Delete and release everything.' }))!.kind).toBe('question')
    const reply = block({ ...Q, plain: 'SECRET WORDS' })
    expect(JSON.stringify([pushAskOf(reply), askQuestion(reply)])).not.toContain('SECRET')
  })

  it('knows a technical question from a plain one', () => {
    const t = (question: string): boolean => looksTechnical({ question, options: [{ label: 'Yes' }, { label: 'No' }] })
    for (const q of [Q.question, 'Keep src/main/store.ts as it is?', 'Run it with --force?', 'Drop the user_id column?', 'Add a migration now?'])
      expect(t(q), q).toBe(true)
    for (const q of [
      'Which header should the pricing page get?',
      'Release beta 2.1.39 today?',
      'Send the mail to Anna/Ben on 2026-12-01?',
      'Is https://example.com/a/b/c the right page?',
      'Merge the shorter checkout into main?',
      'The red/green/blue logo?',
      'Is 9/19/29 EUR right?',
      'Add the squash recipe?',
      'Show it on iPhone/iPad/Mac?'
    ])
      expect(t(q), q).toBe(false)
  })

  it('agents and the Conductor are told how to write it', () => {
    expect(ASK_RULE).toContain(PLAIN_RULE)
    expect(conductorPrompt('auto')).toContain(PLAIN_RULE)
  })
})
