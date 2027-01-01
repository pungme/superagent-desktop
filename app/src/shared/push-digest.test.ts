import { describe, it, expect } from 'vitest'
import {
  askQuestion,
  digestPush,
  isRepeatNotice,
  NOTICE_REPEAT_MS,
  personOnlyAction,
  personWroteAfter,
  pushAskOf,
  notifyText,
  openingSentence,
  turnMoment,
  type Moment
} from './push-digest'

const ASK =
  'The beta is built and checked.\n\n```ask\n{"question": "Release 2.1.36 as a beta?", "options": [{"label": "Release"}, {"label": "Not yet"}]}\n```\n\nNEEDS YOU: a go for the release'

describe('turnMoment: which turn ends push', () => {
  it('a worker under a Conductor pushes only its own question with choices', () => {
    expect(turnMoment({ role: 'worker', reply: 'Done. Shipped it.\n\nDONE' })).toBeNull()
    expect(turnMoment({ role: 'worker', reply: 'Stuck.\n\nNEEDS YOU: the token' })).toBeNull()
    expect(turnMoment({ role: 'worker', reply: ASK, quiet: true })).toBeNull()
    expect(turnMoment({ role: 'worker', reply: ASK })).toEqual({
      kind: 'ask',
      line: 'Release 2.1.36 as a beta?',
      ask: { question: 'Release 2.1.36 as a beta?', options: ['Release', 'Not yet'] }
    })
  })

  it('a question with choices pushes as an ask, with the question itself', () => {
    expect(turnMoment({ role: 'conductor', reply: ASK })).toEqual({
      kind: 'ask',
      line: 'Release 2.1.36 as a beta?',
      ask: { question: 'Release 2.1.36 as a beta?', options: ['Release', 'Not yet'] }
    })
    expect(turnMoment({ role: 'solo', reply: ASK })?.kind).toBe('ask')
  })

  it('routine Conductor replies do not push: answers, progress, routing receipts', () => {
    for (const reply of [
      'The SEO change failed its review: the branch clashes with the security fix we just shipped.',
      'Not on the Duo.',
      'Started #212 on the header fix; I will report when it is done.',
      'Sent it to #188 with your words.',
      'Every agent now runs on Opus 5.5, and new agents start on it too.'
    ])
      expect(turnMoment({ role: 'conductor', reply })).toBeNull()
  })

  it('a significant outcome pushes only when the agent chose to send it, in its own words', () => {
    const reply =
      'Here is the full review. The branch clashes with the security fix, and hidden people still show up in search.\n\nDONE'
    expect(turnMoment({ role: 'conductor', reply })).toBeNull()
    expect(
      turnMoment({
        role: 'conductor',
        reply,
        notice: 'The SEO change failed its review: it clashes with the security fix.'
      })
    ).toEqual({
      kind: 'report',
      line: 'The SEO change failed its review: it clashes with the security fix.'
    })
    // A chat on its own: the same.
    expect(turnMoment({ role: 'solo', reply: 'Fixed the header.\n\nDONE' })).toBeNull()
    expect(
      turnMoment({
        role: 'solo',
        reply: 'Fixed the header.\n\nDONE',
        notice: '**Header fix** is on main'
      })
    ).toEqual({ kind: 'report', line: 'Header fix is on main' })
  })

  it('a worker cannot push even with a notice; a quiet check with nothing chosen pushes nothing', () => {
    expect(turnMoment({ role: 'worker', reply: 'x', notice: 'Shipped' })).toBeNull()
    expect(turnMoment({ role: 'conductor', reply: 'Nothing new.', quiet: true })).toBeNull()
    expect(
      turnMoment({
        role: 'conductor',
        reply: '[quiet]',
        quiet: true,
        notice: 'Build 263 is on TestFlight.'
      })
    ).toEqual({
      kind: 'report',
      line: 'Build 263 is on TestFlight.'
    })
  })

  it('progress, a build wait or "On it" never push from a chat on its own', () => {
    expect(turnMoment({ role: 'solo', reply: 'On it.' })).toBeNull()
    expect(turnMoment({ role: 'solo', reply: 'Build started.\n\nWAITING ON CI' })).toBeNull()
    expect(turnMoment({ role: 'solo', reply: '' })).toBeNull()
  })

  it('a routine READY TO CHECK stays off the phone (the Conductor checks it)', () => {
    for (const line of [
      'READY TO CHECK: your check',
      'READY TO CHECK: look at the screenshots',
      'READY TO CHECK: review the PR',
      'READY TO CHECK: the e2e run and the screens'
    ])
      expect(
        turnMoment({ role: 'solo', reply: `The fix is on main and verified.\n\n${line}` })
      ).toBeNull()
    // Unless the agent itself chose to say it.
    expect(
      turnMoment({
        role: 'solo',
        reply: 'The fix is on main.\n\nREADY TO CHECK: your check',
        notice: 'Header fix is on main'
      })
    ).toEqual({ kind: 'report', line: 'Header fix is on main' })
  })

  it('a READY TO CHECK only the person can do still pushes: device, sign-in, payment, approval, a go', () => {
    for (const line of [
      'READY TO CHECK: try it on your iPhone',
      'READY TO CHECK: on a real device, the Duo folded',
      'READY TO CHECK: sign in to App Store Connect once',
      'READY TO CHECK: your Firebase credentials',
      'READY TO CHECK: pay for the domain',
      'READY TO CHECK: approve the Apple Developer agreement',
      'READY TO CHECK: your go to merge into main',
      'READY TO CHECK: release go for 2.1.36'
    ])
      expect(turnMoment({ role: 'solo', reply: `Done on my side.\n\n${line}` })?.kind).toBe('ask')
  })
})

