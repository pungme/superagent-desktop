import { describe, it, expect } from 'vitest'
import {
  combinedDecision,
  ownFilesOf,
  isTrivialChange,
  parseVerdict,
  reviewChip,
  reviewDecision,
  reviewerBrief,
  verdictMessage,
  workSignature,
  type ReviewInfo
} from './conductor-review'
import { landingAdvice, type LandingInput } from './conductor-landing'

const files = ['src/renderer/Sidebar.tsx', 'src/assets/main.css']
const rv = (o: Partial<ReviewInfo> = {}): ReviewInfo => ({
  state: 'verified',
  verdict: 'pass',
  rounds: 1,
  target: 'branch',
  signature: workSignature(3, files),
  at: 1,
  ...o
})

describe('when to review', () => {
  it('reviews finished, non-trivial work and flags UI changes', () => {
    const d = reviewDecision({ files, unmerged: 3, isReviewer: false })
    expect(d).toEqual({ review: true, ui: true, round: 1 })
    const b = reviewDecision({ files: ['src/main/x.ts'], unmerged: 1, isReviewer: false })
    expect(b.review && b.ui).toBe(false)
  })
  it('skips trivial changes (copy, comments, tests only) and says why', () => {
    expect(isTrivialChange(['README.md', 'src/a.test.ts', 'e2e/x.spec.ts'])).toBe(true)
    const d = reviewDecision({
      files: ['README.md', 'src/a.test.ts'],
      unmerged: 1,
      isReviewer: false
    })
    expect(d.review).toBe(false)
    expect(!d.review && d.why).toMatch(/trivial/)
    expect(isTrivialChange(['README.md', 'src/a.ts'])).toBe(false)
  })
  it('never reviews a reviewer, nothing, or work already being reviewed', () => {
    expect(reviewDecision({ files, unmerged: 1, isReviewer: true }).review).toBe(false)
    expect(reviewDecision({ files: [], unmerged: 0, isReviewer: false }).review).toBe(false)
    expect(
      reviewDecision({ files, unmerged: 3, isReviewer: false, review: rv({ state: 'reviewing' }) })
        .review
    ).toBe(false)
  })
  it('one review per change: same work is not reviewed again, a failed one waits for fixes', () => {
    expect(reviewDecision({ files, unmerged: 3, isReviewer: false, review: rv() }).review).toBe(
      false
    )
    const failed = rv({ state: 'needs-fixes', verdict: 'fail' })
    const waiting = reviewDecision({ files, unmerged: 3, isReviewer: false, review: failed })
    expect(!waiting.review && waiting.why).toMatch(/fixes/)
  })
  it('allows ONE re-review after fixes, then the cap holds', () => {
    const failed = rv({ state: 'needs-fixes', verdict: 'fail' })
    const fixed = reviewDecision({ files, unmerged: 4, isReviewer: false, review: failed })
    expect(fixed).toEqual({ review: true, ui: true, round: 2 })
    const second = rv({ state: 'needs-fixes', verdict: 'fail', rounds: 2 })
    const again = reviewDecision({ files, unmerged: 5, isReviewer: false, review: second })
    expect(!again.review && again.why).toMatch(/cap/)
  })
})

describe('combined result on main', () => {
  const a = { title: 'Pills', ticket: 101, files: ['main.css', 'a.ts'] }
  const b = { title: 'Icons', ticket: 102, files: ['main.css', 'b.ts'] }
  it('checks when two agents changed the same file, once', () => {
    const d = combinedDecision({ agents: [a, b], checkedBefore: null, running: false })
    expect(d.check && d.shared).toEqual(['main.css'])
    if (!d.check) return
    expect(
      combinedDecision({ agents: [a, b], checkedBefore: d.signature, running: false }).check
    ).toBe(false)
  })
  it('checks two agents on a shared stylesheet or schema even in different files', () => {
    const d = combinedDecision({
      agents: [
        { title: 'A', ticket: 1, files: ['x.css', 'a.ts'] },
        { title: 'B', ticket: 2, files: ['y.css'] }
      ],
      checkedBefore: null,
      running: false
    })
    expect(d.check).toBe(true)
  })
  it('stays quiet for separate files, one agent, trivial work or a running check', () => {
    const c = { title: 'C', ticket: 3, files: ['c.ts'] }
    expect(combinedDecision({ agents: [a, c], checkedBefore: null, running: false }).check).toBe(
      false
    )
    expect(combinedDecision({ agents: [a], checkedBefore: null, running: false }).check).toBe(false)
    const docs = [
      { title: 'D', ticket: 4, files: ['README.md'] },
      { title: 'E', ticket: 5, files: ['README.md'] }
    ]
    expect(combinedDecision({ agents: docs, checkedBefore: null, running: false }).check).toBe(
      false
    )
    expect(combinedDecision({ agents: [a, b], checkedBefore: null, running: true }).check).toBe(
      false
    )
  })
})

