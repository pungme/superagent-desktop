import { describe, expect, it } from 'vitest'
import {
  asksQuickReview,
  quickReviewNote,
  QUICK_SWITCH_TEXT,
  FULL_REVIEW_HINT
} from './quick-review'
import { parseVerdict } from './conductor-review'

const YES = [
  'Do a quick review of this PR',
  'quick four-eyes review of the branch fix/shared-signal please',
  'can you review this PR quickly?',
  'Review it fast, I have to leave',
  'quickly review the branch',
  'make the review faster',
  'the review is too slow',
  'this review takes too long man',
  'speed up the review',
  'Review the branch, just read the diff',
  'a faster code review would be enough'
]
/** Speed as the work itself, with or without a review in the sentence. */
const NO = [
  'make the page load faster',
  'The app is too slow, fix it',
  'make it faster',
  'why is the build so slow?',
  'quick question: which agents run?',
  'Review the PR that makes the page load faster',
  'Review this PR. The page should load faster after it.',
  'do a review of the quick settings page',
  'review the fast path in the parser',
  'Do a full review, not a quick review',
  "don't do a quick review, I want the tests run",
  'add a quick filter to the reviews page',
  'can you do a four-eyes review of #42?',
  'quick fix for the header, then review it',
  'fast forward main and start the review'
]

describe('asksQuickReview', () => {
  it.each(YES)('yes: %s', (t) => expect(asksQuickReview(t, false)).toBe(true))
  it.each(NO)('no, nothing running: %s', (t) => expect(asksQuickReview(t, false)).toBe(false))
  it.each(NO.filter((t) => t !== 'make it faster'))('no, even while a review runs: %s', (t) =>
    expect(asksQuickReview(t, true)).toBe(false)
  )
  it.each([
    'quick',
    'Quicker please',
    'faster!!',
    'make it quicker',
    'make it faster',
    'this is taking too long',
    'too slow',
    'can you speed it up?',
    'just read the diff'
  ])('a bare word counts only while a review runs: %s', (t) => {
    expect(asksQuickReview(t, true)).toBe(true)
    expect(asksQuickReview(t, false)).toBe(false)
  })
  it.each([
    'make the page faster',
    'make the header quicker to load',
    'faster animations please',
    'the login is too slow',
    'slow'.repeat(30)
  ])('names something else: %s', (t) => expect(asksQuickReview(t, true)).toBe(false))
  it('ignores quoted lines and Superagent notices', () => {
    expect(asksQuickReview('> do a quick review\nno, leave it', true)).toBe(false)
    expect(asksQuickReview('[Superagent] quick review of #101', true)).toBe(false)
  })
})

describe('the words', () => {
  it('Main does it itself when nothing runs, and switches the running agent otherwise', () => {
    expect(quickReviewNote([])).toContain('Do it yourself')
    expect(quickReviewNote([])).not.toContain('conductor_quick_review')
    expect(quickReviewNote(['#101 Shared signal review'])).toContain('conductor_quick_review')
    expect(quickReviewNote(['#101 Shared signal review'])).toContain('#101 Shared signal review')
    expect(quickReviewNote([])).toContain('never replaces the full check before landing')
  })
  it('the switched agent may never end on a plain pass', () => {
    expect(QUICK_SWITCH_TEXT).toContain('Never a plain pass')
    expect(
      parseVerdict('Quick review: code read, tests not finished.\nVERDICT: pass with notes')
        ?.verdict
    ).toBe('pass-with-notes')
  })
  it('the hint names the word that works', () => {
    expect(FULL_REVIEW_HINT).toContain('"quick"')
    expect(asksQuickReview('quick', true)).toBe(true)
  })
})
