import { describe, expect, it } from 'vitest'
import { extraStats, fmtSpan, weeklySummary, type StatRow } from './stats-extra'

const M = 60_000
const r = (id: string, ts: number, k: StatRow['k'], more: Partial<StatRow> = {}): StatRow => ({
  id,
  ws: 'w',
  ts,
  k,
  ...more
})

describe('You were needed', () => {
  it('waits until the next message of the person, not a notice', () => {
    const s = extraStats(
      [r('a', 0, 'ask'), r('a', 5 * M, 'notice'), r('a', 20 * M, 'person'), r('a', 30 * M, 'ask')],
      0,
      new Set(),
      []
    )
    expect(s.needed.count).toBe(2)
    expect(s.needed.answered).toBe(1)
    expect(s.needed.medianWaitMs).toBe(20 * M)
    expect(s.needed.within15).toBe(0)
  })
  it('counts answered permissions, not expired ones, and skips Main asks', () => {
    const s = extraStats(
      [
        r('m', 0, 'ask'),
        r('a', 0, 'approval', { ref: 'g1' }),
        r('a', 2 * M, 'approval_end', { ref: 'g1', outcome: 'approved' }),
        r('a', 3 * M, 'approval', { ref: 'g2' }),
        r('a', 4 * M, 'approval_end', { ref: 'g2', outcome: 'expired' })
      ],
      0,
      new Set(['m']),
      []
    )
    expect(s.needed.count).toBe(1)
    expect(s.needed.within15).toBe(100)
  })
  it('an ask before the window is not counted; a second ask leaves the first unanswered', () => {
    const s = extraStats(
      [r('a', 1, 'ask'), r('a', 100, 'ask'), r('a', 200, 'ask'), r('a', 300, 'person')],
      50,
      new Set(),
      []
    )
    expect(s.needed.count).toBe(2)
    expect(s.needed.answered).toBe(1)
  })
})

describe('Agent time', () => {
  it('adds the time from a message to the turn end, cut at 3 hours', () => {
    const H = 60 * M
    const s = extraStats(
      [
        r('a', 0, 'person'),
        r('a', 30 * M, 'turn_end', { tokens: 100 }),
        r('a', 10 * H, 'person'),
        r('a', 20 * H, 'turn_end', { tokens: 50 })
      ],
      0,
      new Set(),
      []
    )
    expect(s.agentTime.hours).toBeCloseTo(0.5 + 3, 5)
  })
  it('time and turns to Done run from the last message before the finish', () => {
    const s = extraStats(
      [
        r('a', 0, 'person'),
        r('a', 10 * M, 'turn_end', { tokens: 1000 }),
        r('a', 60 * M, 'person'),
        r('a', 70 * M, 'turn_end', { tokens: 3000 }),
        r('a', 80 * M, 'turn_end', { tokens: 2000 })
      ],
      0,
      new Set(),
      [{ kind: 'agent', at: 80 * M, id: 'a', ws: 'w' }]
    )
    expect(s.agentTime.medianToDoneMs).toBe(20 * M)
    expect(s.perFinished.medianTurns).toBe(2)
    expect(s.perFinished.tokensPer).toBe(6000)
  })
})

describe('words', () => {
  it('spans', () => {
    expect(fmtSpan(38 * M)).toBe('38 min')
    expect(fmtSpan(130 * M)).toBe('2 h 10 min')
    expect(fmtSpan(26 * 60 * M)).toBe('1 d 2 h')
  })
  it('the weekly sentence leaves out what it does not know', () => {
    expect(
      weeklySummary({ finishedWeek: 55, finishedPrevWeek: 40, topProject: { name: 'supercut', n: 25 }, asks: 9, within15: 70, answered: 8, busiestDay: 'Tuesday' })
    ).toBe('55 finished in 7 days, up 38% on the week before. supercut led with 25. You were asked 9 times, and 70% of the answers came within 15 minutes. Busiest day: Tuesday.')
    expect(weeklySummary({ finishedWeek: 0, finishedPrevWeek: 0, topProject: null, asks: 0, within15: 0, answered: 0, busiestDay: null })).toBe('')
  })
})