describe('openingSentence / askQuestion', () => {
  it('skips markdown, status lines and ask blocks', () => {
    expect(openingSentence('## **Shipped** `2.1.36`\n\nDONE')).toBe('Shipped 2.1.36')
    expect(openingSentence('```ask\n{}\n```\nNEEDS YOU: x')).toBe('')
    expect(askQuestion(ASK)).toBe('Release 2.1.36 as a beta?')
    expect(askQuestion('no block')).toBeNull()
  })
})

const m = (o: Partial<Moment> & Pick<Moment, 'kind' | 'line'>): Moment => ({
  chatId: 'c1',
  at: 1,
  ...o
})

describe('digestPush: one push per project', () => {
  it('one question', () => {
    expect(digestPush([m({ kind: 'ask', line: 'Release 2.1.36 as a beta?' })])).toEqual({
      kind: 'needs-you',
      title: 'Needs you',
      body: 'Release 2.1.36 as a beta?',
      chatId: 'c1'
    })
  })

  it('two questions and a report: counted, oldest question first, its chat opens', () => {
    const p = digestPush([
      m({ kind: 'report', line: 'Shipped the login page.', chatId: 'c3', at: 5 }),
      m({ kind: 'ask', line: 'Which header?', chatId: 'c2', at: 4, about: 'Landing header' }),
      m({ kind: 'ask', line: 'Release 2.1.36 as a beta?', chatId: 'c1', at: 2 })
    ])!
    expect(p.title).toBe('Needs you · 2 questions')
    expect(p.body).toBe(
      'Release 2.1.36 as a beta?\nLanding header: Which header?\nAlso: Shipped the login page.'
    )
    expect(p.chatId).toBe('c1')
    expect(p.kind).toBe('needs-you')
  })

  it('reports only: the one report says itself; several are counted', () => {
    expect(
      digestPush([m({ kind: 'report', line: 'The SEO change failed its review.' })])
    ).toMatchObject({
      kind: 'done',
      title: 'Update',
      body: 'The SEO change failed its review.'
    })
    const p = digestPush([
      m({ kind: 'report', line: 'A.', chatId: 'a', at: 1, about: 'Header' }),
      m({ kind: 'report', line: 'B.', chatId: 'b', at: 2, about: 'Footer' })
    ])!
    expect(p.title).toBe('2 updates')
    expect(p.body).toBe('Footer: B.\nHeader: A.')
    expect(p.chatId).toBe('b')
  })

  it('never says "Tap to see what it did."', () => {
    expect(digestPush([])).toBeNull()
  })
})

describe('notify_person text and repeats', () => {
  it('cleans the text to one line and refuses the same news twice within hours', () => {
    expect(notifyText('  ## **2.1.36** beta\n is out ')).toBe('2.1.36 beta is out')
    expect(notifyText('   ')).toBe('')
    const last = { text: '2.1.36 beta is out', at: 0 }
    expect(isRepeatNotice(last, '2.1.36 Beta is out!', 60_000)).toBe(true)
    expect(isRepeatNotice(last, '2.1.37 beta is out', 60_000)).toBe(false)
    expect(isRepeatNotice(last, '2.1.36 beta is out', NOTICE_REPEAT_MS + 1)).toBe(false)
    expect(isRepeatNotice(undefined, 'x', 0)).toBe(false)
  })
})

