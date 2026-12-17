import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  allOutText,
  bestAccount,
  liveRoom,
  setAccountOrderPolicy,
  earliestReset,
  exhaustedUntil,
  poolExhaustedUntil,
  formatReset,
  headroom,
  limitWindowFrom,
  resetFromText,
  switchedText,
  switchNote,
  limitCarryOn,
  LIMIT_CARRY_ON,
  type Pickable,
  type UsageLike
} from './account-limits'

// 2026-11-29 18:20 in Berlin (UTC+1): when the limits of the bug report were hit.
const NOW = Date.UTC(2026, 10, 29, 17, 20)
const berlin = (at: number): string =>
  new Date(at).toLocaleString('en-GB', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })

describe('the reset time in the CLI limit message', () => {
  it('weekly, with a date and a zone', () => {
    const at = resetFromText(
      "You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)",
      NOW
    )
    expect(at).toBe(Date.UTC(2026, 10, 30, 20, 0))
    expect(berlin(at!)).toBe('30 Nov, 21:00')
  })

  it('5-hour, a time today with minutes', () => {
    const at = resetFromText("You've hit your 5-hour limit · resets 9:20pm (Europe/Berlin)", NOW)
    expect(at).toBe(Date.UTC(2026, 10, 29, 20, 20))
  })

  it('a time already past today is tomorrow', () => {
    const at = resetFromText("You've hit your 5-hour limit · resets 9am (Europe/Berlin)", NOW)
    expect(berlin(at!)).toBe('30 Nov, 09:00')
  })

  it('another zone', () => {
    const at = resetFromText(
      "You've hit your weekly limit · resets Dec 1 at 4:30am (America/New_York)",
      NOW
    )
    expect(at).toBe(Date.UTC(2026, 11, 1, 9, 30))
  })

  it('no zone: the Mac’s own (given here)', () => {
    const at = resetFromText("You've hit your limit · resets 3pm", NOW, 'Europe/Berlin')
    expect(berlin(at!)).toBe('30 Nov, 15:00')
  })

  it('across the new year', () => {
    const dec = Date.UTC(2026, 11, 30, 12)
    const at = resetFromText('resets Jan 2 at 9pm (Europe/Berlin)', dec)
    expect(new Date(at!).getUTCFullYear()).toBe(2027)
  })

  it('across a daylight-saving change (Berlin, 29 March 2027)', () => {
    const before = Date.UTC(2027, 2, 27, 12)
    const at = resetFromText('resets Mar 29 at 9am (Europe/Berlin)', before)
    expect(at).toBe(Date.UTC(2027, 2, 29, 7, 0)) // UTC+2 by then
  })

  it('no time in the words, or a bad zone', () => {
    expect(resetFromText("You've hit your usage limit", NOW)).toBeNull()
    expect(resetFromText('resets 15', NOW)).toBeNull()
    expect(resetFromText('resets 9pm (Mars/Olympus)', NOW, 'Europe/Berlin')).not.toBeNull()
  })

  it('names the window', () => {
    expect(limitWindowFrom("You've hit your weekly limit · resets…")).toBe('weekly limit')
    expect(limitWindowFrom("You've hit your 5-hour limit · resets…")).toBe('5-hour limit')
    expect(limitWindowFrom("You've hit your 7 day limit")).toBe('7-day limit')
    expect(limitWindowFrom("You've hit your limit")).toBeNull()
  })
})

const acct = (id: string, over: Partial<Pickable> = {}): Pickable => ({
  id,
  limitedUntil: null,
  needsAuth: null,
  usage: null,
  isDefault: false,
  ...over
})
const used = (
  percent: number,
  resetsAt: number | null = NOW + 3_600_000,
  label = 'Weekly'
): UsageLike => ({
  windows: [{ label, percent, resetsAt }],
  at: NOW
})

