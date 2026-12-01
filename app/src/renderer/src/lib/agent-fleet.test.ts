import { describe, it, expect } from 'vitest'
import { fitFleet, fleetCounts, fleetGroups, fleetOrder } from './agent-fleet'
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
  it('counts waiting (stopped short included) and done, and never calls a summary Done', () => {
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
      '2 waiting',
      '1 done'
    ])
    expect(fleetOrder(all).map((x) => x.chatId)).toEqual(['b', 'a', 'c', 'd', 'e'])
    // An older Mac sends no state: an idle agent with a summary is Waiting, not Done.
    expect(fleetCounts([{ ...s('f', undefined), status: 'idle' }]).map((c) => c.word)).toEqual([
      'waiting'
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

  it('shows everything when it fits', () => {
    const g = fleetGroups([...many('n', 'needs-you', 2), ...many('w', 'waiting', 3)])
    const fit = fitFleet(g, 'w1', 10 * 29, 29, 31)
    expect(fit.map((f) => f.hidden)).toEqual([0, 0])
    expect(fit[1].shown).toEqual(['w0', 'w1', 'w2'])
  })

  it('cuts later groups first, ends a cut group with +N, and always keeps the open agent', () => {
    const g = fleetGroups([
      ...many('n', 'needs-you', 3),
      ...many('k', 'working', 1),
      ...many('w', 'waiting', 20),
      ...many('d', 'done', 4)
    ])
    // Room for 8 tiles; the open agent is the last waiting one.
    const fit = fitFleet(g, 'w19', 8 * 29, 29, 31)
    expect(fit[0]).toEqual({ shown: ['n0', 'n1', 'n2'], hidden: 0 })
    expect(fit[1]).toEqual({ shown: ['k0'], hidden: 0 })
    expect(fit[2].shown).toContain('w19')
    expect(fit[2].hidden).toBe(20 - fit[2].shown.length)
    expect(fit[2].hidden).toBeGreaterThan(0)
    // Done got no room: its label alone stands for it.
    expect(fit[3]).toEqual({ shown: [], hidden: 4 })
    // Never more than the room: tiles plus the one "+N".
    const used = fit.reduce(
      (n, f) => n + f.shown.length * 29 + (f.hidden && f.shown.length ? 31 : 0),
      0
    )
    expect(used).toBeLessThanOrEqual(8 * 29)
  })

  it('keeps the open agent while one tile fits, and never overflows when none does', () => {
    const g = fleetGroups(many('w', 'waiting', 5))
    expect(fitFleet(g, 'w3', 30, 29, 31)[0]).toEqual({ shown: ['w3'], hidden: 4 })
    expect(fitFleet(g, 'w3', 10, 29, 31)[0]).toEqual({ shown: [], hidden: 5 })
  })
})
