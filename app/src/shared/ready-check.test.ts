import { describe, expect, it } from 'vitest'
import {
  READY_BATCH_EVERY_MS,
  READY_FRESH_MS,
  READY_RESEND_MS,
  failedCheckText,
  passOutcome,
  personPart,
  pickReadyBatch,
  readyCheckText,
  readyPlan
} from './ready-check'

describe('personPart: only what truly needs a person', () => {
  it('real reports from the 2026-12-18 backlog are the Conductor’s to check', () => {
    // opencrew #142: "no real credentials" says what it did, not what it needs.
    expect(
      personPart(
        'E2E tests written and passing on three local branches',
        'Everything ran on emulators and simulators only, with no real credentials, and I created no campaigns or tickets. DONE'
      )
    ).toBeNull()
    // opencrew #276: "no API key" is a fact about the demo.
    expect(
      personPart('Switch fix verified', 'I could not get TMDB person photos (no API key, and the site blocks automated access).')
    ).toBeNull()
    // opencrew #298: simulator screenshots of an iPhone 17 are not a real device.
    expect(
      personPart(
        'Fixed diary post menu overlap (712d526), verified via targeted iPhone 17 German real-photo UI check',
        'READY TO CHECK: Review the two updated iPhone 17 screenshots and commit 712d526 before merging to main'
      )?.kind
    ).not.toBe('device')
    // supercut #164: an iPad app step a simulator can do.
    expect(
      personPart('Both curve-panel issues fixed', 'READY TO CHECK: open the iPad app, select a main-lane clip, go to the Speed tab, tap a curve')
    ).toBeNull()
    // supercut #187: confirming a commit before a TestFlight build is a merge go, checked first.
    expect(
      personPart('Main merged into the localisation branch', 'READY TO CHECK: confirm that 3db5cb2 is the commit you want merged into main before the TestFlight build.')?.kind ?? 'check'
    ).not.toBe('device')
  })

  it('a real device, a sign-in, a payment and a go are the person’s', () => {
    expect(personPart('READY TO CHECK: try it on a real iPhone, the camera path')?.kind).toBe('device')
    expect(personPart('install it from TestFlight and scan a QR code')?.kind).toBe('device')
    expect(personPart('needs your App Store Connect sign-in to upload')?.kind).toBe('login')
    expect(personPart('blocked on the API key for Stripe')?.kind).toBe('login')
    expect(personPart('you need to approve the payment for the paid plan')?.kind).toBe('payment')
    expect(personPart('home-tap verified; awaiting your merge go')?.kind).toBe('go')
  })
})

describe('readyPlan', () => {
  it('device, sign-in and payment go to the person at once; a go is checked first', () => {
    expect(readyPlan({ why: 'try it on a real device', reply: '' })).toEqual({
      act: 'person',
      part: { kind: 'device', line: 'Your part: try it on a real device' }
    })
    expect(readyPlan({ why: 'awaiting your merge go', reply: '' })).toEqual({ act: 'check' })
    expect(readyPlan({ why: 'screens in .superagent/home4/, look at them', reply: '' })).toEqual({ act: 'check' })
  })
})

describe('passOutcome', () => {
  it('on main with nothing of the person’s left: Done', () => {
    expect(passOutcome({ unmerged: 0, shipKnown: true, why: 'pushed to main', reply: '' })).toEqual({
      state: 'done',
      why: 'checked by the Conductor'
    })
  })
  it('commits off main: one line with the go to land it', () => {
    expect(
      passOutcome({ unmerged: 3, shipKnown: true, branch: 'feat/x', why: 'pushed, not merged', reply: '' })
    ).toEqual({ state: 'waiting', why: 'Your go to land it: checked, 3 commits off main on feat/x' })
  })
  it('a device check left after passing stays the person’s one line', () => {
    expect(passOutcome({ unmerged: 0, shipKnown: true, why: 'try it on your phone', reply: '' })).toEqual({
      state: 'waiting',
      why: 'Your part: try it on a real device'
    })
  })
})

describe('pickReadyBatch: a few at a time', () => {
  const now = 10 * 3_600_000
  const old = (i: number): { chatId: string; sig: string; endedAt: number } => ({
    chatId: `c${i}`,
    sig: `s${i}`,
    endedAt: now - READY_FRESH_MS - (100 - i) * 60_000
  })
  const forty = Array.from({ length: 40 }, (_, i) => old(i))

  it('takes the 3 oldest of 40, never all', () => {
    expect(pickReadyBatch(forty, new Map(), now)).toEqual(['c0', 'c1', 'c2'])
  })
  it('waits while 3 are in flight, and between batches', () => {
    const sent = new Map(['c0', 'c1', 'c2'].map((c, i) => [c, { sig: `s${i}`, at: now - 60_000 }]))
    expect(pickReadyBatch(forty, sent, now)).toEqual([])
    expect(pickReadyBatch(forty, new Map(), now, { lastBatchAt: now - READY_BATCH_EVERY_MS + 1 })).toEqual([])
  })
  it('fills the room left when some were settled', () => {
    const sent = new Map([['c0', { sig: 's0', at: now - 60_000 }]])
    // c1 and c2 were settled (no longer Ready): only c0 is in flight.
    expect(pickReadyBatch(forty.filter((c) => c.chatId !== 'c1' && c.chatId !== 'c2'), sent, now)).toEqual(['c3', 'c4'])
  })
  it('a settled report is never in flight and never handed over again', () => {
    const sent = new Map([['c0', { sig: 's0', at: now - 60_000, settled: true }]])
    expect(pickReadyBatch(forty.slice(0, 5), sent, now)).toEqual(['c1', 'c2', 'c3'])
    expect(pickReadyBatch(forty.slice(0, 1), new Map([['c0', { sig: 's0', at: now - READY_RESEND_MS - 1, settled: true }]]), now)).toEqual([])
  })
  it('a fresh report is left to the finish report; a new report or a stale send is taken again', () => {
    expect(pickReadyBatch([{ chatId: 'n', sig: 'x', endedAt: now - 60_000 }], new Map(), now)).toEqual([])
    const sent = new Map([['c0', { sig: 'old', at: now - 60_000 }], ['c1', { sig: 's1', at: now - READY_RESEND_MS - 1 }]])
    expect(pickReadyBatch(forty.slice(0, 2), sent, now)).toEqual(['c0', 'c1'])
  })
})

describe('the words', () => {
  it('the batch tells Main to check, record, and never hand the check to the person', () => {
    const t = readyCheckText(
      [{ ticket: 298, title: 'iOS photo editor UI testing', why: 'review the two iPhone 17 screenshots', images: ['/x/a.png'], git: '1 commit off main' }],
      37
    )
    expect(t).toMatch(/^\[Superagent\] Check this agent yourself now/)
    expect(t).toContain('#298 "iOS photo editor UI testing"')
    expect(t).toContain('37 more after these')
    expect(t).toContain('screenshot: /x/a.png')
    expect(t).toContain('conductor_check_result')
    expect(t).toContain('never ask the person to look at something you can look at')
  })
  it('a failed check goes back with what failed', () => {
    const t = failedCheckText('the dark screenshot shows clipped text in the header', 'its 4 screenshots and git')
    expect(t).toContain('does not pass yet: the dark screenshot shows clipped text')
    expect(t).toContain('Do not hand the check to the person.')
  })
})
