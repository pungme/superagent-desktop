import { describe, expect, it } from 'vitest'
import { LIGHT_CHECKS_BRIEF, WORKING_RULES_PROMPT, capacityDecision, capacityReceipt, hasRoom } from './conductor-capacity'
import { nextFromQueue } from './conductor-load'
import { conductorPrompt } from './conductor'

describe('capacity', () => {
  it('starts below the ceiling (12 by default) and holds at it; 4 working is no reason to wait', () => {
    expect(capacityDecision({ active: 4 })).toBe('start')
    expect(capacityDecision({ active: 11 })).toBe('start')
    expect(capacityDecision({ active: 12 })).toBe('queue')
    expect(capacityDecision({ active: 20, now: true })).toBe('start')
    expect(capacityDecision({ active: 20, ceiling: null })).toBe('start')
    expect(capacityDecision({ active: 5, ceiling: 5 })).toBe('queue')
    expect(hasRoom(4)).toBe(true)
    expect(hasRoom(12)).toBe(false)
    expect(hasRoom(40, null)).toBe(true)
  })
  it('a held spawn starts when there is room again, or after the longest wait', () => {
    const base = { queue: [{ since: 0 }], sample: { load1: 0, cores: 18 }, holdBack: true, lastStartAt: 0, now: 100_000 }
    expect(nextFromQueue({ ...base, room: false })).toBeNull()
    expect(nextFromQueue({ ...base, room: true })).toEqual({ since: 0 })
    // Room is the cap: 20 min (the load's longest wait) is not enough, 45 is.
    expect(nextFromQueue({ ...base, room: false, now: 21 * 60_000 })).toBeNull()
    expect(nextFromQueue({ ...base, room: false, now: 45 * 60_000 })).toEqual({ since: 0 })
    expect(nextFromQueue(base)).toEqual({ since: 0 })
  })
  it('the receipt states the real reason and points at warm agents', () => {
    const r = capacityReceipt('#9', 'Mac busy: load 23 on 18 cores', ['#3 iOS', '#5 desktop'])
    expect(r).toContain('#3 iOS')
    expect(r.startsWith('Queued: Mac busy: load 23 on 18 cores.')).toBe(true)
    expect(r).toContain('when the load drops')
    expect(r).not.toMatch(/already working|the most is 4/)
    expect(capacityReceipt('#9', '12 agents are working, the most at once is 12', [], 'ceiling')).toContain('when one finishes')
  })
  it('no prompt or receipt tells Main a fixed number of agents is the limit', () => {
    expect(WORKING_RULES_PROMPT).not.toMatch(/about \d+ agents|\d+ agents active at most/)
    expect(conductorPrompt('auto')).not.toMatch(/About 4 agents|about 4 agents|~4 that keep/)
    expect(WORKING_RULES_PROMPT).toMatch(/no fixed number of agents/)
  })
  it('the rules are in Main’s prompt and the brief says light checks', () => {
    expect(conductorPrompt('auto')).toContain(WORKING_RULES_PROMPT)
    expect(LIGHT_CHECKS_BRIEF).toMatch(/only the tests for the files you changed/)
    // when to look at what runs, and that other people's servers wait for the person's click
    expect(WORKING_RULES_PROMPT).toMatch(/conductor_list_processes after an agent finishes, when the Mac is busy/)
    expect(WORKING_RULES_PROMPT).toMatch(/whenever the person asks what is running/)
    expect(WORKING_RULES_PROMPT).toMatch(/stop only when they click/)
  })
})