describe('the reviewer brief and the verdict', () => {
  it('is independent and asks for screenshots in light and dark for UI work', () => {
    const t = reviewerBrief({
      asked: 'make the conductor look good',
      claims: 'all done',
      criteria: 'styled',
      target: 'main',
      ui: true,
      title: 'x'
    })
    expect(t).toContain('do not trust its summary')
    expect(t).toContain('never edit the author’s code')
    expect(t).toMatch(/BOTH light and dark/)
    expect(t).toMatch(/production app/i)
    expect(t).toContain('VERDICT: pass | pass with notes | not tested | fail')
    expect(t).toContain('make the conductor look good')
  })
  it('caps nits at five, wants file:line evidence and skips what CI checks', () => {
    const t = reviewerBrief({ asked: 'a', claims: '', criteria: 'c', target: 'main', ui: false, title: 'x' })
    expect(t).toMatch(/at most 5/)
    expect(t).toMatch(/file and line/)
    expect(t).toMatch(/Skip what CI/)
    expect(t).toMatch(/report every one/)
  })
  it('holds the relayed findings to the cap: severe uncapped, nits without file:line dropped', () => {
    const nits = Array.from({ length: 8 }, (_, k) => `[minor] src/a.ts:${k + 1} rename x — evidence — fix`)
    const severe = Array.from({ length: 7 }, (_, k) => `[major] breaks flow ${k} — no line given — fix`)
    const v = parseVerdict(
      ['VERDICT: pass with notes', 'SUMMARY: ok.', 'FINDINGS:', ...severe, ...nits, '- [nit] the wording feels off'].join('\n')
    )!
    const lines = v.summary.split('\n')
    expect(lines.filter((l) => l.startsWith('[major]'))).toHaveLength(7)
    expect(lines.filter((l) => l.startsWith('[minor]'))).toHaveLength(5)
    expect(v.summary).not.toContain('wording feels off')
    expect(v.summary).toContain('3 more minor points (over the cap of 5) and 1 minor point without file:line evidence')
    expect(parseVerdict('VERDICT: pass\nSUMMARY: fine\nFINDINGS: none')!.summary).toBe('SUMMARY: fine\nFINDINGS: none')
  })
  it('parses the last verdict line', () => {
    expect(parseVerdict('Looks ok\nVERDICT: pass\nSUMMARY: fine')?.verdict).toBe('pass')
    expect(parseVerdict('VERDICT: pass with notes\nSUMMARY: x')?.verdict).toBe('pass-with-notes')
    expect(
      parseVerdict('VERDICT: pass | pass with notes | fail\n...\nVERDICT: fail\nSUMMARY: broke')
        ?.verdict
    ).toBe('fail')
    expect(parseVerdict('**VERDICT:** fail')?.verdict).toBe('fail')
    expect(parseVerdict('no verdict here')).toBeNull()
  })
  it('routes: a fail goes to the author and never to landing; a pass continues', () => {
    const base = {
      title: 'Pills',
      ticket: 101,
      summary: 's',
      round: 1,
      target: 'branch' as const,
      authorAlive: true
    }
    const f = verdictMessage({ ...base, verdict: 'fail' })
    expect(f).toContain('Do not propose landing')
    expect(f).toContain('conductor_send_to_session')
    expect(verdictMessage({ ...base, verdict: 'fail', authorAlive: false })).toContain(
      'fixer agent'
    )
    expect(verdictMessage({ ...base, verdict: 'fail', round: 2 })).toContain('cap is reached')
    const p = verdictMessage({ ...base, verdict: 'pass' })
    expect(p).toContain('screenshots')
    expect(p).not.toContain('Do not propose landing')
  })
  it('chips', () => {
    expect(reviewChip(undefined)).toBeNull()
    expect(reviewChip(rv({ state: 'reviewing' }))).toBe('reviewing')
    expect(reviewChip(rv())).toBe('verified')
    expect(reviewChip(rv({ state: 'needs-fixes', verdict: 'fail' }))).toBe('needs fixes')
  })
})

