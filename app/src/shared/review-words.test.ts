import { describe, expect, it } from 'vitest'
import { briefRereviews, handsOverFindings, reviewOutcome, reviewWhy } from './review-words'
import { agentStatus, judgeReviewer } from './conductor-state'
import {
  groupOf,
  isReviewed,
  reviewFailed,
  sentBackLine,
  stateLabel,
  stateLabelShort,
  stateTip,
  stateTone,
  type ConductorSession
} from './conductor'

/** 2026-12-23, the person on a green "Done · verdict: fail" pill: "What do u mean done but verdict fail". */
const base = {
  closed: false,
  approval: false,
  ask: false,
  generating: false,
  background: 0,
  keeperPending: false,
  reviewer: true
}
const card = (why: string): Pick<ConductorSession, 'status' | 'state' | 'stateWhy'> => {
  const s = agentStatus({ ...base, saved: { state: 'done', why, by: 'agent' } })
  return { status: 'idle', state: s.state, stateWhy: s.why }
}

describe('a finished review says what it found', () => {
  it.each([
    ['verdict: fail', 'Reviewed · problems found', 'done rv-problems', 'review found problems'],
    ['verdict: pass', 'Reviewed · passed', 'done', 'review passed'],
    ['verdict: pass with notes', 'Reviewed · passed with notes', 'done', 'review passed with notes'],
    ['', 'Reviewed', 'done', 'review finished']
  ])('a saved %j reads %j', (saved, label, tone, sent) => {
    const s = card(saved)
    expect(s.state).toBe('done')
    expect(groupOf(s)).toBe('done')
    expect(stateLabel(s)).toBe(label)
    expect(stateLabelShort(s)).toBe(label)
    expect(stateTone(s)).toBe(tone)
    // What an older phone puts after "Done · ".
    expect(s.stateWhy).toBe(sent)
    expect(`Done · ${s.stateWhy}`).not.toMatch(/fail|verdict/i)
    // A row straight from an older Mac reads the same.
    if (saved) expect(stateLabel({ ...s, stateWhy: saved })).toBe(label)
  })

  it('what is saved is unchanged, so an older app still reads it', () => {
    expect(judgeReviewer('VERDICT: fail\nSUMMARY: x')).toMatchObject({ state: 'done', why: 'verdict: fail' })
    expect(judgeReviewer('VERDICT: pass with notes')?.why).toBe('verdict: pass with notes')
  })

  it('other reasons are left alone', () => {
    expect(reviewOutcome('in beta.87')).toBeNull()
    expect(reviewWhy('in beta.87')).toBe('in beta.87')
    expect(stateLabel({ status: 'idle', state: 'done', stateWhy: 'in beta.87' })).toBe('Done · in beta.87')
    expect(stateLabel({ status: 'idle', state: 'done' })).toBe('Done')
    // A reviewer that works again is Working, not red.
    expect(stateTone({ status: 'working', state: 'working', stateWhy: 'review found problems' })).toBe('working')
  })

  it('says where the findings went only on a failed review, only when known', () => {
    const fail = card('verdict: fail')
    expect(sentBackLine({ ...fail, sentBackTo: '#268' })).toBe('Sent back to #268')
    expect(sentBackLine(fail)).toBeNull()
    expect(sentBackLine({ ...card('verdict: pass'), sentBackTo: '#268' })).toBeNull()
    expect(stateTip({ ...fail, sentBackTo: '#268' })).toBe('Reviewed · problems found — Sent back to #268')
    expect(stateTip(fail)).toBe('Reviewed · problems found')
  })
})

describe('a message that hands the findings to the author (real ones)', () => {
  it.each([
    ['The independent review failed the range work: selecting, Ask and undo are good', 269],
    ['The re-review (#267) found one broken flow and four small things. Fix all five now', 267],
    ['Reviewer #357 failed the branch. Fix all of these', 357],
    ['I checked your work and it does not pass yet: Fix both findings from reviewer376 on your SEO branch', 376]
  ])('%s', (text, n) => expect(handsOverFindings(text, n)).toBe(true))

  it.each([
    ['Continue from where you stopped: your turn ended at 08:53', 269],
    ['Independent review #459 is running on 19584846. Meanwhile, three things', 459],
    ['Re-review #369 failed, mainly because the branch no longer merges', 358],
    ['Merge into main failed, try again', 245]
  ])('not: %s', (text, n) => expect(handsOverFindings(text, n)).toBe(false))
})

describe('a failed review a newer one took the place of', () => {
  const s = { status: 'idle' as const, state: 'done' as const, stateWhy: 'replaced by a newer review (#281)' }
  it('is neither red nor said to be fixed', () => {
    expect(stateLabel(s)).toBe('Replaced by a newer review')
    expect(stateTip(s)).toContain('#281')
    expect(reviewFailed(s)).toBe(false)
    expect(isReviewed(s)).toBe(true)
    expect(stateTone(s)).toBe('done rv-replaced')
  })
})

describe('briefRereviews: a later review of the same points, never of something else', () => {
  const how = '\n\nHOW TO VERIFY. Do all that apply'
  it.each([
    ['Commit 9e48f123, the one re-review after the failed review of 0e475630.', 279, [279]],
    ['This is the one re-review, after #262 returned FAIL.', 262, [262]],
    ["Re-review after fixes for reviewer #271's findings.", 271, [271]],
    ['Every finding of #256 is fixed.', 256, [250, 256]],
    ['Review #256 passed the Tasks-only version. This is the ONE re-review after a FAIL (#251).', 251, [251, 256]]
  ])('yes: %s', (t, failed, earlier) => expect(briefRereviews(t + how, failed, earlier)).toBe(true))
  it.each([
    ['Security review: check the new endpoint for leaks.', 279, [279]],
    ['Security only. The UI was looked at by #279; do not repeat it.', 279, [279]],
    ['The re-review of the screens runs apart; look at the database only.', 279, [279]],
    ["Re-review after fixes for reviewer #271's findings.", 270, [270, 271]],
    ['This is the one re-review.', 270, [270, 271]],
    ['Look at speed.\n\nHOW TO VERIFY. This is the one re-review', 279, [279]]
  ])('no: %s', (t, failed, earlier) => expect(briefRereviews(t.includes('HOW') ? t : t + how, failed, earlier)).toBe(false))
})
