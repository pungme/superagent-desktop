import { describe, expect, it } from 'vitest'
import {
  SILENT_DEFAULT_MS,
  SILENT_MAX_MS,
  SILENT_MIN_MS,
  WAKE_GRACE_MS,
  shouldTell,
  silenceLimit,
  silenceOf,
  silentMessage,
  typicalGap,
  type SuperviseFacts
} from './supervision'
import { isNetworkFailure, networkRetryMs } from './network-failure'
import { describeNotice } from './system-notice'
import { noticeLine } from './quiet-turns'

const MIN = 60_000
const T0 = new Date('2026-12-11T01:53:07+01:00').getTime()

/** #243 at 01:53: a send that reported every ~3 minutes, waiting on its monitor, then silence. */
const send = (over: Partial<SuperviseFacts> = {}): SuperviseFacts => ({
  now: T0,
  closed: false,
  working: false,
  state: 'waiting',
  why: 'the send (group 2 of 3), watched by a monitor',
  needsPerson: false,
  handMarked: false,
  held: false,
  endedAt: T0,
  gaps: [3 * MIN, 2.5 * MIN, 3 * MIN, 3 * MIN, 2.8 * MIN],
  lastFailed: false,
  lastNetwork: false,
  background: 0,
  tracked: true,
  wokeAt: null,
  ...over
})

describe("the silence limit follows the agent's own rhythm", () => {
  it('a send that reports every 3 minutes is late after 12, not after hours', () => {
    expect(typicalGap(send().gaps)).toBe(3 * MIN)
    expect(silenceLimit(send())).toBe(12 * MIN)
  })
  it('never under 10 minutes, never over 45, 20 when nothing is known', () => {
    expect(silenceLimit({ gaps: [30_000, 40_000, 20_000], background: 0 })).toBe(SILENT_MIN_MS)
    expect(silenceLimit({ gaps: [2 * 3_600_000, 90 * MIN, 100 * MIN], background: 0 })).toBe(
      SILENT_MAX_MS
    )
    expect(silenceLimit({ gaps: [], background: 0 })).toBe(SILENT_DEFAULT_MS)
    expect(silenceLimit({ gaps: [5 * MIN], background: 0 })).toBe(SILENT_DEFAULT_MS)
  })
  it('a pause of the person (over 3 h) is not its rhythm', () => {
    expect(typicalGap([4 * 3_600_000, 3 * MIN, 3 * MIN])).toBe(3 * MIN)
  })
  it('a live background task may be quiet a little longer (15 min at least)', () => {
    expect(silenceLimit({ gaps: send().gaps, background: 1 })).toBe(15 * MIN)
  })
})

describe('#243, 2026-12-11: the send died at 01:55 and nobody said a word until 08:45', () => {
  it('says nothing while it is within its rhythm, then the first notice at 12 minutes', () => {
    expect(silenceOf(send({ now: T0 + 5 * MIN }))).toBeNull()
    const s = silenceOf(send({ now: T0 + 13 * MIN }))
    expect(s?.level).toBe(1)
    expect(s?.because).toBe('work is waiting on it')
  })
  it('escalates: 12 min, 24 min, 48 min, then once more every 2 hours, and stops after a day', () => {
    const levels = [13, 25, 49, 49 + 120, 49 + 240, 23 * 60].map(
      (m) => silenceOf(send({ now: T0 + m * MIN }))?.level
    )
    expect(levels).toEqual([1, 2, 3, 4, 5, 3 + Math.floor((23 * 60 - 48) / 120)])
    expect(silenceOf(send({ now: T0 + 25 * 3_600_000 }))).toBeNull()
  })
  it('Main is told once per level, never twice for the same one', () => {
    const a = silenceOf(send({ now: T0 + 13 * MIN }))
    expect(shouldTell(a, 0)).toBe(true)
    expect(shouldTell(a, 1)).toBe(false)
    expect(shouldTell(silenceOf(send({ now: T0 + 25 * MIN })), 1)).toBe(true)
  })
  it("a failed last turn is supervised even when its wait is someone else's", () => {
    const f = send({ why: 'CI', lastFailed: true, now: T0 + 15 * MIN })
    expect(silenceOf(f)?.because).toBe('its last turn failed')
    expect(silenceOf(send({ why: 'CI', now: T0 + 15 * MIN }))).toBeNull()
  })
  it('a network failure says so', () => {
    const s = silenceOf(send({ lastFailed: true, lastNetwork: true, now: T0 + 13 * MIN }))
    expect(s?.network).toBe(true)
    expect(s?.because).toBe('its last turn failed on the network')
  })
})

