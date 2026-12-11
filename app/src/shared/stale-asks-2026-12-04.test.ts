/**
 * 2026-12-04, "still a lot of time questions are outdated" (the Conductor's Needs you list). On a
 * clone of the real stores one stale card was found (film-projects #101: "What is the reply to
 * <name> about?" asked on 27 Nov, answered in the person's own words, the chat went on for a week,
 * and it was still amber) next to one real one (wepush #143's merge go, 21 h old, nobody answered).
 * The shapes below are the real ones (names scrubbed, texts cut): `askThread` is the one place that
 * says whether an ask is open, for the card, the phone, the relay and the keeper.
 */
import { describe, expect, it } from 'vitest'
import { askThread, isQuestionBack, type ThreadRow } from './ask-link'
import { askSettledInRows, type TailRow } from './awaits-person'
import { threadRows } from '../main/asks'

const ask = (q: string, labels: string[]): string =>
  'Which one?\n\n```ask\n' +
  JSON.stringify({ question: q, multiple: false, options: labels.map((label) => ({ label })) }) +
  '\n```\n\nNEEDS YOU: your pick'
const A = (text: string, at: number): ThreadRow => ({ kind: 'assistant', text, at })
const U = (text: string, at: number): ThreadRow => ({ kind: 'user', text, at })
const N = (text: string, at: number): ThreadRow => ({ kind: 'user', text, at, notice: true })

describe('#101: the person answered in their own words, the chat went on for a week', () => {
  const Q = ask('What is the reply to Anne C. about?', ['Funding', 'Sponsorship'])
  const rows: ThreadRow[] = [
    A(Q, 1),
    U('no sorry for C.T@example.org', 2),
    A('The reply to C. T. is saved as a draft in Drafts. It isn’t sent.', 3),
    U('the draft should reply to her email!', 4),
    A('I made a second draft, but it still isn’t a true reply.', 5),
    U('Status of email regarding mr market? How many have i sent?', 6),
    A('You’ve sent all 3 Mr. Market emails.', 7)
  ]

  it('is closed by the first message that is not a pick and not a question back', () => {
    const t = askThread(rows)
    expect(t).toHaveLength(1)
    expect(t[0].closed).toBe('resolved')
    expect(t[0].answerText).toBeUndefined()
  })

  it('is closed at once, before the agent says anything', () => {
    expect(askThread(rows.slice(0, 2))[0].closed).toBe('resolved')
    expect(askThread(rows.slice(0, 1))[0].closed).toBeUndefined()
  })

  it('the keeper\'s copy of the rule agrees', () => {
    const tail = (r: ThreadRow[]): TailRow[] => r.map((x) => ({ kind: x.kind, text: x.text }))
    expect(askSettledInRows(tail(rows))).toBe(true)
    expect(askSettledInRows(tail(rows.slice(0, 1)))).toBe(false)
  })
})

describe('dismissing in words closes it too', () => {
  const Q = ask('Which pace?', ['Fast', 'Slow'])
  for (const words of ['all good forget it', 'never mind', 'skip it, not needed', 'cancel', 'later']) {
    it(`"${words}"`, () => {
      expect(askThread([A(Q, 1), U(words, 2)])[0].closed).toBe('resolved')
    })
  }
})

describe('isQuestionBack (kept for callers that tell talk from an answer; it no longer decides an ask)', () => {
  it.each([
    ['what are the 27 columns?', true],
    ['will we spam advertiser with this or we bundle it', true],
    ['why?', true],
    ['explain option B', true],
    ['should we use B', true],
    ['app.wepush doesnt work i think?', true],
    ['1-2 mins', false],
    ['ive restarted', false],
    ['go with the second one, but keep the old name', false],
    ['no sorry for Caroline', false],
    ['all good forget it', false]
  ])('%s', (text, back) => {
    expect(isQuestionBack(text)).toBe(back)
  })
})

describe('#143: a real, unanswered ask stays open', () => {
  const Q = ask('All 55 CI MRs are mergeable and lint clean. Merge them?', ['Go: merge all 55', 'Zoltan reviews first'])
  it('even with the person\'s read-only follow-ups before it and only notices after it', () => {
    const t = askThread([
      U('all ready to merge?', 1),
      A('Ran the merge simulation: no conflicts.', 2),
      A(Q, 3),
      N('[Conductor] Continue from where you stopped', 4),
      N('[Superagent] heartbeat', 5)
    ])
    expect(t[t.length - 1].closed).toBeUndefined()
  })

  it('"[Conductor] …" nudges that carry no source are notices, never the person', () => {
    const rows = threadRows([
      { ts: 1, kind: 'assistant', data: JSON.stringify({ text: Q }) },
      { ts: 2, kind: 'user', data: JSON.stringify({ text: '[Conductor] Continue from where you stopped: it stalled.' }) }
    ])
    expect(rows[1].notice).toBe(true)
    expect(askThread(rows)[0].closed).toBeUndefined()
  })
})

describe('#187: answered on the phone', () => {
  const Q = ask('Add app.wepush.com to the AppsFlyer redirect allowlist?', ['Yes, add app.wepush.com', 'No, leave it'])
  it('a pick from the iPhone closes it as an answer', () => {
    const t = askThread([A(Q, 1), U('No, leave it', 2), A('Understood, I\'m leaving it as is.', 3)])
    expect(t[0]).toMatchObject({ closed: 'answer', answerText: 'No, leave it' })
  })
  it('a question back first ("app.wepush doesnt work i think?"), then the agent asks again: only the new ask is open', () => {
    const t = askThread([A(Q, 1), U('app.wepush doesnt work i think?', 2), A(Q, 3)])
    expect(t.map((x) => x.closed)).toEqual(['resolved', undefined])
  })
})
