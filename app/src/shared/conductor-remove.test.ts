import { describe, it, expect } from 'vitest'
import { endedTitle, parseFormerMains, removeWords } from './conductor-remove'

describe('remove Conductor words', () => {
  it('names the project, what stops and what stays, and the agents that keep working', () => {
    const w = removeWords({
      name: 'wepush',
      agents: 17,
      running: [
        { chatId: 'a', title: 'Fix header', ref: 'WD-299' },
        { chatId: 'b', title: 'Tests', ref: '#142' }
      ]
    })
    expect(w.title).toBe('Remove the Conductor from wepush?')
    expect(w.stops.join(' ')).toMatch(/Conductor chat stops/)
    expect(w.stays[0]).toBe('wepush and all its chats stay.')
    expect(w.stays[1]).toMatch(/Its 17 agents become ordinary chats/)
    expect(w.stays[1]).toMatch(/worktrees and branches/)
    expect(w.runningHead).toBe('2 agents are working and will keep going:')
    expect(w.done).toBe('Removed the Conductor from wepush')
  })
  it('one agent, none running, no agents', () => {
    expect(removeWords({ name: 'x', agents: 1, running: [] }).stays[1]).toMatch(
      /^Its 1 agent becomes/
    )
    expect(removeWords({ name: 'x', agents: 1, running: [] }).runningHead).toBeNull()
    expect(
      removeWords({ name: 'x', agents: 0, running: [{ chatId: 'a', title: 't', ref: '#1' }] })
        .runningHead
    ).toBe('1 agent is working and will keep going:')
    expect(removeWords({ name: '  ', agents: 0, running: [] }).title).toBe(
      'Remove the Conductor from this project?'
    )
    expect(removeWords({ name: 'x', agents: 0, running: [] }).stays[1]).toMatch(
      /Nothing is deleted/
    )
  })
  it('dates the old Main', () => {
    expect(endedTitle(new Date(2026, 11, 1))).toBe('Earlier Conductor (Dec 1)')
  })
  it('reads the former-Mains record defensively', () => {
    expect(parseFormerMains(undefined)).toEqual({})
    expect(parseFormerMains('nope')).toEqual({})
    expect(parseFormerMains('[1]')).toEqual({})
    expect(parseFormerMains('{"w1":["a",2,"b"],"w2":"x"}')).toEqual({ w1: ['a', 'b'] })
  })
})
