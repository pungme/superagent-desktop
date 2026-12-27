import { describe, expect, it } from 'vitest'
import {
  AUTO_CLOSE_AFTER_MS,
  AUTO_CLOSE_GRACE_MS,
  autoCloseDecision,
  autoCloseNote,
  autoCloseReviewsNote,
  type AutoCloseFacts
} from './conductor-autoclose'

const H = 3_600_000
const doneAt = 1_000_000_000
const base: AutoCloseFacts = {
  now: doneAt + 10 * 60_000,
  state: 'done',
  handMark: false,
  reviewer: false,
  shipKnown: true,
  unmerged: 0,
  doneAt,
  reportedAt: null,
  agentSeenAt: null,
  mainSeenAt: null
}
const d = (f: Partial<AutoCloseFacts>) => autoCloseDecision({ ...base, ...f })

describe('a done-done agent closes only after the person saw it, or after 24 h', () => {
  it('not seen yet: stays open', () => {
    expect(d({})).toEqual({ close: false, why: 'not seen yet' })
  })

  it('the person opened the agent after it finished: closes (after a short grace)', () => {
    expect(d({ agentSeenAt: doneAt + 60_000 })).toMatchObject({ close: true, why: 'you opened it' })
    // Seen a moment ago: not instantly.
    expect(d({ agentSeenAt: base.now - 10_000 }).close).toBe(false)
    // Opened BEFORE it finished does not count as seeing the report.
    expect(d({ agentSeenAt: doneAt - 60_000 }).close).toBe(false)
  })

  it("the Conductor's report reached Main and the person looked at Main after it: closes", () => {
    expect(d({ reportedAt: doneAt + 30_000, mainSeenAt: doneAt + 60_000 })).toMatchObject({
      close: true,
      why: "you saw the Conductor's report"
    })
    // Main seen before the report arrived: not yet.
    expect(d({ reportedAt: doneAt + 120_000, mainSeenAt: doneAt + 60_000 }).close).toBe(false)
    // Main seen but nothing reported: not yet.
    expect(d({ mainSeenAt: doneAt + 60_000 }).close).toBe(false)
  })

  it('24 hours after it finished it closes anyway; never in the first minutes', () => {
    expect(d({ now: doneAt + AUTO_CLOSE_AFTER_MS })).toMatchObject({
      close: true,
      why: 'done for 24 hours'
    })
    expect(d({ now: doneAt + 23 * H }).close).toBe(false)
    expect(d({ now: doneAt + AUTO_CLOSE_GRACE_MS - 1, agentSeenAt: doneAt }).close).toBe(false)
  })

  it.each([
    [{ state: 'ready' as const }, 'not done (ready)'],
    [{ state: 'waiting' as const }, 'not done (waiting)'],
    [{ state: 'working' as const }, 'not done (working)'],
    [{ state: 'needs-you' as const }, 'not done (needs-you)'],
    [{ unmerged: 2 }, 'commits not on main'],
    [{ shipKnown: false }, 'git not read yet'],
    [{ handMark: true }, 'state set by hand']
  ])('never: %o', (f, why) => {
    expect(d({ ...f, now: doneAt + 2 * AUTO_CLOSE_AFTER_MS, agentSeenAt: doneAt + 1 })).toEqual({
      close: false,
      why
    })
  })

  it('a reviewer closes once its verdict was seen, at once when what it reviewed is gone, else after a day', () => {
    const r = { reviewer: true, unmerged: 5, shipKnown: false }
    expect(d({ ...r, now: doneAt + 60_000 })).toEqual({ close: false, why: 'just finished' })
    expect(d({ ...r, now: doneAt + 10 * 60_000 })).toEqual({ close: false, why: 'verdict not seen yet' })
    expect(d({ ...r, now: doneAt + 10 * 60_000, agentSeenAt: doneAt + 1 })).toEqual({
      close: true,
      why: 'its verdict was seen'
    })
    expect(d({ ...r, now: doneAt + 5_000, reviewedGone: 'it landed' })).toEqual({
      close: true,
      why: 'it landed'
    })
    expect(d({ ...r, now: doneAt + 2 * AUTO_CLOSE_AFTER_MS })).toMatchObject({ close: true })
    // A reviewer that is not Done (no verdict) is never closed here.
    expect(d({ ...r, state: 'idle' as const, reviewedGone: 'it landed' })).toMatchObject({ close: false })
  })

  it('says it in one quiet line', () => {
    expect(
      autoCloseNote({
        ticket: 207,
        title: 'Hide account chip on agent cards',
        shipped: 'in beta.87'
      })
    ).toBe(
      'Closed #207 Hide account chip on agent cards (done, in beta.87). A follow-up reopens it.'
    )
  })
})

it('several reviewers closed at one look are one line', () => {
  expect(autoCloseReviewsNote([262, 263, null])).toBe(
    'Closed 3 finished reviews: #262, #263. A follow-up reopens them.'
  )
})

it('a failed review that nothing answered says so when it goes', () => {
  expect(autoCloseNote({ ticket: 5, title: 'Review: Header', foundProblems: true })).toBe(
    'Closed #5 Review: Header (its review found problems). A follow-up reopens it.'
  )
  expect(autoCloseReviewsNote([5, 6], [6])).toBe('Closed 2 finished reviews: #5, #6 (found problems). A follow-up reopens them.')
})
