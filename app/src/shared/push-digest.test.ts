import { describe, it, expect } from 'vitest'
import { askQuestion, digestPush, openingSentence, turnMoment, type Moment } from './push-digest'

const ASK =
  'The beta is built and checked.\n\n```ask\n{"question": "Release 2.1.36 as a beta?", "options": [{"label": "Release"}, {"label": "Not yet"}]}\n```\n\nNEEDS YOU: a go for the release'

describe('turnMoment: which turn ends push', () => {
  it('a worker under a Conductor never pushes, whatever it says', () => {
    expect(turnMoment({ role: 'worker', reply: 'Done. Shipped it.\n\nDONE' })).toBeNull()
    expect(turnMoment({ role: 'worker', reply: ASK })).toBeNull()
  })

  it('a question with choices pushes as an ask, with the question itself', () => {
    expect(turnMoment({ role: 'conductor', reply: ASK })).toEqual({
      kind: 'ask',
      line: 'Release 2.1.36 as a beta?'
    })
    expect(turnMoment({ role: 'solo', reply: ASK })?.kind).toBe('ask')
  })

  it('the Conductor reporting pushes its opening sentence', () => {
    const r = turnMoment({
      role: 'conductor',
      reply:
        'The SEO change failed its review: the branch clashes with the security fix we just shipped. Also, people who switch on "hide me from search" still show up.'
    })
    expect(r).toEqual({
      kind: 'report',
      line: 'The SEO change failed its review: the branch clashes with the security fix we just shipped.'
    })
  })

  it('a quiet wake-up check pushes nothing', () => {
    expect(turnMoment({ role: 'conductor', reply: 'Nothing new.', quiet: true })).toBeNull()
  })

  it('a chat on its own: a real result pushes, a progress note or a build wait does not', () => {
    expect(
      turnMoment({
        role: 'solo',
        reply: 'Fixed the header: it no longer collapses below 400px.\n\nDONE'
      })
    ).toEqual({ kind: 'report', line: 'Fixed the header: it no longer collapses below 400px.' })
    expect(turnMoment({ role: 'solo', reply: 'On it.' })).toBeNull()
    expect(turnMoment({ role: 'solo', reply: 'Build started.\n\nWAITING ON CI' })).toBeNull()
    expect(turnMoment({ role: 'solo', reply: '' })).toBeNull()
  })

  it('READY TO CHECK asks the person', () => {
    expect(
      turnMoment({
        role: 'solo',
        reply:
          'The fix is on main and verified in the simulator.\n\nREADY TO CHECK: try it on your iPhone'
      })?.kind
    ).toBe('ask')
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

describe('turnMoment: who started the turn', () => {
  it('an answer to what the person typed at the Mac stays on the Mac unless it asks', () => {
    expect(turnMoment({ role: 'conductor', reply: 'Not on the Duo.', startedBy: 'mac' })).toBeNull()
    expect(turnMoment({ role: 'conductor', reply: ASK, startedBy: 'mac' })?.kind).toBe('ask')
    expect(turnMoment({ role: 'conductor', reply: 'Not on the Duo.', startedBy: 'phone' })).toEqual(
      { kind: 'report', line: 'Not on the Duo.' }
    )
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
