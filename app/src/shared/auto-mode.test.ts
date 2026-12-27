import { describe, expect, it } from 'vitest'
import { AUTO_DONE, AUTO_PROMPT, saidDone } from './auto-mode'

/** What decides now is keep-until-done.test.ts; this keeps old conversations readable. */
describe('the old Auto rounds in conversations from before "Until done"', () => {
  it('its answer is recognised, and only that', () => {
    expect(saidDone(AUTO_DONE)).toBe(true)
    expect(saidDone(`**${AUTO_DONE}.**`)).toBe(true)
    expect(saidDone(`Not yet ${AUTO_DONE}`)).toBe(false)
    expect(AUTO_PROMPT).toMatch(/^Auto mode: is there anything else left/)
  })
})
