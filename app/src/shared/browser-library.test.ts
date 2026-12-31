import { describe, expect, it } from 'vitest'
import { byDay, clearSince, dayEnd, dayLabel, dayStart, savedAddress } from './browser-library'

const at = (day: number, h: number, m = 0): number => new Date(2026, 11, day, h, m).getTime()

describe('what may be saved', () => {
  it('drops the user name and password an address can carry', () => {
    expect(savedAddress('https://rosa:secret@garden.test/beds?x=1#top')).toBe('https://garden.test/beds?x=1#top')
    expect(savedAddress('http://rosa@garden.test')).toBe('http://garden.test/')
  })
  it('keeps an @ that is part of the page', () => {
    expect(savedAddress('https://garden.test/@rosa')).toBe('https://garden.test/@rosa')
  })
  it('saves web pages only', () => {
    for (const u of ['file:///a.pdf', 'data:text/html,x', 'javascript:alert(1)', 'about:blank', '', 'x', null, 5, 'https://a.test/' + 'x'.repeat(5000)])
      expect(savedAddress(u)).toBeNull()
  })
})

describe('days', () => {
  it('shows a page once a day, at its last time', () => {
    const v = (id: number, url: string, t: number): { id: number; url: string; title: string; at: number } => ({ id, url, title: '', at: t })
    const days = byDay([v(5, 'a', at(3, 10)), v(4, 'b', at(3, 9)), v(3, 'a', at(3, 8)), v(2, 'a', at(2, 23, 59)), v(1, 'b', at(2, 0))])
    expect(days.map((d) => [new Date(d.day).getDate(), d.rows.map((r) => r.id)])).toEqual([[3, [5, 4]], [2, [2, 1]]])
  })
  it('names today and yesterday, and the year only when it is another one', () => {
    const now = at(3, 15)
    expect(dayLabel(dayStart(now), now, 'en-GB')).toMatch(/^Today, Thursday/)
    expect(dayLabel(dayStart(at(2, 1)), now, 'en-GB')).toMatch(/^Yesterday, /)
    expect(dayLabel(dayStart(at(1, 1)), now, 'en-GB')).not.toMatch(/2026|day,.*day/)
    expect(dayLabel(dayStart(new Date(2025, 11, 31).getTime()), now, 'en-GB')).toMatch(/2025/)
  })
  it('ends a day at the next midnight', () => {
    expect(dayEnd(at(3, 15))).toBe(at(4, 0))
  })
  it('knows the ranges', () => {
    const now = at(3, 15)
    expect(clearSince('hour', now)).toBe(at(3, 14))
    expect(clearSince('today', now)).toBe(at(3, 0))
    expect(clearSince('all', now)).toBe(0)
  })
})
