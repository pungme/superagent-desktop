import { describe, expect, it } from 'vitest'
import { lastSlot, nextSlot, nth, parseSchedule, scheduleWords } from './app-schedule'

const t = (s: string): number => new Date(s).getTime()
const fri = parseSchedule('fri 15:00')!
const work = parseSchedule('weekdays 08:30')!

describe('when an app works by itself', () => {
  it('reads only what it knows', () => {
    for (const bad of ['', null, 'fri', 'fri 25:00', 'friday 15:00', 'fri 15:00; x', 'every 5 min', 'month-0 08:00', 'month-29 08:00', 'month 1 08:00']) expect(parseSchedule(bad)).toBeNull()
  })
  it('the next one is after now, on the right day', () => {
    expect(nextSlot(fri, t('2026-12-30T10:00'))).toBe(t('2027-01-01T15:00'))
    expect(nextSlot(fri, t('2027-01-01T14:59'))).toBe(t('2027-01-01T15:00'))
    expect(nextSlot(fri, t('2027-01-01T15:00'))).toBe(t('2027-01-08T15:00'))
    expect(nextSlot(work, t('2027-01-01T09:00'))).toBe(t('2027-01-04T08:30'))
  })
  it('a late run is for the time that was missed', () => {
    expect(lastSlot(fri, t('2027-01-04T09:00'))).toBe(t('2027-01-01T15:00'))
    expect(lastSlot(work, t('2027-01-03T12:00'))).toBe(t('2027-01-01T08:30'))
  })
  it('stays at the same hour of the clock over a year, summer time or not', () => {
    let n = t('2026-01-01T00:00')
    for (let i = 0; i < 52; i++) {
      n = nextSlot(fri, n)
      const d = new Date(n)
      expect([d.getDay(), d.getHours(), d.getMinutes()]).toEqual([5, 15, 0])
    }
  })
  it('a day of the month: the next one, the missed one, over the year’s end and a short February', () => {
    const first = parseSchedule('month-1 08:00')!
    const late = parseSchedule('month-28 08:00')!
    expect(nextSlot(first, t('2026-12-30T10:00'))).toBe(t('2027-01-01T08:00'))
    expect(nextSlot(first, t('2027-01-01T08:00'))).toBe(t('2027-02-01T08:00'))
    expect(lastSlot(first, t('2027-01-31T10:00'))).toBe(t('2027-01-01T08:00'))
    expect(nextSlot(late, t('2027-01-28T09:00'))).toBe(t('2027-02-28T08:00'))
    expect(scheduleWords('month-1 08:00', 'en-GB')).toBe('The 1st of every month at 8:00')
    expect([2, 3, 11, 12, 13, 21, 22, 23, 28].map(nth).join()).toBe('2nd,3rd,11th,12th,13th,21st,22nd,23rd,28th')
  })
  it('says it in words', () => {
    expect(scheduleWords('fri 15:00', 'en-GB')).toBe('Fridays at 15:00')
    expect(scheduleWords('weekdays 08:30', 'en-GB')).toBe('Workdays at 8:30')
    expect(scheduleWords('daily 08:30', 'en-US')).toMatch(/^Every day at 8:30\sAM$/)
  })
})
