import { describe, it, expect } from 'vitest'
import { chipsPast, scrollToShow, fleetCounts, fleetGroups, fleetOrder } from './agent-fleet'
import type { ConductorSession } from '../../../shared/conductor'

const s = (chatId: string, state: ConductorSession['state'], updatedAt = 1): ConductorSession => ({
  chatId,
  title: chatId,
  ticket: null,
  summary: 'It said something.',
  status: state === 'waiting' || state === 'done' || state === 'later' || state === 'ready' ? 'idle' : (state ?? 'idle'),
  state,
  updatedAt
})

describe('the fleet strip reads the honest states', () => {
  it('counts waiting, done and stopped (a stop is not a wait), and never calls a summary Done', () => {
    const all = [
      s('a', 'working'),
      s('b', 'needs-you'),
      s('c', 'waiting'),
      s('d', 'idle'),
      s('e', 'done')
    ]
    expect(fleetCounts(all).map((c) => `${c.n} ${c.word}`)).toEqual([
      '1 working',
      '1 needs you',
      '1 waiting',
      '1 done',
      '1 stopped'
    ])
    expect(fleetOrder(all).map((x) => x.chatId)).toEqual(['b', 'a', 'c', 'e', 'd'])
    // An older Mac sends no state: an idle agent with a summary is Stopped, not Done.
    expect(fleetCounts([{ ...s('f', undefined), status: 'idle' }]).map((c) => c.word)).toEqual([
      'stopped'
    ])
  })
})

describe('the strip groups agents and fits them without scrolling', () => {
  const many = (prefix: string, state: ConductorSession['state'], n: number): ConductorSession[] =>
    Array.from({ length: n }, (_, i) => s(`${prefix}${i}`, state, 100 - i))

  it('groups in the list order and leaves empty states out', () => {
    const g = fleetGroups([
      ...many('d', 'done', 2),
      ...many('n', 'needs-you', 1),
      ...many('w', 'waiting', 3)
    ])
    expect(g.map((x) => `${x.items.length} ${x.word}`)).toEqual([
      '1 needs you',
      '3 waiting',
      '2 done'
    ])
    expect(g.map((x) => x.filter)).toEqual(['needs', 'waiting', 'done'])
  })

  it('counts only the chips really past the edge', () => {
    expect(chipsPast([100, 200, 300], 300)).toBe(0)
    expect(chipsPast([100, 200, 300.4], 300)).toBe(0)
    expect(chipsPast([100, 200, 301, 380], 300)).toBe(2)
    expect(chipsPast([], 300)).toBe(0)
  })

  it('scrolls a chip into view by as little as it takes', () => {
    const view = { left: 0, width: 300, max: 700 }
    // Already in view: stays.
    expect(scrollToShow(view, { left: 40, width: 70 })).toBe(0)
    // Past the right edge: its right edge plus the margin lands on the edge.
    expect(scrollToShow(view, { left: 400, width: 70 })).toBe(194)
    // Before the left edge.
    expect(scrollToShow({ ...view, left: 500 }, { left: 420, width: 70 })).toBe(396)
    // Never past either end.
    expect(scrollToShow(view, { left: 980, width: 70 }, 24)).toBe(700)
    expect(scrollToShow({ ...view, left: 200 }, { left: 0, width: 70 })).toBe(0)
  })
})