describe('landing never proposes on a fail or without a needed review', () => {
  const base: LandingInput = {
    title: 'Pills',
    ticket: 101,
    branch: 'pills',
    unmerged: 3,
    files,
    idle: true,
    verdict: 'finished',
    reply: 'Done. All tests pass.',
    others: [],
    alsoReady: [],
    mergeRunning: false,
    askedBefore: null,
    pushesToMain: false
  }
  const why = (o: Partial<LandingInput>): string => {
    const r = landingAdvice({ ...base, ...o })
    return r.ask ? 'ASK' : r.why
  }
  it('waits for a needed review, never lands on a fail, a running or unclear one', () => {
    expect(why({ reviewNeeded: true })).toBe('review it first')
    expect(why({ review: rv({ state: 'needs-fixes', verdict: 'fail' }) })).toMatch(/failed/)
    expect(why({ review: rv({ state: 'reviewing' }) })).toMatch(/running/)
    expect(why({ review: rv({ state: 'inconclusive' }) })).toMatch(/inconclusive/)
    // fixed after a failed re-review: the cap means the person decides, not a landing ask
    expect(
      why({
        review: rv({ state: 'needs-fixes', verdict: 'fail', rounds: 2, signature: 'old' }),
        reviewNeeded: false
      })
    ).toMatch(/still failed/)
  })
  it('puts the verdict in the proposal after a pass, and says when a review was skipped', () => {
    const r = landingAdvice({ ...base, review: rv({ summary: 'Styled in light and dark.' }) })
    expect(r.ask && r.text).toContain('PASS')
    expect(r.ask && r.text).toContain('Styled in light and dark.')
    const s = landingAdvice({
      ...base,
      reviewSkip: 'trivial change (copy, comments or tests only)'
    })
    expect(s.ask && s.text).toContain('No independent review was run')
  })
})

describe('the combined check counts only what agents changed themselves (MOFF 2026-12-02)', () => {
  // The wheel (#163) and quiz (#164) branches both carried 57124b5 from origin/screener; neither wrote it.
  const shared = {
    key: '1796180000 dev@example.com Screener: Spots / Ads section on the remote',
    files: ['screener/README.md', 'screener/remote.html', 'screener/screen.html']
  }
  const wheel = {
    title: 'Movie wheel of fortune game',
    ticket: 163,
    dirty: [],
    commits: [
      shared,
      { key: '1 a Wheel', files: ['screener/games/wheel.mjs', 'screener/server.mjs'] }
    ]
  }
  const quiz = {
    title: 'Quiz questions for film trivia',
    ticket: 164,
    dirty: [],
    commits: [shared, { key: '2 b Trivia', files: ['screener/games/trivia-questions-quiz.json'] }]
  }
  const tickets = { title: '2 Saturday tickets', ticket: 167, dirty: [], commits: [] }
  const decide = (a: Parameters<typeof ownFilesOf>[0]): ReturnType<typeof combinedDecision> =>
    combinedDecision({ agents: ownFilesOf(a), checkedBefore: null, running: false })

  it("a commit both branches merged in is nobody's: no check", () => {
    expect(decide([wheel, quiz, tickets]).check).toBe(false)
  })
  it('an agent with no commits and no diff has no files', () => {
    expect(ownFilesOf([tickets])[0].files).toEqual([])
  })
  it('two agents that each changed the same file themselves: check', () => {
    const quiz2 = {
      ...quiz,
      commits: [...quiz.commits, { key: '3 b Remote tab', files: ['screener/remote.html'] }]
    }
    const wheel2 = {
      ...wheel,
      commits: [...wheel.commits, { key: '4 a Remote wheel', files: ['screener/remote.html'] }]
    }
    const d = decide([wheel2, quiz2])
    expect(d.check && d.shared).toEqual(['screener/remote.html'])
  })
  it("uncommitted edits count as the agent's own", () => {
    const d = decide([
      { ...wheel, dirty: ['screener/remote.html'] },
      { ...quiz, dirty: ['screener/remote.html'] }
    ])
    expect(d.check).toBe(true)
  })
})

import { titledReviewer } from './conductor-review'
import { judgeReviewer } from './conductor-state'
describe('a reviewer by its title (WD-479, 2026-12-15)', () => {
  it('knows the agent the person asked about', () => {
    expect(titledReviewer('WD-479 Wrapped independent review')).toBe(true)
    expect(titledReviewer('Review: Screener prizes promo page')).toBe(true)
    expect(titledReviewer('Audit: payout rules')).toBe(true)
    expect(titledReviewer('Review deadline changes')).toBe(false)
    expect(titledReviewer('Wrapped fix')).toBe(false)
  })
  it('its "Verdict: pass with notes" report is Done, a report without one is not judged here', () => {
    expect(judgeReviewer('**Verdict: pass with notes.** This covers #201...')?.state).toBe('done')
    expect(judgeReviewer('Interim audit: no verdict yet.')).toBeNull()
  })
})
