import { describe, expect, it } from 'vitest'
import { actNote, deferralsIn, escalationIn, isActTool, pushForwardNote } from './act-now'
import { JUDGEMENT_PROMPT, conductorPrompt } from './conductor'
import { finishReportText } from './conductor-finish'

// The real chat of 2026-12-10 15:33 (wepush Conductor).
describe('escalation', () => {
  it.each([
    'what about the slide over? its a fucking frontend',
    'can we just do it?????',
    'im tired of typing',
    'oh my god you fucking deep shit',
    'again, preview is not working'
  ])('%s', (m) => expect(escalationIn(m)).not.toBeNull())
  it('a plain request or a notice is not', () => {
    expect(escalationIn('put the slide over profile live please')).toBeNull()
    expect(escalationIn('[Superagent] heartbeat again')).toBeNull()
  })
})

describe('describing instead of doing', () => {
  const said =
    "Passed to #225, and I wrote it down as a promise so I'll follow it up. #225 still has to build and check that in a browser, then put it live. Nothing is live yet."
  it('finds the put-off sentences', () => {
    expect(deferralsIn(said).length).toBeGreaterThan(0)
    expect(deferralsIn("It's queued behind #225's release step, and once it's live I'll check the filter bar.").length).toBeGreaterThan(0)
  })
  it('flags a deferral with no spawn / send call', () => {
    expect(actNote(said, ['mcp__x__conductor_inspect_session', 'mcp__x__conductor_promise'])).toMatch(/DESCRIBED INSTEAD OF DOING/)
  })
  it('flags work started but later work not recorded (no promise + watch)', () => {
    expect(actNote(said, ['mcp__x__conductor_send_to_session'])).toMatch(/WITHOUT RECORDING/)
    expect(actNote(said, ['mcp__x__conductor_send_to_session', 'mcp__x__conductor_promise', 'mcp__x__conductor_watch'])).toBe('')
  })
  it('a reply that defers nothing is fine', () => {
    expect(actNote('Sent #227 the order to go live.', ['mcp__x__conductor_send_to_session'])).toBe('')
    expect(isActTool('mcp__cove-browser__conductor_spawn_session')).toBe(true)
  })
})

describe('a finish report must push forward', () => {
  it('flags a report that only reports', () => {
    expect(pushForwardNote('#216 is done. All checks passed.', [], true)).toMatch(/ONLY REPORTED/)
  })
  it('is fine with an ask, an action, or nothing left', () => {
    expect(pushForwardNote('Done.\n```ask\n{"question":"Merge?"}\n```', [], true)).toBe('')
    expect(pushForwardNote('Sent the fix back.', ['x__conductor_send_to_session'], true)).toBe('')
    expect(pushForwardNote('#216 is done and on main. Nothing is left.', [], true)).toBe('')
    expect(pushForwardNote('hello', [], false)).toBe('')
  })
  it('the finish message and the prompt say it, safety rules intact', () => {
    const t = finishReportText([
      { chatId: 'c', title: 'T', ticket: 5, kind: 'done', reply: 'Done.', images: [], at: 1 }
    ])
    expect(t).toMatch(/End the turn with the NEXT step done or asked/)
    expect(JUDGEMENT_PROMPT).toContain('Act now, never park')
    expect(JUDGEMENT_PROMPT).toContain('queued behind X')
    expect(JUDGEMENT_PROMPT).toContain('ask-first actions stay ask-first')
    const p = conductorPrompt('confirm')
    expect(p).toContain('start its own agent now, never park it behind the busy one')
    expect(p).toContain('production release')
  })
})