describe('where a chat goes (manual order)', () => {
  beforeEach(() => setAccountOrderPolicy('manual'))
  afterEach(() => setAccountOrderPolicy('smart'))

  it('the preferred account while it has room', () => {
    const list = [
      acct('a', { usage: used(10) }),
      acct('pref', { isDefault: true, usage: used(80) })
    ]
    expect(bestAccount(list)?.id).toBe('pref')
  })

  it('else the one with the most headroom — campaigns@ on 2026-11-29', () => {
    const list = [
      acct('login', { isDefault: true, limitedUntil: NOW + 1, usage: used(100) }),
      acct('admin@', { limitedUntil: NOW + 1, usage: used(100) }),
      acct('pung@', { usage: used(100) }), // full, but no chat has hit it yet: still skipped below
      acct('wepush-team', { usage: used(76) }),
      acct('campaigns@', { usage: used(4) })
    ]
    expect(bestAccount(list)?.id).toBe('campaigns@')
  })

  it('ties keep the list’s order; unknown room counts as half', () => {
    expect(bestAccount([acct('a', { usage: used(20) }), acct('b', { usage: used(20) })])?.id).toBe(
      'a'
    )
    expect(bestAccount([acct('unknown'), acct('known', { usage: used(30) })])?.id).toBe('known')
    expect(bestAccount([acct('unknown'), acct('known', { usage: used(70) })])?.id).toBe('unknown')
  })

  it('skips the account being left, signed-out ones and limited ones; null when none', () => {
    const list = [
      acct('a', { limitedUntil: NOW + 5 }),
      acct('b', { needsAuth: 'run claude login' }),
      acct('c')
    ]
    expect(bestAccount(list, 'c')).toBeNull()
    expect(bestAccount(list)?.id).toBe('c')
  })

  it('a nearly full preferred account gives way to one with clearly more room', () => {
    // 2026-11-30: pung@ at 97% of its 5-hour window, campaigns@ at 29% of its week.
    const list = [
      acct('pung@', { isDefault: true, usage: used(97) }),
      acct('campaigns@', { usage: used(29) })
    ]
    expect(bestAccount(list)?.id).toBe('campaigns@')
    // Not clearly better: the person's preferred account stays.
    expect(
      bestAccount([
        acct('pref', { isDefault: true, usage: used(97) }),
        acct('b', { usage: used(85) })
      ])?.id
    ).toBe('pref')
    // Room enough: the preferred account stays even when another is emptier.
    expect(
      bestAccount([
        acct('pref', { isDefault: true, usage: used(90) }),
        acct('b', { usage: used(0) })
      ])?.id
    ).toBe('pref')
  })

  it('never goes back to the account that just ran out (no loop between two)', () => {
    const list = [acct('a', { limitedUntil: NOW + 5 }), acct('b', { limitedUntil: NOW + 9 })]
    // a ran out and b too: nowhere to go, wait for the earliest reset.
    expect(bestAccount(list, 'b')).toBeNull()
    expect(earliestReset(list)).toBe(NOW + 5)
  })

  it('earliest reset of the limited ones', () => {
    expect(
      earliestReset([acct('a', { limitedUntil: 30 }), acct('b', { limitedUntil: 20 }), acct('c')])
    ).toBe(20)
    expect(earliestReset([acct('c')])).toBeNull()
  })
})

