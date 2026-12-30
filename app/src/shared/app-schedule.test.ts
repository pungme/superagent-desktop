import { describe, expect, it } from 'vitest'
import { lastSlot, nextSlot, parseSchedule, scheduleWords } from './app-schedule'

const t = (s: string): number => new Date(s).getTime()
const fri = parseSchedule('fri 15:00')!
const work = parseSchedule('weekdays 08:30')!

describe('when an app works by itself', () => {
  it('reads only what it knows', () => {
    for (const bad of ['', null, 'fri', 'fri 25:00', 'friday 15:00', 'fri 15:00; x', 'every 5 min']) expect(parseSchedule(bad)).toBeNull()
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
  it('says it in words', () => {
    expect(scheduleWords('fri 15:00', 'en-GB')).toBe('Fridays at 15:00')
    expect(scheduleWords('weekdays 08:30', 'en-GB')).toBe('Workdays at 8:30')
    expect(scheduleWords('daily 08:30', 'en-US')).toMatch(/^Every day at 8:30\sAM$/)
  })
})
