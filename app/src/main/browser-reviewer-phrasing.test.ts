import { beforeEach, expect, it } from 'vitest'
import { resetBrowserAsk, noteUserMessage, browserPreference, decideBrowserUse, userAskedForTheirBrowser } from './browser-ask'
beforeEach(resetBrowserAsk)
const cases: [string, boolean][] = [
  ['can you use Brave at all?', false],
  ['use Brave was a bad idea', false],
  ['Use Brave was a mistake.', false],
  ['Can you use Brave, or is it still broken?', false],
  ['Why did you use Brave?', false],
  ['Brave is still broken.', false],
  ['Use Brave, but do not use my browser for payments.', false],
  ["Don't use my browser. Use Brave.", false],
  ['Use Brave? I asked you to stay here.', false],
  ['Use Brave now.', true],
  ['Can you use Brave now?', true],
  ['Okay, use Brave now.', true],
  ['The dialog is gone. Please use Brave now.', true],
  ['Use Brave now. Continue with the booking.', true],
  ['For this task, please use Brave.', true]
]
it.each(cases)('request classification: %s -> %s', (text, allowed) => {
  expect(userAskedForTheirBrowser(text)).toBe(allowed)
})
it.each(cases)('standing refusal: %s -> %s', (text, allowed) => {
  noteUserMessage('review', "Don't use my browser")
  noteUserMessage('review', text)
  const decision = decideBrowserUse({current:'builtin', lastUserText:browserPreference('review')})
  if (allowed) expect(decision).toBe('switch')
  else expect(decision).not.toBe('switch')
})