describe("what is nobody's to chase", () => {
  const late = { now: T0 + 60 * MIN }
  it.each([
    ['working', { working: true }],
    ['closed', { closed: true }],
    ['needs the person', { needsPerson: true }],
    ['hand-marked or stopped', { handMarked: true }],
    ['held for the load', { held: true }],
    ['done', { state: 'done' }],
    ["waiting on the person's answer", { why: 'your answer' }],
    ['no promise or wait about it', { tracked: false }],
    ['no turn ended yet', { endedAt: null }]
  ])('%s', (_n, over) => {
    expect(silenceOf(send({ ...late, ...over } as Partial<SuperviseFacts>))).toBeNull()
  })
  it('after the Mac woke, its monitors get a minute and a half before Main hears', () => {
    expect(silenceOf(send({ ...late, wokeAt: late.now - 30_000 }))).toBeNull()
    expect(
      silenceOf(send({ ...late, wokeAt: late.now - WAKE_GRACE_MS - 1 }))?.level
    ).toBeGreaterThan(0)
  })
})

describe('network failure lines', () => {
  it('knows the CLI line and the codes, ignores a long report that mentions a timeout', () => {
    expect(
      isNetworkFailure(
        "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
      )
    ).toBe(true)
    expect(isNetworkFailure('connect ETIMEDOUT 17.0.0.1:587')).toBe(true)
    expect(isNetworkFailure('Done. The send finished. ' + 'x'.repeat(500) + ' ETIMEDOUT')).toBe(
      false
    )
    expect(isNetworkFailure('All 148 mails were accepted.')).toBe(false)
    expect(isNetworkFailure(undefined)).toBe(false)
  })
  it('retries 2, 4, 8 minutes, then every 10', () => {
    expect([0, 1, 2, 3, 9].map((n) => networkRetryMs(n) / MIN)).toEqual([2, 4, 8, 10, 10])
  })
})

describe('the message Main gets', () => {
  const s = silenceOf(send({ now: T0 + 13 * MIN, lastFailed: true, lastNetwork: true }))!
  const text = silentMessage([
    {
      ticket: 243,
      title: 'Find-yourself photo email',
      silence: s,
      waitsOn: 'the send (group 2 of 3), watched by a monitor',
      last: "API Error: Can't reach the API server",
      retrying: true
    }
  ])
  it('names the agent, the silence, the rhythm, the wait and the retry', () => {
    expect(text).toContain('#243 "Find-yourself photo email": silent for 13 min')
    expect(text).toContain('normally reports about every 3 min')
    expect(text).toContain('Superagent is retrying it every few minutes')
    expect(text).toContain('conductor_inspect_session')
    expect(text).toContain('[quiet]')
  })
  it('reads as a quiet wake-up notice in the chat', () => {
    expect(describeNotice(text.replace('[Superagent] ', '')).kind).toBe('stalled-work')
    expect(noticeLine(text)).toBe('#243 went quiet, let me look…')
  })
})

describe('2026-12-17: an agent that only stopped is chased too ("conductor doesnt do anything")', () => {
  const stopped = (over: Partial<SuperviseFacts> = {}): SuperviseFacts =>
    send({ state: 'idle', why: 'no report', tracked: false, gaps: [], ...over })
  it('Main is told after 10 minutes, then again as the silence grows', () => {
    expect(silenceOf(stopped({ now: T0 + 5 * MIN }))).toBeNull()
    const s = silenceOf(stopped({ now: T0 + 11 * MIN }))
    expect(s?.level).toBe(1)
    expect(s?.because).toBe('it stopped without finishing')
    expect(silenceOf(stopped({ now: T0 + 25 * MIN }))?.level).toBe(2)
  })
  it('Waiting · not finished counts, a real wait does not', () => {
    expect(
      silenceOf(stopped({ state: 'waiting', why: 'not finished', now: T0 + 11 * MIN }))
    ).not.toBeNull()
    expect(silenceOf(stopped({ state: 'waiting', why: 'CI', now: T0 + 60 * MIN }))).toBeNull()
  })
  it('never for one the person stopped, one that needs them or a finished one', () => {
    for (const over of [
      { handMarked: true },
      { needsPerson: true },
      { state: 'done' },
      { closed: true }
    ])
      expect(silenceOf(stopped({ ...over, now: T0 + 60 * MIN }))).toBeNull()
  })
})
