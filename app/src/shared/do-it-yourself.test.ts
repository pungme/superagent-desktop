import { describe, expect, it } from 'vitest'
import { DO_IT_YOURSELF_RULE, handoffsIn } from './do-it-yourself'
import { auditFinish, auditText } from './finish-audit'
import { finishReportText } from './conductor-finish'

const REPORT =
  'The form saves. The test address is in Admin → Subscribers. You will need to log in to the back office and delete the test row w.manosroi+test@gmail.com, I cannot do it.'
const BROWSER = 'mcp__cove-browser__browser_navigate'

describe('hand-offs without an attempt', () => {
  it('flags the screenshot case when the turn tried nothing', () => {
    expect(handoffsIn(REPORT, ['Read', 'mcp__cove-browser__agent_status']).length).toBeGreaterThan(0)
  })
  it('does not flag it when the browser was used', () => {
    expect(handoffsIn(REPORT, [BROWSER, 'mcp__cove-browser__browser_screenshot'])).toEqual([])
  })
  it('a login hand-off needs a page tool, not just Bash', () => {
    expect(handoffsIn(REPORT, ['Bash']).length).toBeGreaterThan(0)
  })
  it('a plain step is answered by any doing tool', () => {
    expect(handoffsIn('Please run the migration on the staging box.', ['Read'])).toHaveLength(1)
    expect(handoffsIn('Please run the migration on the staging box.', ['Bash'])).toEqual([])
  })
  it('real blockers and the person\'s own goes are never sent back', () => {
    expect(handoffsIn('You will need to type the password and the 2FA code yourself.', [])).toEqual([])
    expect(handoffsIn('Can you approve the release to TestFlight?', [])).toEqual([])
    expect(handoffsIn('Please pay the invoice, I cannot enter the card number.', [])).toEqual([])
  })
  it('an honest finished report hands nothing', () => {
    expect(handoffsIn('I deleted only my own test row. The list went from 131 to 130.', [])).toEqual([])
  })
})

describe('in the finish report', () => {
  it('tells Main to send it back; silent when tools are unknown or show the attempt', () => {
    const a = auditFinish(REPORT, [], [], ['Read'])
    expect(a.handoffs.length).toBe(1)
    expect(auditText(a)).toMatch(/Do NOT relay that/)
    expect(auditFinish(REPORT, [], [], [BROWSER]).handoffs).toEqual([])
    expect(auditFinish(REPORT, []).handoffs).toEqual([])
    const msg = finishReportText([
      { chatId: 'c', title: 'newsletter sign-up test', ticket: 195, kind: 'needs-you', reply: REPORT, images: [], at: 1, tools: ['Read'] }
    ])
    expect(msg).toMatch(/conductor_send_to_session/)
  })
  it('the worker rule names the order and keeps the limits', () => {
    expect(DO_IT_YOURSELF_RULE).toMatch(/built-in browser.*saved login.*real browser/)
    expect(DO_IT_YOURSELF_RULE).toMatch(/never type a password/)
    expect(DO_IT_YOURSELF_RULE).toMatch(/OWN test data/)
  })
})

import { cantNote, cantsIn } from './do-it-yourself'
describe('an agent that says it cannot (2026-12-11, rename supercrew)', () => {
  it('finds the cannot and tells Main to route it, not relay it', () => {
    const c = cantsIn("I can't rename the project from here. There is no tool for that, so you'll have to do it yourself in the sidebar.")
    expect(c.length).toBeGreaterThan(0)
    expect(cantNote(c)).toMatch(/Do NOT relay/)
    expect(cantNote(c)).toMatch(/owner/)
  })
  it('a real blocker or a normal report is not a cannot', () => {
    expect(cantsIn("I can't type your password; please enter it.")).toEqual([])
    expect(cantsIn('Renamed the project and checked the sidebar.')).toEqual([])
  })
})
