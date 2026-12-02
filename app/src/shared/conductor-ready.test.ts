import { describe, expect, it } from 'vitest'
import { judgeReply } from './conductor-state'
import { readySatisfied } from './conductor-ready'
import { relayedAndAnswered } from './conductor-close'

// #241's report, as the agent wrote it (2026-12-02).
const R241 =
  'Nothing was left to do: **SuperAgent 1.0.4 (build 234) is live on the App Store.** Apple approved it, and because the release was set to go out automatically after approval, it went out without needing your go. App Store Connect shows it as "Ready for Distribution", and the review submission is closed.\n\nThe build-number commit (`5d47c02`, 233 → 234) is already on `origin/main`, so I didn\'t need to push anything.\n\nDONE'

const R267 =
  'Done. Desktop beta 2.1.3-beta.91 is released and published as a prerelease.\n\n- **CI:** the GitHub Actions Release run finished green.\n- **Not done:** there was no real-data check with copies of the live stores. This was a version bump plus notes file, with no code change in my commit.\n- **Not touched:** no tickets, TestFlight, App Store or landing publish.\n\nDONE'

describe('"Nothing was left to do" is not an open item', () => {
  it("#241's exact report is Done, not Waiting · left open", () => {
    const j = judgeReply(R241)
    expect(j.state).toBe('done')
  })
  it('a real open item still holds', () => {
    expect(judgeReply('Pushed.\n\nWhat is left to do: the iPad layout.\n\nDONE').state).not.toBe('done')
  })
})

describe('Ready to check that is really done', () => {
  it('the release agent itself (#267): Not done: no real-data check, released → Done', () => {
    const j = judgeReply(R267)
    expect(j.state).toBe('ready')
    expect(
      readySatisfied({ why: j.why ?? '', reply: R267, shipKnown: true, unmerged: 0, words: 'in beta.91' })
    ).toBe('in beta.91')
  })
  it('"ships in next beta" stays until a beta carries it', () => {
    const reply = 'Fixed and pushed. It ships in the next beta.\n\nDONE'
    const f = { why: 'ships in next beta', reply, shipKnown: true, unmerged: 0 }
    expect(readySatisfied({ ...f, words: 'ships next beta' })).toBeNull()
    expect(readySatisfied({ ...f, words: 'in beta.92' })).toBe('in beta.92')
  })
  it('"README pushed" is Done once it is on main (#264)', () => {
    const reply = 'Done. The README now has a Conductor section. It is pushed to main as `eb80808a`.\n\nDONE'
    const why = "Not done: I didn't add an iPhone screenshot; the README already has"
    expect(readySatisfied({ why, reply, shipKnown: true, unmerged: 0, words: 'on main' })).toBe('on main')
    expect(readySatisfied({ why, reply, shipKnown: true, unmerged: 2 })).toBeNull()
  })
  it('"not checked yet … in no release yet" (#233) stays: a release does not verify it', () => {
    expect(
      readySatisfied({
        why: "Not checked yet: I haven't seen it hold live, because this change isn't in any release yet",
        reply: 'Pushed.\n\nDONE',
        shipKnown: true,
        unmerged: 0,
        words: 'in beta.91'
      })
    ).toBeNull()
  })
  it("a check only the person can make, or a READY TO CHECK line, stays", () => {
    expect(
      readySatisfied({
        why: 'try it on your iPhone',
        reply: 'Pushed.\n\nDONE',
        shipKnown: true,
        unmerged: 0,
        words: 'on main'
      })
    ).toBeNull()
    expect(
      readySatisfied({
        why: 'not checked yet',
        reply: 'Pushed.\n\nREADY TO CHECK: the layout',
        shipKnown: true,
        unmerged: 0
      })
    ).toBeNull()
  })
})

describe('a relayed report the person answered is seen', () => {
  it('any message after the relay counts; one before it does not', () => {
    expect(relayedAndAnswered([100, 300], [50, 250, 400, 500], 90)).toBe(400)
    expect(relayedAndAnswered([100], [50], 90)).toBeNull()
    // A relay from before the agent finished is not its report.
    expect(relayedAndAnswered([100], [200], 150)).toBeNull()
  })
})
