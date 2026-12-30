import { expect, it } from 'vitest'
import { pauseFor, pressCounts } from './press-pause'

it('a press counts only when it began after the pause', () => {
  const p = { readyAt: 1000, pointer: true }
  expect(pressCounts({ ...p, now: 900, downAt: 890 })).toBe(false)
  // Held down over the change of cards, let go after it: meant for the one before.
  expect(pressCounts({ ...p, now: 1100, downAt: 950 })).toBe(false)
  expect(pressCounts({ ...p, now: 1100, downAt: null })).toBe(false)
  expect(pressCounts({ ...p, now: 1200, downAt: 1100 })).toBe(true)
  // Return or a digit on an option has no press, but the pause holds for it too.
  expect(pressCounts({ now: 900, readyAt: 1000, downAt: null, pointer: false })).toBe(false)
  expect(pressCounts({ now: 1001, readyAt: 1000, downAt: null, pointer: false })).toBe(true)
})

it('a card whose content comes later waits again once it is there', () => {
  // The pause starts again whenever this changes (usePressPause).
  expect(pauseFor('a:gate-1', 0, true)).not.toBe(pauseFor('a:gate-1', 0, false))
  expect(pauseFor('a:gate-2', 0, true)).not.toBe(pauseFor('a:gate-1', 0, true))
  expect(pauseFor('a:gate-1', 1, true)).not.toBe(pauseFor('a:gate-1', 0, true))
  // Nothing new on it: it does not wait again.
  expect(pauseFor('a:gate-1', 0, true)).toBe(pauseFor('a:gate-1', 0, true))
})
