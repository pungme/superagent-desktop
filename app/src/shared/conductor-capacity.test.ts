import { describe, expect, it } from 'vitest'
import { ACTIVE_MAX, LIGHT_CHECKS_BRIEF, WORKING_RULES_PROMPT, capacityDecision, capacityReceipt, hasRoom } from './conductor-capacity'
import { nextFromQueue } from './conductor-load'
import { conductorPrompt } from './conductor'

describe('capacity', () => {
  it('starts below the cap and holds at it', () => {
    expect(capacityDecision({ active: ACTIVE_MAX - 1 })).toBe('start')
    expect(capacityDecision({ active: ACTIVE_MAX })).toBe('queue')
    expect(capacityDecision({ active: 9, now: true })).toBe('start')
    expect(hasRoom(3)).toBe(true)
    expect(hasRoom(4)).toBe(false)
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
  it('the receipt points at warm agents', () => {
    expect(capacityReceipt('#9', 4, ['#3 iOS', '#5 desktop'])).toContain('#3 iOS')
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
