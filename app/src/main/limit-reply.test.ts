import { describe, expect, it } from 'vitest'
import { isLimitReply } from './accounts'
import LOOP from './fixtures/limit-loop-2026-12-01.json'

describe("only the CLI's own limit message is a limit stop", () => {
  it.each([
    "You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)",
    "You've hit your 5-hour limit · resets 9:20pm",
    'Claude AI usage limit reached|1764540000',
    "You're out of usage credits. Switch to another model to continue.",
    'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 141h17m16s.'
  ])('the CLI: %s', (t) => {
    expect(isLimitReply(t)).toBe(true)
  })

  it('a finished agent that mentions the usage limit is not stopped on one (the real loop)', () => {
    expect(LOOP.replies.length).toBe(2)
    for (const r of LOOP.replies) expect(isLimitReply(r)).toBe(false)
  })

  it.each([
    'Done. Nothing was lost to the usage limit.\n\nDONE',
    'The limit card says "usage limit reached" now.',
    'Fixed the usage limit banner: it now shows the reset time. Pushed to main as 1a2b3c4. Checked light and dark. All tests pass.',
    'WAITING ON the usage limit reset at 9pm'
  ])('an agent report that only mentions a limit: %s', (t) => {
    expect(isLimitReply(t)).toBe(false)
  })
})