describe('digestPush: earlier questions', () => {
  it('counts questions pushed before instead of repeating them', () => {
    expect(digestPush([m({ kind: 'report', line: 'The sites are live.' })], 2)).toMatchObject({
      kind: 'done',
      title: 'Update',
      body: 'The sites are live.\n2 earlier questions are still open.'
    })
  })
})

describe('personOnlyAction', () => {
  it('is false for checks the Conductor does itself, topic words alone, and negations', () => {
    for (const why of [
      'your check',
      'look at the screens in light and dark',
      'review sidebar card screenshots',
      'the approval card in light and dark',
      'approve the card screenshots',
      'check the sign-in screen layout',
      'the payment page copy',
      'the release notes wording',
      'no sign-in needed, just look at the screens',
      'nothing to approve; screens attached',
      'not a release go, only a review',
      ''
    ])
      expect(personOnlyAction(why), why).toBe(false)
  })

  it('is true for a concrete step only the person can take', () => {
    for (const why of [
      'try it on your iPhone',
      'on a real device, the Duo folded',
      'sign in to App Store Connect once',
      'your Firebase credentials',
      'pay for the domain',
      'approve the Apple Developer agreement',
      'your approval of the new pricing',
      'your go to merge into main',
      'release go for 2.1.36',
      'go to deploy the landing'
    ])
      expect(personOnlyAction(why), why).toBe(true)
  })
})

describe('a question answered from the push (2026-12-21)', () => {
  const block = (o: object): string => 'Built.\n\n```ask\n' + JSON.stringify(o) + '\n```'

  it('carries the exact question and labels of a single-choice ask', () => {
    const reply = block({
      question: 'Release 2.1.36 as a beta?',
      options: [{ label: 'Release', hint: 'beta only' }, { label: 'Not yet' }]
    })
    expect(pushAskOf(reply)).toEqual({
      question: 'Release 2.1.36 as a beta?',
      options: ['Release', 'Not yet']
    })
    expect(turnMoment({ role: 'conductor', reply })?.ask).toEqual({
      question: 'Release 2.1.36 as a beta?',
      options: ['Release', 'Not yet']
    })
  })

  it('no buttons for several picks, more than four options, a long label or no question', () => {
    const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Option ${i + 1}` }))
    expect(pushAskOf(block({ question: 'Which?', multiple: true, options: opts(3) }))).toBeNull()
    expect(pushAskOf(block({ question: 'Which?', options: opts(5) }))).toBeNull()
    expect(
      pushAskOf(
        block({ question: 'Which?', options: [{ label: 'x'.repeat(61) }, { label: 'No' }] })
      )
    ).toBeNull()
    expect(pushAskOf(block({ options: opts(2) }))).toBeNull()
    expect(pushAskOf('No block here.')).toBeNull()
    expect(pushAskOf(block({ question: 'Which?', options: opts(4) }))?.options).toHaveLength(4)
  })

  it('a push carries buttons only for exactly one new question', () => {
    const ask = { question: 'Release?', options: ['Release', 'Not yet'], at: 5 }
    expect(digestPush([m({ kind: 'ask', line: 'Release?', ask })])?.ask).toEqual(ask)
    expect(
      digestPush([
        m({ kind: 'ask', line: 'Release?', ask }),
        m({ kind: 'report', line: 'Shipped.', chatId: 'c2', at: 2 })
      ])?.ask
    ).toEqual(ask)
    expect(
      digestPush([
        m({ kind: 'ask', line: 'Release?', ask }),
        m({ kind: 'ask', line: 'Which header?', chatId: 'c2', at: 2 })
      ])?.ask
    ).toBeUndefined()
  })

  it('a button is stale once the person wrote in the chat after the question (notices do not count)', () => {
    const isNotice = (x: { source?: string }) => x.source === 'superagent'
    const row = (ts: number, data: object, kind = 'user') => ({
      kind,
      ts,
      data: JSON.stringify(data)
    })
    const rows = [
      row(100, { text: 'Q?' }, 'assistant'),
      row(150, { text: 'heartbeat', source: 'superagent' })
    ]
    expect(personWroteAfter(rows, 100, isNotice)).toBe(false)
    expect(
      personWroteAfter([...rows, row(160, { text: 'what are the 27 columns?' })], 100, isNotice)
    ).toBe(true)
    expect(personWroteAfter([row(90, { text: 'earlier' })], 100, isNotice)).toBe(false)
  })
})