describe('what the usage numbers say', () => {
  it('a full window of the account’s own until its reset; a model’s own does not count', () => {
    const until = NOW + 3_600_000
    expect(exhaustedUntil(used(100, until), NOW)).toBe(until)
    expect(exhaustedUntil(used(99, until), NOW)).toBeNull()
    expect(exhaustedUntil(used(100, NOW - 1), NOW)).toBeNull()
    expect(
      exhaustedUntil(
        {
          windows: [{ label: 'Weekly Fable', model: 'fable', percent: 100, resetsAt: until }],
          at: NOW
        },
        NOW
      )
    ).toBeNull()
    // Out on both: until the later one.
    expect(
      exhaustedUntil(
        {
          windows: [
            { label: '5-hour', percent: 100, resetsAt: NOW + 10 },
            { label: 'Weekly', percent: 100, resetsAt: NOW + 20 }
          ],
          at: NOW
        },
        NOW
      )
    ).toBe(NOW + 20)
  })

  it('pooled accounts (Antigravity) stay usable while any pool has quota left', () => {
    const geminiReset = NOW + 3_600_000
    const threePReset = NOW + 7_200_000
    const onePoolOut = {
      windows: [
        { label: 'Gemini 5h', pool: 'gemini', percent: 100, resetsAt: geminiReset },
        { label: 'Gemini weekly', pool: 'gemini', percent: 60, resetsAt: NOW + 86_400_000 },
        { label: 'Claude/GPT 5h', pool: '3p', percent: 0, resetsAt: null },
        { label: 'Claude/GPT weekly', pool: '3p', percent: 10, resetsAt: null }
      ],
      at: NOW
    }
    // Gemini pool is exhausted, but 3p still has 90% left -> account is NOT exhausted.
    expect(poolExhaustedUntil(onePoolOut, 'gemini', NOW)).toBe(geminiReset)
    expect(poolExhaustedUntil(onePoolOut, '3p', NOW)).toBeNull()
    expect(exhaustedUntil(onePoolOut, NOW)).toBeNull()
    expect(headroom(onePoolOut)).toBe(90)
    expect(liveRoom(onePoolOut, NOW)?.room).toBe(90)

    // Both pools exhausted -> account IS exhausted until the SOONEST pool resets.
    const allPoolsOut = {
      windows: [
        { label: 'Gemini 5h', pool: 'gemini', percent: 100, resetsAt: geminiReset },
        { label: 'Claude/GPT 5h', pool: '3p', percent: 100, resetsAt: threePReset }
      ],
      at: NOW
    }
    expect(exhaustedUntil(allPoolsOut, NOW)).toBe(geminiReset)
    expect(headroom(allPoolsOut)).toBe(0)
    expect(liveRoom(allPoolsOut, NOW)?.room).toBe(0)
  })

  it('headroom is what the fullest window leaves', () => {
    expect(headroom(null)).toBe(50)
    expect(
      headroom({
        windows: [
          { label: '5-hour', percent: 30, resetsAt: null },
          { label: 'Weekly', percent: 76, resetsAt: null }
        ],
        at: NOW
      })
    ).toBe(24)
  })
})

describe('what the chat says', () => {
  it('the switch, in one quiet line', () => {
    const until = Date.UTC(2026, 10, 30, 20, 0)
    expect(switchedText('campaigns@', 'admin@', 'weekly limit', until, NOW, 'Europe/Berlin')).toBe(
      'Switched to campaigns@ (admin@ hit its weekly limit until Nov 30, 9pm)'
    )
    expect(
      switchedText(
        'campaigns@',
        'wepush-team',
        '5-hour limit',
        Date.UTC(2026, 10, 29, 20, 20),
        NOW,
        'Europe/Berlin'
      )
    ).toBe('Switched to campaigns@ (wepush-team hit its 5-hour limit until 9:20pm)')
    expect(switchedText('b', 'a', null, null, NOW)).toBe('Switched to b (a hit its limit)')
  })

  it('a chat pinned by hand still moves, and the note says so', () => {
    expect(
      switchNote({ to: 'campaigns@', from: 'pung@', window: '5-hour limit', until: null }, NOW)
    ).toBe('Switched to campaigns@ (pung@ hit its 5-hour limit)')
    expect(switchNote({ to: 'campaigns@', from: 'pung@', pinned: true }, NOW)).toBe(
      'Switched to campaigns@ (pung@ hit its limit). This chat was set to pung@; it moves back when you pick it again.'
    )
  })

  it('every account out', () => {
    expect(allOutText(Date.UTC(2026, 10, 29, 20, 20), NOW, 'Europe/Berlin')).toContain('at 9:20pm')
    expect(formatReset(Date.UTC(2026, 10, 30, 20, 0), NOW, 'Europe/Berlin')).toBe('Nov 30, 9pm')
  })
})

