import { expect, it } from 'vitest'
import { isNudge } from './system-notice'

it('a nudge only says go on; news for the agent is not one', () => {
  expect(isNudge('[Conductor] Yes, continue with the next step.')).toBe(true)
  expect(isNudge('[Conductor] Continue from where you stopped: it stalled. ')).toBe(true)
  expect(isNudge('[Conductor] What you waited for happened: the build is out.')).toBe(false)
  expect(isNudge('[Conductor] What you were waiting on can no longer happen as you wrote it: x')).toBe(false)
  expect(isNudge('[Superagent] "Login" finished.')).toBe(false)
  expect(isNudge('Please continue')).toBe(false)
})
