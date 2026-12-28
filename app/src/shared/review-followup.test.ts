import { describe, expect, it } from 'vitest'
import { CHECKING_MS, SAME_CARD_MS, aboutReview, followText, isNews, reviewPhase, type FollowCard, type ReviewTold } from './review-followup'
import { reviewChip, reviewDecision, type ReviewInfo } from './conductor-review'
import { describeNotice } from './system-notice'
import { noticeLine } from './quiet-turns'

const card = (o: Partial<FollowCard> = {}): FollowCard => ({
  chatId: 'a', title: 'Follow people', ticket: 446, reviewer: 'r', review: 481, kind: 'check', checks: 0, landed: false, head: 'h1', ...o
})
const told = (o: Partial<ReviewTold> = {}): ReviewTold => ({ reviewer: 'r', at: 1000, checks: 0, landed: false, head: 'h1', ...o })

describe('when a failed review is news for the Conductor', () => {
  it('once per state: never the same facts again', () => {
    expect(isNews(card(), null, 1000)).toBe(true)
    expect(isNews(card(), told(), 1000 + 100 * SAME_CARD_MS)).toBe(false)
    expect(isNews(card({ landed: true }), told({ landed: true }), 1e12)).toBe(false)
    expect(isNews(card({ kind: 'unsent', head: '' }), told({ head: '' }), 1e12)).toBe(false)
  })
  it('again when it lands, after a check that left something open, or with later commits, hours apart', () => {
    expect(isNews(card({ landed: true }), told(), 1001)).toBe(true)
    expect(isNews(card({ checks: 2 }), told(), 1001)).toBe(true)
    expect(isNews(card({ head: 'h2' }), told(), 1001)).toBe(false)
    expect(isNews(card({ head: 'h2' }), told(), 1000 + SAME_CARD_MS)).toBe(true)
    expect(isNews(card({ reviewer: 'r2' }), told({ landed: true }), 1001)).toBe(true)
    // A new answer of its author in words, also when all it did is on main.
    expect(isNews(card({ answer: 9 }), told({ landed: true, answer: 5 }), 1001)).toBe(true)
    expect(isNews(card({ answer: 5 }), told({ landed: true, answer: 5 }), 1e12)).toBe(false)
    expect(isNews(card({ kind: 'undone', head: '' }), told({ head: '' }), 1e12)).toBe(false)
    // It was only told to send the findings: the answer to them is news.
    expect(isNews(card(), told({ head: '' }), 1001)).toBe(true)
  })
})

it('tells an answer to the review from words about other work', () => {
  for (const t of ['The finding is not a problem', 'I do not agree with the review.', 'As for #481: fixed']) expect(aboutReview(t, 481)).toBe(true)
  for (const t of ['The header is done as well.', 'Pushed #4812.', 'Preview is up']) expect(aboutReview(t, 481)).toBe(false)
})

describe('what the card says meanwhile', () => {
  const at = { now: 10_000, reviewer: 'r', told: null, lastCheckAt: null, sentAt: null, working: false }
  const rv = (phase?: ReviewInfo['phase']): ReviewInfo => ({ state: 'needs-fixes', verdict: 'fail', rounds: 2, target: 'branch', signature: '', at: 1, phase })
  it('being fixed only while its author has the findings and works', () => {
    expect(reviewPhase({ ...at, sentAt: 5000, working: true })).toBe('fixing')
    expect(reviewPhase({ ...at, sentAt: 5000 })).toBeUndefined()
    expect(reviewPhase({ ...at, working: true })).toBeUndefined()
    // Sent before a check that found it still open: not on its way again yet.
    expect(reviewPhase({ ...at, sentAt: 5000, lastCheckAt: 6000, working: true })).toBeUndefined()
  })
  it('checking only while somebody was asked and nothing is recorded, and not for ever', () => {
    expect(reviewPhase({ ...at, told: told() })).toBe('checking')
    expect(reviewPhase({ ...at, told: told(), lastCheckAt: 2000 })).toBeUndefined()
    expect(reviewPhase({ ...at, told: told(), now: 1000 + CHECKING_MS })).toBeUndefined()
    expect(reviewPhase({ ...at, told: told({ head: '' }) })).toBeUndefined()
    expect(reviewPhase({ ...at, told: told({ reviewer: 'older' }) })).toBeUndefined()
  })
  it('a clock that is set back brings no label back', () => {
    expect(reviewPhase({ ...at, told: told(), now: 500 })).toBeUndefined()
    expect(reviewPhase({ ...at, told: told({ expired: true }), now: 2000 })).toBeUndefined()
    expect(reviewPhase({ ...at, sentAt: 11_000, working: true })).toBeUndefined()
    const fixing = { ...at, reviewer: 'long', sentAt: 5000, working: true }
    expect(reviewPhase({ ...fixing, now: 6000 })).toBe('fixing')
    expect(reviewPhase({ ...fixing, now: 5000 + CHECKING_MS })).toBeUndefined()
    expect(reviewPhase({ ...fixing, now: 6000 })).toBeUndefined()
    // Sent the findings again: a new day.
    expect(reviewPhase({ ...fixing, sentAt: 5500, now: 6000 })).toBe('fixing')
  })
  it('never reads as settled', () => {
    expect([reviewChip(rv()), reviewChip(rv('fixing')), reviewChip(rv('checking'))]).toEqual(['needs fixes', 'being fixed', 'checking fixes'])
  })
})

it('one message for many cards, that reads as one quiet line in the chat', () => {
  const many = [1, 2, 3, 4].map((n) => card({ ticket: n, review: 100 + n, landed: n === 1 }))
  const text = followText([...many, card({ kind: 'rereview', review: 548 }), card({ kind: 'unsent', review: 9 })])
  expect(text).toMatch(/- review #101 of #1 "Follow people", on main\n- review #102 of #2 "Follow people", on its branch/)
  expect(text).toMatch(/start ONE agent for all of them/)
  expect(text).toMatch(/rereview_of/)
  expect(followText([card()])).not.toMatch(/ONE agent|rereview_of|conductor_send_to_session/)
  expect(describeNotice(text).label).toBe('6 agents have answered their reviews, so the Conductor checks the findings')
  expect(noticeLine(text)).toBe('6 agents answered their reviews, let me check the fixes…')
})

it('the review cap opens once, only for findings that cannot be checked off one by one', () => {
  const review: ReviewInfo = { state: 'needs-fixes', verdict: 'fail', rounds: 2, target: 'branch', signature: '3|a.ts', at: 1 }
  const i = { files: [] as string[], unmerged: 0, isReviewer: false, review }
  expect(reviewDecision(i).review).toBe(false)
  expect(reviewDecision({ ...i, oneMore: true })).toMatchObject({ review: true, round: 3 })
  expect(reviewDecision({ ...i, oneMore: true, review: { ...review, rounds: 3 } }).review).toBe(false)
  expect(reviewDecision({ ...i, oneMore: true, unmerged: 3, files: ['a.ts'] })).toEqual({ review: false, why: 'waiting for the fixes' })
})