describe('carrying on after a limit', () => {
  const brief = { text: 'Design task: rewrite the sidebar rows…', images: [] }

  it('the same conversation gets a short carry-on, never the whole brief again (#181-#183)', () => {
    const c = limitCarryOn(brief, true)
    expect(c).toEqual({ text: LIMIT_CARRY_ON, images: [], quiet: true })
    expect(c?.text).not.toContain('Design task')
    expect(c?.text).toMatch(/where you stopped/)
    expect(c?.text).toMatch(/do not start the task over/i)
  })

  it('a message that came in mid-turn rides along, in case it was not read before the cut', () => {
    const c = limitCarryOn(
      { text: 'More evidence: the pill is cut', images: [], midTurn: true },
      true
    )
    expect(c?.quiet).toBe(true)
    expect(c?.text.startsWith(LIMIT_CARRY_ON)).toBe(true)
    expect(c?.text).toContain('More evidence: the pill is cut')
  })

  it('a fresh conversation (another agent, nothing to resume) gets the message itself', () => {
    expect(limitCarryOn(brief, false)).toEqual({ ...brief, quiet: false })
    expect(limitCarryOn(undefined, false)).toBeNull()
    // Nothing remembered but the conversation resumes: still told to carry on.
    expect(limitCarryOn(undefined, true)?.text).toBe(LIMIT_CARRY_ON)
  })
})

describe('smart order: the account nearest its reset first while it has plenty left', () => {
  const H = 3_600_000
  const smart = (list: Pickable[]): string | undefined =>
    bestAccount(list, undefined, 'smart', NOW)?.id
  const u = (percent: number, inMs: number | null): UsageLike =>
    used(percent, inMs === null ? null : NOW + inMs, '5-hour')

  it('is the default', () => {
    setAccountOrderPolicy('smart')
    const list = [acct('far', { usage: u(10, 4 * H) }), acct('soon', { usage: u(50, 1 * H) })]
    expect(bestAccount(list, undefined, undefined, NOW)?.id).toBe('soon')
  })

  it('takes the soonest reset among accounts with plenty left', () => {
    const list = [
      acct('far', { isDefault: true, usage: u(5, 4 * H) }),
      acct('later', { usage: u(40, 1.5 * H) }),
      acct('soon', { usage: u(60, 0.5 * H) })
    ]
    expect(smart(list)).toBe('soon')
  })

  it('does not chase a reset when too little is left', () => {
    const list = [acct('far', { usage: u(10, 4 * H) }), acct('soon', { usage: u(85, 0.5 * H) })]
    expect(smart(list)).toBe('far')
  })

  it('falls back to the most room when none is near its reset, ties in list order', () => {
    const list = [acct('a', { usage: u(60, 4 * H) }), acct('b', { usage: u(20, 4.5 * H) })]
    expect(smart(list)).toBe('b')
    expect(smart([acct('x', { usage: u(30, 4 * H) }), acct('y', { usage: u(30, 4 * H) })])).toBe(
      'x'
    )
  })

  it('never picks an account that is out or signed out, however near its reset', () => {
    const list = [
      acct('out', { limitedUntil: NOW + H, usage: u(0, 0.1 * H) }),
      acct('auth', { needsAuth: 'sign in', usage: u(0, 0.1 * H) }),
      acct('ok', { usage: u(50, 4 * H) })
    ]
    expect(smart(list)).toBe('ok')
    expect(smart(list.slice(0, 2))).toBeUndefined()
  })

  it('counts the tightest window and treats an already-reset window as empty', () => {
    const tight: UsageLike = {
      windows: [
        { label: '5-hour', percent: 10, resetsAt: NOW + H },
        { label: 'Weekly', percent: 90, resetsAt: NOW + 50 * H }
      ],
      at: NOW
    }
    expect(liveRoom(tight, NOW)?.room).toBe(10)
    expect(smart([acct('a', { usage: u(50, 4 * H) }), acct('b', { usage: tight })])).toBe('a')
    expect(liveRoom(u(99, -H), NOW)).toEqual({ room: 100, resetsAt: null })
  })
})
