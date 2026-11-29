import { describe, it, expect } from 'vitest'
import {
  allOutText,
  bestAccount,
  earliestReset,
  exhaustedUntil,
  formatReset,
  headroom,
  limitWindowFrom,
  resetFromText,
  switchedText,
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
    const at = resetFromText("You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)", NOW)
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
const used = (percent: number, resetsAt: number | null = NOW + 3_600_000, label = 'Weekly'): UsageLike => ({
  windows: [{ label, percent, resetsAt }],
  at: NOW
})

describe('where a chat goes', () => {
  it('the preferred account while it has room', () => {
    const list = [acct('a', { usage: used(10) }), acct('pref', { isDefault: true, usage: used(80) })]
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
    expect(bestAccount([acct('a', { usage: used(20) }), acct('b', { usage: used(20) })])?.id).toBe('a')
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

  it('earliest reset of the limited ones', () => {
    expect(earliestReset([acct('a', { limitedUntil: 30 }), acct('b', { limitedUntil: 20 }), acct('c')])).toBe(20)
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
        { windows: [{ label: 'Weekly Fable', model: 'fable', percent: 100, resetsAt: until }], at: NOW },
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
      switchedText('campaigns@', 'wepush-team', '5-hour limit', Date.UTC(2026, 10, 29, 20, 20), NOW, 'Europe/Berlin')
    ).toBe('Switched to campaigns@ (wepush-team hit its 5-hour limit until 9:20pm)')
    expect(switchedText('b', 'a', null, null, NOW)).toBe('Switched to b (a ran out of allowance)')
  })

  it('every account out', () => {
    expect(allOutText(Date.UTC(2026, 10, 29, 20, 20), NOW, 'Europe/Berlin')).toContain('at 9:20pm')
    expect(formatReset(Date.UTC(2026, 10, 30, 20, 0), NOW, 'Europe/Berlin')).toBe('Nov 30, 9pm')
  })
})
