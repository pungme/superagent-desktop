import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { judgeReply } from './conductor-state'
import {
  afterTurn,
  cutShort,
  freshStallRun,
  LIMIT_GRACE_MS,
  MAX_STALL_RESUMES,
  giveUpMessage,
  revivalNote,
  stallBackoffMs,
  noteResumed,
  STALL_AFTER_MS,
  STALL_WINDOW_MS,
  stallDecision,
  type StallFacts
} from './conductor-stall'

const T0 = 1_796_035_000_000
const facts = (over: Partial<StallFacts> = {}): StallFacts => ({
  now: T0 + STALL_AFTER_MS + 1,
  endedAt: T0,
  ok: true,
  stoppedByPerson: false,
  reply: 'Pixel sizes are right but the content is wrong. Checking which crops it hits.',
  tools: 4,
  working: false,
  closed: false,
  state: 'waiting',
  why: 'not finished',
  needsPerson: false,
  background: 0,
  keeperPending: false,
  keepOff: false,
  handMarked: false,
  held: false,
  openTasks: null,
  endedOnLimit: false,
  limitScheduled: false,
  limitAsk: false,
  ...over
})

describe('a stalled agent is resumed', () => {
  it('a minute after a turn that ends on what it was about to do', () => {
    const d = stallDecision(facts(), freshStallRun())
    expect(d.act).toBe('resume')
    if (d.act === 'resume') {
      expect(d.text).toMatch(/^\[Conductor\] Continue from where you stopped: /)
      expect(d.text).toContain('status line')
    }
  })

  it('waits for the minute first', () => {
    const d = stallDecision(facts({ now: T0 + 5_000 }), freshStallRun())
    expect(d).toEqual({ act: 'wait', at: T0 + STALL_AFTER_MS })
  })

  it('a failed turn, an empty one, open tasks, or own work that is no longer running', () => {
    const r = freshStallRun()
    expect(stallDecision(facts({ ok: false, reply: 'Diff read.' }), r).act).toBe('resume')
    expect(stallDecision(facts({ reply: '' }), r).act).toBe('resume')
    expect(stallDecision(facts({ reply: 'Wrote the tile.', openTasks: 2 }), r).act).toBe('resume')
    expect(
      stallDecision(
        facts({ reply: 'Waiting for the test build to finish.', why: 'build', background: 0 }),
        r
      ).act
    ).toBe('resume')
  })

  it('never what reads as a finished answer, or carries a status line', () => {
    const r = freshStallRun()
    const answer =
      "Even with all of them it stays under the 250 capacity. I didn't change the ticket."
    expect(stallDecision(facts({ reply: answer, why: 'not finished' }), r)).toMatchObject({
      act: 'none'
    })
    expect(stallDecision(facts({ reply: 'Pushed to main.\n\nDONE' }), r)).toMatchObject({
      act: 'none'
    })
    expect(
      stallDecision(facts({ reply: 'The PR is open.\n\nWAITING ON CI to go green', why: 'CI' }), r)
    ).toMatchObject({ act: 'none' })
    // Waiting on its own e2e run: fine while it runs, a stall once nothing of it is left.
    const own = 'Two checks still run in the background.\n\nWAITING ON the e2e run'
    expect(stallDecision(facts({ reply: own, why: 'e2e run', background: 1 }), r).act).toBe('wait')
    expect(stallDecision(facts({ reply: own, why: 'e2e run', background: 0 }), r).act).toBe(
      'resume'
    )
  })

  it("leaves what is the person's, someone else's, or still running", () => {
    const r = freshStallRun()
    for (const over of [
      { closed: true },
      { working: true },
      { stoppedByPerson: true },
      { keepOff: true },
      { handMarked: true },
      { needsPerson: true },
      { state: 'done' },
      { state: 'needs-you' },
      { why: 'your answer' },
      { why: 'CI' },
      { why: 'build slot' },
      { endedAt: null },
      { now: T0 + STALL_WINDOW_MS + 1 }
    ])
      expect(stallDecision(facts(over), r).act, JSON.stringify(over)).toBe('none')
    for (const over of [{ background: 1 }, { held: true }, { keeperPending: true }])
      expect(stallDecision(facts(over), r).act, JSON.stringify(over)).toBe('wait')
  })
})

describe('after a usage-limit stop (the account switch goes first)', () => {
  const limit = (over: Partial<StallFacts> = {}): StallFacts =>
    facts({
      ok: false,
      endedOnLimit: true,
      reply: "You've hit your 5-hour limit · resets 12pm (Europe/Berlin) · out of usage credits",
      state: 'waiting',
      why: 'not finished',
      ...over
    })

  it('gives the switch its window, then resumes at once if nothing started', () => {
    expect(stallDecision(limit({ now: T0 + 1_000 }), freshStallRun())).toEqual({
      act: 'wait',
      at: T0 + LIMIT_GRACE_MS
    })
    const d = stallDecision(limit({ now: T0 + LIMIT_GRACE_MS }), freshStallRun())
    expect(d.act).toBe('resume')
    if (d.act === 'resume') expect(d.text).toContain('your turn was cut by a usage limit')
  })

  it('stays out when every account is out (the reset timer resumes it) or the person picks', () => {
    expect(stallDecision(limit({ limitScheduled: true }), freshStallRun()).act).toBe('none')
    expect(stallDecision(limit({ limitAsk: true }), freshStallRun()).act).toBe('none')
  })
})

