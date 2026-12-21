import { describe, expect, it } from 'vitest'
import { withTurnEndTokens, freshTokens } from './token-sources'
import { finishesByProject, finishes } from './finished-work'

describe('tokens: turn ends no event accounts for', () => {
  it('adds a turn end with no event, never one an event already counted', () => {
    const events = [{ ts: 1000, ws: 'a', n: 500 }]
    const ends = [
      { ts: 2500, ws: 'a', n: 500 }, // the same turn, logged by main
      { ts: 60_000, ws: 'a', n: 700 }, // an agent no window showed
      { ts: 61_000, ws: 'b', n: 500 } // another project: not the event's
    ]
    const all = withTurnEndTokens(events, ends)
    expect(all.reduce((s, r) => s + r.n, 0)).toBe(500 + 700 + 500)
  })
  it('one event covers one turn end only', () => {
    const all = withTurnEndTokens(
      [{ ts: 1000, ws: 'a', n: 5 }],
      [
        { ts: 1000, ws: 'a', n: 5 },
        { ts: 2000, ws: 'a', n: 5 }
      ]
    )
    expect(all).toHaveLength(2)
  })
  it('ignores turn ends without tokens', () => {
    expect(withTurnEndTokens([], [{ ts: 1, ws: 'a', n: 0 }])).toEqual([])
  })
})

describe('finished per project', () => {
  const dayOf = (ts: number): number => Math.floor(ts / 86_400_000)
  const D = 86_400_000
  it('counts the last 7 days, most first', () => {
    const list = finishes(
      [
        { id: '1', state: 'done', stateAt: 10 * D, closedAt: null, lastTurnAt: null, reviewer: false, ws: 'x' },
        { id: '2', state: 'done', stateAt: 9 * D, closedAt: null, lastTurnAt: null, reviewer: false, ws: 'y' },
        { id: '3', state: 'done', stateAt: 10 * D, closedAt: null, lastTurnAt: null, reviewer: false, ws: 'y' },
        { id: '4', state: 'done', stateAt: 2 * D, closedAt: null, lastTurnAt: null, reviewer: false, ws: 'x' }
      ],
      [],
      dayOf
    )
    expect(finishesByProject(list, 10, 7, dayOf)).toEqual([
      { ws: 'y', total: 2 },
      { ws: 'x', total: 1 }
    ])
  })
})

describe('freshTokens', () => {
  it('measures the new share only over turns that record it', () => {
    const rows = [
      { ts: 1000, d: 10, n: 1_000_000, fresh: 40_000 },
      { ts: 2000, d: 9, n: 1_000_000, fresh: 30_000 },
      { ts: 500, d: 1, n: 1_000_000, fresh: 50_000 }
    ]
    const f = freshTokens(rows, 10)
    expect(f.today).toBe(40_000)
    expect(f.week).toBe(70_000)
    expect(f.month).toBe(120_000)
    expect(f.share).toBeCloseTo(0.04)
    expect(f.since).toBe(500)
  })
  it('says nothing when no turn recorded it yet', () => {
    expect(freshTokens([], 10)).toEqual({ today: 0, week: 0, month: 0, share: null, since: null })
  })
})
