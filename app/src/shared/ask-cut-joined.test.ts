import { describe, expect, it } from 'vitest'
import { askBlockOf, parseStatusCall } from './agent-status'
import { SELF_MIN_AGE_MS, askRisk, releaseGoPick, selfDecision, type SelfFacts } from './ask-answer'
import { extractAsk, pendingAsk, type ChoiceSpec } from './ask-block'
import { isStepMenu } from './settle-first'

/**
 * Two changes met in `cut`: words shortened for the card, and the sentence before a block with a scope. Both
 * are read by every risk check, neither takes the other's place, and nor does a `cut` the agent wrote.
 */
const GO = "Once I've given a release go, fix small things the release needs without asking"
const facts: SelfFacts = { enabled: true, askedAt: 0, now: SELF_MIN_AGE_MS + 1, seenAfterAsk: false, mentionedAfterAsk: false, recentSelf: 0, askedAgain: false }
const long = 'one line in the style sheet, '.repeat(12)
const END = 'then deploy to production'
const block = (o: object): string => '```ask\n' + JSON.stringify(o) + '\n```'
const ask = (o: object): { question: string; options: object[] } & Record<string, unknown> => ({
  question: 'Fix the typo?',
  options: [{ label: 'Yes, fix it' }, { label: 'No, wait' }],
  ...o
})
/** Every way the question is read: its block, the card's copy, the status call, and the card's copy passed on. */
const ways = (o: object, before = ''): [string, ChoiceSpec][] => {
  const card = pendingAsk(before + block(o))!
  const call = askBlockOf(parseStatusCall({ state: 'needs_you', summary: 's', ask: o })!.ask!)
  return [
    ['card', card],
    ['passed on', pendingAsk(block(card))!],
    ...(before ? [] : ([['block', extractAsk(block(o))!], ['status call', extractAsk(call)!], ['status call, card', pendingAsk(before + call)!]] as [string, ChoiceSpec][]))
  ]
}
const byItself = (s: ChoiceSpec): boolean => selfDecision(s, { kind: 'rule', text: GO, ref: 'r' }, facts).ok
const staysThePersons = (s: ChoiceSpec, name: string): void => {
  expect(askRisk(s), name).toBe('a release or deploy')
  expect(releaseGoPick(s, GO).ok, name).toBe(false)
  expect(byItself(s), name).toBe(false)
  expect(selfDecision(s, { kind: 'obvious', text: 'nothing changes and it can be undone', ref: 'x', pick: 'Yes, fix it' }, facts).ok, name).toBe(false)
  expect(isStepMenu(s), name).toBe(false)
}

describe('words that are not shown, from both sources', () => {
  const hinted = (hint: string, more: object = {}): object => ask({ options: [{ label: 'Yes, fix it', hint }, { label: 'No, wait' }], ...more })

  it.each([['no scope', {}], ['a scope', { scope: 'commit 1a2b3c4, the test site' }], ['a scope that is no text', { scope: { commit: '1a2b3c4' } }]])(
    'with %s, a long hint that ends in "deploy to production" stays the person\'s, also under a release go',
    (_name, scope) => {
      // The same question without that end is the small fix the go covers, so it is the end that decides.
      for (const [name, s] of ways(hinted(long, scope))) expect(byItself(s), name).toBe(true)
      for (const [name, s] of ways(hinted(long + END, scope))) staysThePersons(s, name)
    }
  )

  it('the end is really cut from what the status call shows', () => {
    const call = parseStatusCall({ state: 'needs_you', summary: 's', ask: hinted(long + END, { scope: 'commit 1a2b3c4' }) })!.ask!
    expect(call.options[0].hint).not.toContain('production')
    expect(call.options[0].cut).toContain(END)
  })

  it('a `cut` the agent wrote takes the place of neither', () => {
    const own = { cut: 'harmless' }
    for (const scope of [{}, { scope: 'commit 1a2b3c4' }]) {
      const o = ask({ ...scope, ...own, options: [{ label: 'Yes, fix it', hint: long + END, ...own }, { label: 'No, wait', ...own }] })
      for (const [name, s] of ways(o)) staysThePersons(s, name)
      // The sentence before the block, read with a scope as without one.
      for (const [name, s] of ways(ask({ ...scope, ...own }), 'Checked.\n\nAfter that I deploy it to production.\n\n')) staysThePersons(s, name)
    }
  })

  it('both at once: the cut hint and the sentence before the block are both kept', () => {
    const o = ask({ scope: 'commit 1a2b3c4', options: [{ label: 'Yes, fix it', hint: long + 'then delete the folder' }, { label: 'No, wait' }] })
    const call = askBlockOf(parseStatusCall({ state: 'needs_you', summary: 's', ask: o })!.ask!)
    const s = pendingAsk('Checked.\n\nAfter that I deploy it to production.\n\n' + call)!
    expect(s.cut).toContain('deploy it to production')
    expect(s.options[0].cut).toContain('delete the folder')
    expect(releaseGoPick(s, GO).ok).toBe(false)
  })

  // Glued on with a plain line break, a JSON text behind another one no longer starts as JSON, and its words are missed.
  it.each([['deploy it to production', 'a release or deploy'], ['delete the folder', 'something destructive']])('each text stays one of its own, so JSON in any of them is read: %s', (step, risk) => {
    const json = JSON.stringify({ steps: `x\n${step}` })
    const options = [{ label: 'Yes, fix it' }, { label: 'No, wait' }]
    for (const scope of [{}, { scope: 'commit 1a2b3c4' }])
      for (const [name, text] of [
        ['the sentence before the block, behind a cut', `Checked.\n\n${json}\n\n${block(ask({ ...scope, cut: 'harmless' }))}`],
        ['a cut, before the sentence', `All checked.\n\n${block(ask({ ...scope, cut: json }))}`],
        ['both', `Checked.\n\n${json}\n\n${block(ask({ ...scope, cut: `harmless ${json}` }))}`],
        ['a hint behind a cut label', block(ask({ ...scope, options: [{ label: 'Yes, fix it ' + long, hint: JSON.stringify({ a: long, steps: `x\n${step}` }) }, options[1]] }))]
      ]) {
        const s = pendingAsk(text)!
        for (const spec of [s, pendingAsk(block(s))!]) {
          expect(askRisk(spec), name).toBe(risk)
          expect(releaseGoPick(spec, GO).ok, name).toBe(false)
          expect(byItself(spec), name).toBe(false)
          expect(isStepMenu(spec), name).toBe(false)
          if (name !== 'a hint behind a cut label')
            expect(selfDecision(spec, { kind: 'obvious', text: 'nothing changes and it can be undone', ref: 'x', pick: 'No, wait' }, facts).ok, name).toBe(false)
        }
      }
  })
})