describe('one agent cannot loop', () => {
  it(`stops after ${MAX_STALL_RESUMES} resumes in a run`, () => {
    const run = freshStallRun()
    for (let i = 0; i < MAX_STALL_RESUMES; i++) {
      expect(stallDecision(facts(), run).act).toBe('resume')
      noteResumed(run)
      afterTurn(run, { tools: 3, reply: `Step ${i} done. Checking the next file.` })
    }
    expect(stallDecision(facts(), run)).toMatchObject({ act: 'stop' })
  })

  it('stops after two resumed turns that did nothing', () => {
    const run = freshStallRun()
    noteResumed(run)
    afterTurn(run, { tools: 0, reply: 'Checking which crops it hits.' })
    noteResumed(run)
    afterTurn(run, { tools: 0, reply: 'Checking which crops it hits.' })
    expect(stallDecision(facts(), run)).toMatchObject({ act: 'stop' })
  })
})

/**
 * Every worker turn of 2026-11-30 that was followed by the person or Main more than 20 s later,
 * labelled by what came next: "continue" / "found root cause yet?" (it had stalled) or a new
 * request (it had answered). Trimmed and scrubbed.
 */
const REAL = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/stall-turns-2026-11-30.json'), 'utf8')
) as { ticket: number; ok: boolean; label: 'stalled' | 'answered' | 'paused'; reply: string }[]

describe('replayed on the real turns of 2026-11-30', () => {
  const judged = REAL.map((c) => {
    const j = judgeReply(c.reply)
    return {
      ...c,
      d: stallDecision(
        facts({
          ok: c.ok,
          reply: c.reply,
          state: j.state,
          why: j.why,
          // An ask block (the fixture keeps its end) is an open request to the person.
          needsPerson: /```ask|"label":/.test(c.reply),
          // "The owner paused all work": a stop by the person.
          stoppedByPerson: c.label === 'paused'
        }),
        freshStallRun()
      )
    }
  })

  it('resumes the agents that had stalled', () => {
    const stalled = judged.filter((c) => c.label === 'stalled')
    expect(stalled.length).toBe(3)
    expect(stalled.filter((c) => c.d.act === 'resume').map((c) => c.ticket)).toEqual([
      111, 111, 178
    ])
  })

  it('leaves turns the person paused, and would resume them had they been cut instead', () => {
    const paused = judged.filter((c) => c.label === 'paused')
    expect(paused.length).toBe(5)
    for (const c of paused) expect(c.d.act).toBe('none')
    const cut = paused.filter((c) => {
      const j = judgeReply(c.reply)
      return (
        stallDecision(
          facts({ ok: false, reply: c.reply, state: j.state, why: j.why }),
          freshStallRun()
        ).act === 'resume'
      )
    })
    expect(cut.map((c) => c.ticket)).toEqual([105, 106, 110, 111, 112])
  })

  it('leaves the answers alone (no noise on finished replies)', () => {
    const noisy = judged.filter((c) => c.label === 'answered' && c.d.act === 'resume')
    expect(noisy.map((c) => `#${c.ticket}: …${c.reply.slice(-90)}`)).toEqual([])
  })

  it('cutShort alone agrees', () => {
    expect(
      cutShort({
        ok: true,
        reply: '',
        openTasks: null,
        state: 'idle',
        why: 'no report',
        background: 0
      })
    ).toBeTruthy()
  })
})

describe('how a resume reads in the chat', () => {
  it('a quiet notice, not the person', async () => {
    const { describeNotice, isSystemNotice } = await import('./system-notice')
    const text = stallDecision(facts(), freshStallRun())
    expect(text.act).toBe('resume')
    if (text.act !== 'resume') return
    expect(isSystemNotice({ text: text.text })).toBe(true)
    expect(describeNotice(text.text)).toMatchObject({
      kind: 'keep-going',
      label: 'resumed it after it stalled'
    })
  })
})


describe('the watchdog wording and the hourly cap', () => {
  it('names the revival on the card in plain words', () => {
    expect(revivalNote('your last turn ended before it finished', false, false, 1)).toBe('Carried on after an error')
    expect(revivalNote('your last turn ended before it finished', false, false, 2)).toBe('Carried on after an error, 2nd try')
    expect(revivalNote('x', true, false, 3)).toBe('Carried on after a usage limit, 3rd try')
    expect(revivalNote('x', false, true, 1)).toBe('Carried on after a network outage')
  })

  it('tells Main the reason and the last words', () => {
    const m = giveUpMessage('#505 Fix it', 'it was resumed 3 times and stopped again', 'API Error: 500')
    expect(m).toContain('#505 Fix it')
    expect(m).toContain('API Error: 500')
    expect(m).toContain('resumed 3 times')
  })

  it('waits when six revivals went in the last hour', () => {
    const run = freshStallRun()
    const now = Date.now()
    run.stamps = Array.from({ length: 6 }, (_, i) => now - 50 * 60_000 + i * 1000)
    const d = stallDecision(facts({ now, endedAt: now - 120_000 }), run)
    expect(d).toEqual({ act: 'wait', at: run.stamps[0] + 3_600_000 })
  })

  it('backoff grows 1, 2, 4, 8 minutes and stays there', () => {
    expect([0, 1, 2, 3, 9].map(stallBackoffMs)).toEqual([60_000, 120_000, 240_000, 480_000, 480_000])
  })
})
