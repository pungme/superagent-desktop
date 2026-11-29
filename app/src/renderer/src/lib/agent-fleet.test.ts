import { describe, it, expect } from 'vitest'
import { fleetCounts, fleetOrder } from './agent-fleet'
import type { ConductorSession } from '../../../shared/conductor'

const s = (chatId: string, state: ConductorSession['state'], updatedAt = 1): ConductorSession => ({
  chatId,
  title: chatId,
  ticket: null,
  summary: 'It said something.',
  status: state === 'waiting' || state === 'done' ? 'idle' : (state ?? 'idle'),
  state,
  updatedAt
})

describe('the fleet strip reads the honest states', () => {
  it('counts waiting and done apart from idle, and never calls a summary Done', () => {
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
      '1 idle',
      '1 done'
    ])
    expect(fleetOrder(all).map((x) => x.chatId)).toEqual(['b', 'a', 'c', 'd', 'e'])
    // An older Mac sends no state: an idle agent with a summary is Idle, not Done.
    expect(fleetCounts([{ ...s('f', undefined), status: 'idle' }]).map((c) => c.word)).toEqual([
      'idle'
    ])
  })
})
