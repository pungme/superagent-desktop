import { describe, expect, it } from 'vitest'
import { offerNote, pushForwardNote } from './act-now'
import { settleFirstNote } from './boss-gate'
import { JUDGEMENT_PROMPT, conductorPrompt, judgementPrompt } from './conductor'
import { isStepMenu } from './settle-first'
import { silentMessage } from './supervision'

const ask = (o: object): string => '```ask\n' + JSON.stringify(o) + '\n```'

// #390: the iOS agent asked from a stale local checkout.
const stale = ask({
  question: '#390 iOS: Build a Conductor view for the phone?',
  agent: 390,
  ask: '390/1a2b3c4d',
  options: [{ label: 'Yes, build it' }, { label: 'Skip it' }]
})
const release = ask({
  question: '#390: Cut the TestFlight build now?',
  agent: 390,
  options: [{ label: 'Yes, cut it' }, { label: 'Not yet' }]
})

describe('settle before you relay', () => {
  it('flags a relayed low-risk agent question with no fact look', () => {
    expect(settleFirstNote(`#390 asks.\n${stale}`, [])).toMatch(/WITHOUT CHECKING THE FACTS/)
  })
  it('is quiet once Main looked at facts or acted', () => {
    expect(settleFirstNote(stale, ['x__conductor_check'])).toBe('')
    expect(settleFirstNote(stale, ['x__Bash'])).toBe('')
    expect(settleFirstNote(stale, ['x__conductor_inspect_session'])).toBe('')
    expect(settleFirstNote(stale, ['x__conductor_send_to_session'])).toBe('')
  })
  it('never touches the safety floor or an ask that is not an agent relay', () => {
    expect(settleFirstNote(release, [])).toBe('')
    expect(settleFirstNote(ask({ question: 'Build a Conductor view?', options: [{ label: 'Yes' }, { label: 'No' }] }), [])).toBe('')
  })
  it('isStepMenu: steps are, safety asks and person-only asks are not', () => {
    expect(isStepMenu({ question: 'Start the review?', options: [{ label: 'Start the review' }, { label: 'Later' }] })).toBe(true)
    expect(isStepMenu({ question: 'Merge to main?', options: [{ label: 'Yes' }, { label: 'No' }] })).toBe(false)
    expect(isStepMenu({ question: 'Which logo?', options: [{ label: 'The round one' }, { label: 'The square one' }] })).toBe(false)
    expect(isStepMenu({ question: 'Shall I start? Click Allow in the dialog', options: [{ label: 'Yes' }] })).toBe(false)
  })
})

describe('next steps after a finish report are done, not offered', () => {
  it('a menu of low-risk steps after a finish is flagged', () => {
    const t = `#216 is done.\n${ask({ question: 'Start the review?', options: [{ label: 'Start the review' }, { label: 'Not now' }] })}`
    expect(pushForwardNote(t, [], true)).toMatch(/OFFERED THE NEXT STEP/)
  })
  it('a real ask (merge, release, taste) still ends a finish turn', () => {
    const t = ask({ question: 'Merge #216 to main?', options: [{ label: 'Merge' }, { label: 'Wait' }] })
    expect(pushForwardNote(`Done.\n${t}`, [], true)).toBe('')
  })
  it('"say go and I\'ll start it" is an offer', () => {
    expect(offerNote('#216 is done.\n\nSay go and I\'ll start the review.', [])).toMatch(/OFFERED INSTEAD OF DOING/)
    expect(offerNote('Reply yes and I will kick off the build.', [])).toMatch(/OFFERED/)
    expect(offerNote('Started the review on #216.', [])).toBe('')
  })
})

describe('stalled notices settle, not [quiet]', () => {
  it('the stalled notice tells Main to send a settled wait on', () => {
    const msg = silentMessage([
      { chatId: 'c', title: 'T', ticket: 5, last: 'waiting', waitsOn: 'beta.89', silence: { silentMs: 3_600_000, limitMs: 600_000, network: false } } as never
    ])
    expect(msg).toMatch(/already settled/)
    expect(msg).toMatch(/send it on with that fact now/)
  })
})

describe('the prompt', () => {
  const p = JUDGEMENT_PROMPT
  it('carries the settle-first rule', () => {
    expect(p).toContain('Settle before you relay, decide, then act')
    expect(p).toContain('is CORRECTED with the facts, never relayed')
    expect(p).toContain('Next steps after any finish report are DONE, not offered')
    expect(p).toContain('not by [quiet]')
  })
  it('keeps the safety floor and never answering for the person', () => {
    // Off (the default): the choice stays the person's; on: the old wording with the safety floor.
    expect(p).toContain('You settle facts and wrong premises, never the choice itself')
    expect(judgementPrompt(true)).toContain('The safety floor and "never answer for the person" are untouched')
    expect(conductorPrompt('confirm')).toContain('Never pick an option for the')
  })
})
