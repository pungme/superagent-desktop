import { Script, createContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { guardBrief, guardSend, mergeGoOf, personAsked, stateChangeIn } from './conductor-guard'
import { isAboutOthers, isMergeQuestion, isPlainBlockText, isPlainOrder, isUnderWay, mayAgree } from './plain-order'

/**
 * These read what agents and the person write, on the app's main process: one pattern that tries every way to cut
 * a text up freezes the app (check of 0604ef0d: 57 characters took most of a second, each "1.2.3.4 " more eight
 * times as long). Each input takes a few milliseconds; the limit is far above that, for a busy Mac, and stops a call that hangs.
 */
const LIMIT_MS = 4000
const context = createContext({})
const call = new Script('run()')
const inTime = (run: () => unknown): void => {
  Object.assign(context, { run })
  call.runInContext(context, { timeout: LIMIT_MS })
}

const ATOMS = [
  '1.2.3.4 ', '1.2.3.4. ', '1234567 ', '2.1.39-beta.1, ', '1 ', '1.', 'a1', ' ', '\n', ' \n', '\t', '. ', ', ', '- ', '. . ', '@', '#102 ', '#102, #777 ', '#777 and ', 'and ', 'merge ', 'merge it and ', 'merge #777 and ',
  'hold #777 ', 'commit ', 'ok ', 'on it, ', 'merging it ', 'please ', 'yes, ', 'then ', 'now ', 'tell me when it is done ', 'when it is ', 'is not ', 'until Anna ', 'x', '? ', '(', '"', '👍', 'ä '
]
const ours = (x: string): boolean => x === '#102'
const block = (text: string): string =>
  '```ask\n' + JSON.stringify({ question: 'Merge #777?', agent: 777, scope: text, next: text, options: [{ label: 'Yes', hint: text }, { label: text || 'No' }] }) + '\n```'
const heard = (text: string, answer = 'yes', question = 'Merge #777?'): unknown =>
  mergeGoOf([{ text: 'merge #102', at: 1 }, { text: answer, at: 3, answers: { agent: '#777', question, binds: true }, told: [{ text, at: 2 }], heard: { text, at: 2 } }], '#102')

const READERS: [string, number[], (text: string) => unknown][] = [
  ['isPlainOrder', [599], (t) => isPlainOrder(t, ours, true)],
  ['mayAgree', [599], (t) => mayAgree(t, ours)],
  ['isMergeQuestion', [599], (t) => isMergeQuestion(t, ours)],
  ['isUnderWay', [599], (t) => isUnderWay(t, ours)],
  ['isAboutOthers', [599], (t) => isAboutOthers(t, ours)],
  ['isPlainBlockText', [40, 599], (t) => isPlainBlockText(t, ours)],
  ['mergeGoOf: the person', [599, 1999, 10_000], (t) => mergeGoOf([{ text: 'merge #102', at: 1 }, { text: t, at: 2 }], '#102')],
  ['mergeGoOf: the Conductor', [599, 10_000], (t) => heard(t)],
  ['mergeGoOf: an ask block', [599, 10_000], (t) => heard(block(t))],
  ['mergeGoOf: a question and its answer', [599, 1999], (t) => [heard('On it.', 'yes', t), heard('On it.', t)]],
  ['personAsked', [1999, 10_000], personAsked],
  ['stateChangeIn', [1999, 10_000], stateChangeIn],
  ['guardSend', [10_000], (t) => guardSend(t, [{ text: t, at: 1 }])],
  ['guardBrief', [10_000], (t) => guardBrief(`${t} release a beta`, t)]
]

describe('no text makes the guard hang', () => {
  it.each(READERS)('%s', (_name, lengths, read) => {
    for (const length of lengths)
      for (const atom of ATOMS)
        for (const end of ['x', ' ?'])
          expect(() => inTime(() => read(atom.repeat(Math.ceil(length / atom.length)).slice(0, length) + end)), `${length} of ${JSON.stringify(atom)}`).not.toThrow()
  }, 60_000)
  it('the limit itself works', () => {
    const slow = /^(?:\d+[ .]*)+$/
    expect(() => call.runInContext(Object.assign(context, { run: () => slow.test('1'.repeat(200) + 'x') }), { timeout: 200 })).toThrow(/timed out/)
  })
})

describe('a commit, a version or a number in an ask block', () => {
  it('passes whole, word by word', () => {
    for (const t of ['1a2b3c4', 'commit 1a2b3c4', 'commit 1a2b3c4, branch main', '2.1.39-beta.1, 2.1.38, 1.1.2, 1.1.1, 1.1.0 and 1.0.16'.replace(' and', ','), 'version v2.1.40.', 'build 12 (main)', '1a2b3c4 → main', '#777 1234567'])
      expect(isPlainBlockText(t, ours), t).toBe(true)
    for (const t of ['header-parked-v2', '1.2.3.4 '.repeat(7) + 'x', '2.1.39 and the header waits', '. → 12', '(main', 'defaced', '1..2', 'v2.main', '{"commit":"1a2b3c4"}', '#102 1234567', '...'])
      expect(isPlainBlockText(t, ours), t).toBe(false)
  })
})
