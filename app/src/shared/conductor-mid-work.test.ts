/**
 * A turn that ends on narration of what comes next ("…Now the UI tests…", "Rebooting and retrying:")
 * with no status line is mid-work: not Done, not "needs the person", never reported as a finish.
 * 2026-12-01: #218 fired "[Superagent] Finished: … needs the person" four times in an hour while it
 * worked. The first two replies are real (a copy of the store), the last two are the quoted lines.
 */
import { describe, expect, it } from 'vitest'
import FX from './fixtures/mid-work-218-2026-12-01.json'
import { endsMidWork, judgeReply, agentStatus } from './conductor-state'
import { finishKind, reportableNow } from './conductor-finish'

const base = { closed: false, approval: false, ask: false, generating: false, background: 0 }

describe('mid-work narration is not a finish and not a request', () => {
  it.each(FX.replies.map((r, i) => [i, r] as const))('#218 reply %i', (_i, reply) => {
    expect(endsMidWork(reply)).toBe(true)
    const j = judgeReply(reply)
    expect(['done', 'needs-you']).not.toContain(j.state)
    expect(j.why).not.toMatch(/your (go|answer|decision)|asks you/)
    expect(finishKind(reply)).toMatchObject({ report: false })
    // The card: Stopped (it waits on nothing checkable), never amber and never Done.
    const s = agentStatus({ ...base, saved: { ...j, by: 'agent' }, reply })
    expect(['waiting', 'idle']).toContain(s.state)
    expect(s.check).toBeUndefined()
  })

  it('earlier sentences that sound like asking do not turn it into a request', () => {
    const r =
      'Tell me if you want the long version. The simulator had been shut down by another conversation. Rebooting and retrying:'
    expect(judgeReply(r)).toMatchObject({ state: 'idle', why: 'not finished' })
    expect(finishKind(r).report).toBe(false)
  })

  it.each([
    'All 8 unit tests pass. Now the UI tests.',
    'Typecheck is clean. Next, the iPad layout.',
    'Pushed the fix. Then let me re-check dark mode.',
    'Fixed the header. Running vitest:',
    'Built it. Rebooting the simulator…'
  ])('narration of the next step: %s', (r) => {
    expect(endsMidWork(r)).toBe(true)
    expect(finishKind(r).report).toBe(false)
  })

  it('a finished report is not mid-work, and a status line always wins', () => {
    const done =
      'Fixed the header collapse. Pushed to main as 1a2b3c4. Now it passes at every width.\n\nDONE'
    expect(endsMidWork(done)).toBe(false)
    expect(finishKind(done)).toMatchObject({ report: true, kind: 'done' })
    const waits = 'All 8 unit tests pass. Now the UI tests…\n\nWAITING ON the e2e run'
    expect(finishKind(waits).report).toBe(false)
    const needs =
      'Which spacing do you want?\n\n```ask\n{"question":"Spacing?","options":[{"label":"8"},{"label":"12"}]}\n```'
    expect(finishKind(needs)).toMatchObject({ report: true, kind: 'needs-you' })
    // An ask block under a lead-in that ends with a colon is still a request.
    const lead =
      'Pick one:\n\n```ask\n{"question":"Which?","options":[{"label":"A"},{"label":"B"}]}\n```'
    expect(finishKind(lead)).toMatchObject({ report: true, kind: 'needs-you' })
  })
})

describe('the sweep never reports a running agent or a stale state', () => {
  const finished = 'Fixed it. Pushed as 1a2b3c4.\n\nDONE'
  it('reports a quiet finished agent', () => {
    expect(reportableNow({ active: false, unread: 0, reply: finished })).toBe(true)
  })
  it('not while it runs again, nor while a message waits for it', () => {
    expect(reportableNow({ active: true, unread: 0, reply: finished })).toBe(false)
    expect(reportableNow({ active: false, unread: 1, reply: finished })).toBe(false)
  })
  it('not a reply that only narrates the next step (a state saved by an older build)', () => {
    for (const reply of FX.replies)
      expect(reportableNow({ active: false, unread: 0, reply })).toBe(false)
  })
})
