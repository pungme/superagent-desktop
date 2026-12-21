/**
 * 2026-12-21, the person: a user found the Conductor deciding things for them too fast. "Let's not
 * decide by default, and the user can turn on that Conductor decides for you, but only the obvious
 * stuff." Off (the default), nothing Main reads tells it to answer an agent's question itself.
 */
import { describe, expect, it } from 'vitest'
import { conductorPrompt, judgementPrompt } from './conductor'
import { relayOnlyNote, settleFirstNote } from './boss-gate'
import { selfAnswerOnFrom } from '../main/self-answer-setting'

const SELF_WORDS = [
  /mode "self"/,
  /basis kind "obvious"/,
  /answer an obvious/i,
  /obvious and low-risk/i,
  /answer it with conductor_answer_ask/,
  /when a saved decision names the option/,
  /A step that is plainly the next one is decided/
]

describe('the switch', () => {
  it('is off for everyone who never turned it on (no value, old "0", anything else)', () => {
    expect(selfAnswerOnFrom(null)).toBe(false)
    expect(selfAnswerOnFrom(undefined)).toBe(false)
    expect(selfAnswerOnFrom('0')).toBe(false)
    expect(selfAnswerOnFrom('true')).toBe(false)
    expect(selfAnswerOnFrom('1')).toBe(true)
  })
})

describe("Main's prompt with the switch off (the default)", () => {
  for (const routing of ['auto', 'confirm'] as const) {
    it(`${routing}: never tells it to answer an agent's question itself`, () => {
      const p = conductorPrompt(routing)
      expect(p).toBe(conductorPrompt(routing, { selfAnswer: false }))
      for (const w of SELF_WORDS) expect(p).not.toMatch(w)
      // Every agent question goes to the person; relaying their own words stays.
      expect(p).toContain("Every open question an agent asks (an ask block) is the person's to answer")
      expect(p).toContain('call conductor_answer_ask mode "relay"')
      expect(p).toContain('never the choice itself')
    })
  }
  it('the safety floor wording stays in both modes', () => {
    for (const on of [false, true]) {
      const p = conductorPrompt('auto', { selfAnswer: on })
      expect(p).toContain('Never pick an option for the')
    }
  })
})

describe("Main's prompt with the switch on: exactly today's behaviour", () => {
  it('keeps the obvious-ask rules', () => {
    const p = conductorPrompt('auto', { selfAnswer: true })
    expect(p).toMatch(/mode "self"/)
    expect(p).toMatch(/basis kind "obvious"/)
    expect(judgementPrompt(true)).toMatch(/answer an obvious or already-settled ask yourself/)
    expect(p).not.toContain("Every open question an agent asks (an ask block) is the person's to answer")
  })
})

describe('the nudges after a turn', () => {
  const relayed =
    'Rename the helper?\n```ask\n{"question":"#104 Rename the helper to makeId?","agent":104,"multiple":false,"options":[{"label":"Yes"},{"label":"Leave it"}]}\n```'
  it('off: relaying an easy question is not pushed back as "answer it yourself"', () => {
    expect(relayOnlyNote(relayed, [], true)).toBe('')
    expect(settleFirstNote(relayed, [])).not.toMatch(/decided: send it/)
  })
  it('on: the old push to answer it stays', () => {
    expect(relayOnlyNote(relayed, [], true, true)).toMatch(/mode "self"/)
  })
})
