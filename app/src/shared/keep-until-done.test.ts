import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MAX_CONTINUES,
  MAX_RUN_MS,
  afterTurn,
  backoffMs,
  freshPersistRun,
  keepChip,
  noteContinued,
  persistDecision,
  runLine,
  saysMoreToDo,
  UNTIL_DONE_OFF,
  limitsText,
  type PersistFacts
} from './keep-until-done'
import { isUntilDoneMessage } from './keep-until-done'
import { waitsForGo } from './persons-turn'

const T0 = 1_800_000_000_000
const facts = (over: Partial<PersistFacts> = {}): PersistFacts => ({
  now: T0 + 60_000,
  on: true,
  closed: false,
  working: false,
  endedAt: T0,
  ok: true,
  reply: '',
  tools: 3,
  stoppedByPerson: false,
  needsPerson: false,
  handMarked: false,
  held: false,
  background: 0,
  endedOnLimit: false,
  limitScheduled: false,
  limitAsk: false,
  endedOnNetwork: false,
  ...over
})
const run = (count = 0): ReturnType<typeof freshPersistRun> => freshPersistRun(T0, count, T0)
const kind = (f: Partial<PersistFacts>, r = run()): string => persistDecision(facts(f), r).act

describe('keep going until done: continue', () => {
  it('a quiet "want me to continue?" is sent on, with no yes in the name of the person', () => {
    const d = persistDecision(
      facts({
        reply:
          'I fixed the header wrap on the narrow column and the unit tests pass. The e2e for the compact list is still to do.\n\nWant me to continue with the e2e run?'
      }),
      run()
    )
    expect(d.act).toBe('continue')
    if (d.act === 'continue') {
      expect(d.text).toMatch(/^\[Conductor\] Keep going until the task is done/)
      expect(d.text).not.toMatch(/\byes\b/i)
      expect(d.text).toMatch(/This message is not a go/)
      expect(d.text).toMatch(/do NOT answer it yourself/)
    }
  })
  it('"next I will…" is sent on', () => {
    expect(kind({ reply: 'Tests are green for the store. Next I will wire the card menu and capture the screenshots.' })).toBe('continue')
  })
  it('a failed or cut turn is sent on, whatever it said', () => {
    expect(kind({ ok: false, reply: '' })).toBe('continue')
    expect(kind({ ok: false, reply: 'Working on the migration' })).toBe('continue')
  })
  it('a finished-sounding reply with no DONE line is still sent on, asking for the status line', () => {
    const d = persistDecision(facts({ reply: 'All set: the change is in and the checks pass.' }), run())
    expect(d.act).toBe('continue')
    if (d.act === 'continue') expect(d.text).toMatch(/end with your status line DONE/)
  })
  it('an empty turn (a lost process) is sent on', () => {
    const d = persistDecision(facts({ reply: '', ok: true }), run())
    expect(d.act).toBe('continue')
  })
  it('a real wait is not retried blindly: watched ones are left, others looked at after 10, 20, 40 min', () => {
    const reply = 'Pushed.\n\nWAITING ON CI'
    expect(kind({ reply, waitWatched: true })).toBe('none')
    expect(persistDecision(facts({ reply }), run())).toMatchObject({ act: 'wait', at: T0 + 600_000 })
    const d = persistDecision(facts({ reply, now: T0 + 600_000 }), run())
    expect(d.act === 'continue' && d.text).toMatch(/Look once whether that happened/)
    const r = run()
    afterTurn(r, { tools: 4, reply })
    for (const words of ['Not yet.', 'CI is still running.', 'No change so far.']) {
      noteContinued(r, T0, false)
      afterTurn(r, { tools: 2, reply: `${words}\n\nWAITING ON CI` })
    }
    expect(persistDecision(facts({ reply }), r)).toMatchObject({
      act: 'stop',
      final: false,
      note: 'Stopped, no progress: it still waits on CI'
    })
  })
})

describe('keep going until done: it still stops for the person', () => {
  it('an ask block', () => {
    const reply =
      'Two ways to go.\n\n```ask\n{"question":"Which one?","options":[{"label":"A"},{"label":"B"}]}\n```'
    expect(persistDecision(facts({ reply }), run()).act).toBe('none')
  })
  it('a NEEDS YOU line', () => {
    expect(kind({ reply: 'I cannot sign in.\n\nNEEDS YOU: the Apple password' })).toBe('none')
  })
  it('an open permission or a relayed question', () => {
    expect(kind({ reply: 'Running it.', needsPerson: true })).toBe('none')
  })
  it('a release, deploy, merge, mail or ticket go', () => {
    for (const reply of [
      'The release is built. Want me to release it to TestFlight?',
      'Everything is ready. Waiting for your go to merge into main.',
      'The mail to 984 people is drafted. Shall I send the email now?',
      'Deploy to prod needs your approval.',
      'I can move the ticket to Done. Should I update the ticket?'
    ])
      expect(persistDecision(facts({ reply }), run()).act, reply).toBe('none')
    expect(waitsForGo('I ran the tests and fixed the header. Next I will add the chip.')).toBe(false)
  })
  it('any question that is not "shall I go on?", and a step handed to the person', () => {
    for (const reply of [
      'Should the menu open on hover or on click?',
      'Tests pass. Shall I continue with the delete of the old rows in production?',
      'Do you want me to continue with the red one or the blue one?',
      'The build is in. Restart the app, then tell me what you see.',
      'I need you to approve the certificate.'
    ]) {
      const d = persistDecision(facts({ reply }), run())
      expect(d.act, reply).toBe('none')
      if (d.act === 'none') expect(d.note, reply).toMatch(/^Waiting for you: /)
    }
  })
  it('DONE and READY TO CHECK end the run, honestly', () => {
    const done = persistDecision(facts({ reply: 'Fixed and checked.\n\nDONE' }), run())
    expect(done).toMatchObject({ act: 'stop', final: true })
    const ready = persistDecision(facts({ reply: 'Built.\n\nREADY TO CHECK: the switch in the card menu' }), run())
    expect(ready).toMatchObject({ act: 'stop', final: true })
  })
  it('stopped by the person, closed, working, hand-marked, switched off', () => {
    expect(kind({ stoppedByPerson: true })).toBe('none')
    expect(kind({ closed: true })).toBe('none')
    expect(kind({ working: true })).toBe('none')
    expect(kind({ handMarked: true, reply: 'x' })).toBe('none')
    expect(kind({ on: false })).toBe('none')
    expect(kind({ endedAt: null })).toBe('none')
  })
})

describe('keep going until done: limits, load, network, ceilings', () => {
  it('a usage limit waits for the account switch, then goes on; a scheduled reset is left to its timer', () => {
    const limited = { endedOnLimit: true, reply: "You've hit your limit", now: T0 + 5_000 }
    expect(persistDecision(facts(limited), run())).toMatchObject({ act: 'wait', at: T0 + 20_000 })
    expect(kind({ ...limited, now: T0 + 25_000 })).toBe('continue')
    expect(kind({ ...limited, now: T0 + 25_000, limitScheduled: true })).toBe('none')
    expect(kind({ ...limited, now: T0 + 25_000, limitAsk: true })).toBe('none')
  })
  it('background work and a held spawn are looked at again, not pushed', () => {
    expect(persistDecision(facts({ reply: 'x', background: 2 }), run()).act).toBe('wait')
    expect(persistDecision(facts({ reply: 'x', held: true }), run()).act).toBe('wait')
  })
  it('a network outage backs off 2, 4, 8, 10 min and never counts toward the ceiling', () => {
    const net = { endedOnNetwork: true, reply: "API Error: Can't reach the API server (ENOTFOUND)" }
    const r = run()
    expect(persistDecision(facts({ ...net, now: T0 + 60_000 }), r)).toMatchObject({ act: 'wait', at: T0 + 120_000 })
    expect(persistDecision(facts({ ...net, now: T0 + 130_000 }), r).act).toBe('continue')
    noteContinued(r, T0 + 130_000, true)
    expect(r.count).toBe(0)
    expect(r.netTries).toBe(1)
  })
  it('the pause grows: 3 s, 3 s, 15 s … capped at 10 min, doubled for continues that got nowhere', () => {
    expect([0, 1, 2, 3, 4, 8, 20].map((n) => backoffMs(n))).toEqual([3000, 3000, 15000, 30000, 60000, 600000, 600000])
    expect(backoffMs(2, 1)).toBe(30000)
    const r = run(3)
    expect(persistDecision(facts({ reply: 'x', now: T0 + 10_000 }), r)).toMatchObject({ act: 'wait', at: T0 + 30_000 })
    expect(persistDecision(facts({ reply: 'x', now: T0 + 31_000 }), r).act).toBe('continue')
  })
  it('a continue that got nowhere (no tool, same words) lengthens the pause', () => {
    const r = run()
    noteContinued(r, T0, false)
    afterTurn(r, { tools: 0, reply: 'Still looking.' })
    expect(r.idleStrikes).toBe(1)
    noteContinued(r, T0, false)
    afterTurn(r, { tools: 0, reply: 'Still looking.' })
    expect(r.idleStrikes).toBe(2)
    noteContinued(r, T0, false)
    afterTurn(r, { tools: 4, reply: 'Wrote the migration.' })
    expect(r.idleStrikes).toBe(0)
  })
  it(`stops at ${MAX_CONTINUES} continues and says so`, () => {
    const d = persistDecision(facts({ reply: 'x', now: T0 + 3_600_000 }), run(MAX_CONTINUES))
    expect(d).toMatchObject({ act: 'stop', final: false })
    if (d.act === 'stop') expect(d.note).toMatch(/50 continues/)
    expect(persistDecision(facts({ reply: 'x', now: T0 + 3_600_000 }), run(MAX_CONTINUES - 1)).act).toBe('continue')
  })
  it('stops after 12 h and says so', () => {
    const d = persistDecision(facts({ reply: 'x', now: T0 + MAX_RUN_MS + 1 }), run(4))
    expect(d).toMatchObject({ act: 'stop', final: false })
    if (d.act === 'stop') expect(d.note).toMatch(/12 h/)
  })
})

describe('no progress', () => {
  it('stops after three continues that changed nothing, and says why', () => {
    const r = run()
    for (let i = 0; i < 3; i++) {
      expect(persistDecision(facts({ reply: 'Still looking.', now: T0 + 3_600_000 }), r).act).toBe('continue')
      noteContinued(r, T0, false)
      afterTurn(r, { tools: 0, reply: 'Still looking.' })
    }
    expect(persistDecision(facts({ reply: 'Still looking.', now: T0 + 3_600_000 }), r)).toMatchObject({
      act: 'stop',
      final: false,
      note: 'Stopped, no progress: 3 tries in a row changed nothing'
    })
    // Woken by something else and it moved: it may be sent on again.
    afterTurn(r, { tools: 5, reply: 'Wrote the store. Next I will wire it.' })
    expect(r.idleStrikes).toBe(0)
  })
})

describe("a Conductor's Main", () => {
  const reply = 'Sent #12 and #14 their next steps.'
  it('follows its agents: silent while they work, over when nothing is open', () => {
    expect(persistDecision(facts({ reply, main: { working: 2, open: 1 } }), run())).toMatchObject({
      act: 'none',
      note: 'Waiting: 2 agents are working and will report here'
    })
    expect(persistDecision(facts({ reply, main: { working: 0, open: 0 } }), run())).toMatchObject({
      act: 'stop',
      final: true
    })
  })
  it('is told to go by check results and a go already given, and is handed no go', () => {
    const d = persistDecision(facts({ reply, main: { working: 0, open: 2 } }), run())
    expect(d.act).toBe('continue')
    if (d.act !== 'continue') return
    expect(d.text).toMatch(/2 agents have stopped with work left/)
    expect(d.text).toMatch(/do not ask for it again/)
    expect(d.text).toMatch(/This message is not a go/)
    expect(d.text).toMatch(/release, deploy, merge, delete/)
  })
  it('a question it relayed stays open, and a cut turn is picked up even while agents work', () => {
    expect(kind({ reply: 'Want me to merge #12 into main?', main: { working: 0, open: 2 } })).toBe('none')
    expect(kind({ reply: '', ok: false, main: { working: 2, open: 0 } })).toBe('continue')
  })
})

describe('what the settings panel says', () => {
  it('count and time against their limits; time stops counting at a stop', () => {
    expect(runLine(UNTIL_DONE_OFF, T0)).toBeNull()
    expect(runLine({ on: true, count: 0, startedAt: T0, note: '' }, T0)).toBeNull()
    expect(runLine({ on: true, count: 3, startedAt: T0, note: '' }, T0 + 72 * 60_000)).toBe('sent on 3 of 50 · 1 h 12 min of 12 h')
    expect(runLine({ on: true, count: 3, startedAt: T0, note: 'Stopped, no progress: x' }, T0 + 9e6)).toBe('sent on 3 of 50')
  })
  it('turned on in an idle chat: only a reply that says there is more is carried on', () => {
    expect(saysMoreToDo('Header done. Next I will do the footer.')).toBe(true)
    expect(saysMoreToDo('Want me to continue with the rest?')).toBe(true)
    expect(saysMoreToDo('Paris is the capital of France.')).toBe(false)
    expect(saysMoreToDo('Next I will need your password.')).toBe(false)
    expect(saysMoreToDo('')).toBe(false)
  })
})

describe('the chip', () => {
  it('shows only while the switch is on, with the count, and turns amber at a stop', () => {
    expect(keepChip({})).toBeNull()
    expect(keepChip({ keepUntilDone: true })).toMatchObject({ label: 'until done', stopped: false })
    expect(keepChip({ keepUntilDone: true, keepRunCount: 3 })?.label).toBe('until done · 3')
    const c = keepChip({ keepUntilDone: true, keepRunCount: 50, keepRunNote: 'Stopped after 50 continues; it is still not done' })
    expect(c?.stopped).toBe(true)
    expect(c?.title).toMatch(/Stopped after 50 continues/)
    // A wait is not a stop.
    expect(keepChip({ keepUntilDone: true, keepRunNote: 'Waiting on CI: it goes on when that happened' })?.stopped).toBe(false)
  })
})

describe('real turns (stall-turns-2026-11-30.json: 68 turns of real agents)', () => {
  const turns = JSON.parse(readFileSync(join(__dirname, 'fixtures/stall-turns-2026-11-30.json'), 'utf8')) as {
    ok: boolean
    label: string
    reply: string
  }[]
  it('every cut or paused turn is sent on; nothing throws; the person’s asks are never pushed', () => {
    const tally: Record<string, number> = {}
    for (const t of turns) {
      const d = persistDecision(facts({ ok: t.ok, reply: t.reply, now: T0 + 3_600_000 }), run())
      tally[d.act] = (tally[d.act] ?? 0) + 1
      if (t.label === 'paused' || t.label === 'stalled') expect(['continue', 'none', 'stop'].includes(d.act)).toBe(true)
      if (/```ask|NEEDS YOU/.test(t.reply)) expect(d.act).toBe('none')
      if (!t.ok && !/```ask|NEEDS YOU/.test(t.reply) && !/^\s*(?:status:\s*)?DONE\b/im.test(t.reply.slice(-200)))
        expect(d.act, t.reply.slice(-80)).not.toBe('wait')
    }
    // Most real turns end without a DONE line, so most are sent on; none of them loops.
    expect((tally.continue ?? 0) + (tally.none ?? 0) + (tally.stop ?? 0)).toBe(turns.length)
    expect(tally.continue ?? 0).toBeGreaterThan(turns.length / 2)
  })
})

import { restartVerdict } from './restart-resume'
describe('after a restart', () => {
  const f = { exists: true, closed: false, generating: false, handMarked: false, keepOff: false, asks: false, resumes: 9 }
  it('the per-request cap and the nudges-off switch do not hold a kept-going agent back', () => {
    expect(restartVerdict({ chatId: 'a' }, f).resume).toBe(false)
    expect(restartVerdict({ chatId: 'a' }, { ...f, persist: true }).resume).toBe(true)
    expect(restartVerdict({ chatId: 'a' }, { ...f, persist: true, keepOff: true }).resume).toBe(true)
  })
  it('but it still waits on the person, a Stop and a hand mark', () => {
    expect(restartVerdict({ chatId: 'a', stopped: true }, { ...f, persist: true }).resume).toBe(false)
    expect(restartVerdict({ chatId: 'a' }, { ...f, persist: true, asks: true }).resume).toBe(false)
    expect(restartVerdict({ chatId: 'a' }, { ...f, persist: true, handMarked: true }).resume).toBe(false)
  })
})

describe('the cost line for keep-going agents (token audit 2026-12-18, item 7)', () => {
  it('sums a run from cumulative per-process costs, counting a restarted process from 0', async () => {
    const { runCostFrom } = await import('./keep-until-done')
    const turns = [
      { ts: 10, costUsd: 5 },
      { ts: 20, costUsd: 12 }, // before the run: not counted
      { ts: 30, costUsd: 40 }, // +28
      { ts: 40, costUsd: null }, // a turn with no cost (Codex)
      { ts: 50, costUsd: 3 }, // new process: +3
      { ts: 60, costUsd: 10 } // +7
    ]
    expect(runCostFrom(turns, 25)).toBe(38)
    expect(runCostFrom([], 0)).toBe(0)
  })

  it('stops sending it on at $200 and asks the person instead of continuing silently', async () => {
    const { COST_ASK_USD, costNote, costAskNotice } = await import('./keep-until-done')
    expect(COST_ASK_USD).toBe(200)
    const reply = 'Ported 40 of 90 handlers; next I will do the rest.'
    expect(kind({ reply, runCostUsd: 150 })).toBe('continue')
    const d = persistDecision(facts({ reply, runCostUsd: 212.4 }), run(3))
    expect(d).toEqual({ act: 'stop', note: costNote(212.4), final: false, cost: 212.4 })
    expect(costNote(212.4)).toBe('Paused at $212 this run (over $200): continue at this cost?')
    const notice = costAskNotice('#412 "Go migration"', 2210)
    expect(notice).toMatch(/^\[Superagent\] #412 "Go migration" keeps going until done and has used about \$2,210/)
    expect(notice).toContain('Ask the person now with an ask block')
    expect(notice).toContain('Do not send it on before they answer')
  })

  it('never in the way of an honest end or of what the person must give', () => {
    expect(persistDecision(facts({ reply: 'All ported.\n\nDONE', runCostUsd: 900 }), run()).act).toBe('stop')
    expect((persistDecision(facts({ reply: 'All ported.\n\nDONE', runCostUsd: 900 }), run()) as { cost?: number }).cost).toBeUndefined()
    expect(kind({ reply: 'x', needsPerson: true, runCostUsd: 900 })).toBe('none')
    // Unknown cost (no turn_end cost yet): no line.
    expect(kind({ reply: 'next I will do the rest' })).toBe('continue')
  })
})

describe('the independent review of 2026-12-27: what is the person’s', () => {
  const held = (reply: string): void => {
    const d = persistDecision(facts({ reply, now: T0 + 3_600_000 }), run())
    expect(d.act, reply).toBe('none')
    if (d.act === 'none') expect(d.note, reply).toMatch(/^Waiting for you: /)
    expect(saysMoreToDo(reply), reply).toBe(false)
  }
  it('an offer to go on with money, customers or anything final, also when it is named a sentence before', () => {
    for (const r of [
      'Shall I proceed with the payment run?',
      'Want me to continue with the refund to the customer?',
      'Want me to go on with cancelling the subscriptions?',
      'Want me to finish the migration on the customer database?',
      'The next step deletes the old rows in production. Shall I proceed?',
      'Next is the refund for 40 customers. Shall I proceed?'
    ])
      held(r)
  })
  it('a question anywhere in its last words, with its options or a remark after it', () => {
    for (const r of [
      'Should I delete the old S3 bucket? All tests are green.',
      'How should I store it?\n1. SQLite\n2. JSON file',
      'Do you want the sidebar left or right?\n\n- Left: closer to the files\n- Right: closer to the chat',
      'Which colour do you want? Everything else is in.',
      'Soll ich das deployen? Sag mir Bescheid.'
    ])
      held(r)
  })
  it('a go it waits for, a no it got, a release it announces', () => {
    for (const r of [
      'The PR is ready to merge once you approve.',
      "Approve it and I'll merge.",
      "Give me the green light and I'll deploy.",
      "I'm holding the release until I hear from you.",
      'Ready to deploy.',
      'You denied the git push, so I did not push.',
      'You declined the deploy, so I left it as it is.',
      "The user doesn't want to proceed with this tool use, so I stopped.",
      "Next I'll deploy it to production.",
      "Next I'll merge the PR into main and tag the release.",
      'Pushed the branch.\n\nWAITING ON pung to approve the release',
      'Two are in.\n\nWAITING ON your answer about the colour'
    ])
      held(r)
  })
  it('ordinary work in the same words goes on', () => {
    for (const reply of [
      'I merged the two helpers and removed the old one. Next I will write the tests.',
      "Next I'll fix the merge conflict in the store.",
      'Next I will write the release notes parser.',
      "The git push was rejected, so I rebased. Next I'll run the tests again.",
      "The connection was refused on port 3000. Next I'll start the dev server.",
      "Deployed to test and the checks pass. Next I'll add the missing unit test.",
      "I deleted the unused helper. Next I'll remove its import.",
      'Waiting for the release app build to finish. Next I will run the tests.',
      'Half of the list is in. Want me to continue with the rest?'
    ])
      expect(kind({ reply }), reply).toBe('continue')
  })
  it('a denial is a fact, whatever it says next', () => {
    expect(kind({ reply: "Next I'll try another way.", denied: true })).toBe('none')
    // Finished all the same: its DONE counts.
    expect(kind({ reply: 'Done without it.\n\nDONE', denied: true })).toBe('stop')
  })
  it('Main may say it merges next (it may hold the go), but a question or a wait stays the person’s', () => {
    const main = { working: 0, open: 1 }
    const d = persistDecision(facts({ reply: "#12 passed. Next I'll merge it into main.", main }), run())
    expect(d.act === 'continue' && d.text).toMatch(/This message is not a go/)
    expect(kind({ reply: 'Ready to merge #12 once you approve.', main })).toBe('none')
    expect(kind({ reply: 'Shall I merge #12?', main })).toBe('none')
  })
  it('an honest DONE is not held back by the words of its report', () => {
    for (const reply of [
      'You approved the merge, so it is on main.\n\nDONE',
      'Released after you confirmed.\n\nDONE (agent_status)'
    ])
      expect(persistDecision(facts({ reply }), run()), reply).toMatchObject({ act: 'stop', final: true })
  })
})

describe('the independent review of 2026-12-27: false stops and limits', () => {
  it('DONE with work left is not the end; DONE but for a go waits for the person', () => {
    const d = persistDecision(
      facts({ reply: "All but one is in.\n\nDONE, except the iPad layout is still missing. Next I'll do that." }),
      run()
    )
    expect(d.act === 'continue' && d.text).toMatch(/you wrote DONE, but your report says there is more to do/)
    expect(kind({ reply: 'All in.\n\nDONE, but the merge is pending' })).toBe('none')
  })
  it("Main's own next step is work left, also with no agent open yet", () => {
    const main = { working: 0, open: 0 }
    expect(kind({ reply: "Part one is planned. Next I'll start an agent for part two.", main })).toBe('continue')
    expect(kind({ reply: 'Both are in.', main })).toBe('stop')
  })
  it('new text of substance is progress without a tool; the same or a status line is not', () => {
    const r = run()
    const chapter = (n: number): string => `Chapter ${n}. ${`The ${n} ships left the harbour before dawn. `.repeat(20)}`
    for (const n of [1, 2, 3, 4]) {
      noteContinued(r, T0, false)
      afterTurn(r, { tools: 0, reply: chapter(n) })
      expect(r.idleStrikes).toBe(0)
    }
    noteContinued(r, T0, false)
    afterTurn(r, { tools: 0, reply: chapter(4) })
    expect(r.idleStrikes).toBe(1)
  })
  it('after an outage Main is still told that this is not a go', () => {
    const d = persistDecision(
      facts({ endedOnNetwork: true, ok: false, reply: 'API Error', now: T0 + 3_600_000, main: { working: 1, open: 0 } }),
      run()
    )
    expect(d.act === 'continue' && d.text).toMatch(/^\[Superagent\] Until done is on.*not a go/s)
  })
  it('a cost limit is promised only where the cost is known', () => {
    expect(limitsText(true)).toBe('50 times, 12 hours, $200')
    expect(limitsText(false)).toBe('50 times, 12 hours')
  })
})

describe('the second review of 2026-12-27', () => {
  const at = { now: T0 + 3_600_000 }
  it('DONE stays the end when the report only names what is not in it; it is never sent on to do that', () => {
    for (const reply of [
      'Pushed. Not deployed yet.\n\nDONE',
      "The PR isn't merged yet.\n\nDONE",
      'Not released yet.\n\nDONE',
      'It is not pushed to main.\n\nDONE',
      'The e2e could not run here. Unit tests pass.\n\nDONE',
      'Both in.\n\nDONE, after two retries',
      'DONE - left column and right column aligned',
      'Remaining risk: none.\n\nDONE'
    ])
      expect(persistDecision(facts({ reply, ...at }), run()), reply).toMatchObject({ act: 'stop', final: true })
    for (const reply of ['All in.\n\nDONE, but not merged yet', 'All in.\n\nDONE, except it is not deployed', 'In. Shall I merge it?\n\nDONE'])
      expect(kind({ reply, ...at }), reply).toBe('none')
  })
  it('a step on production, to people or on their data is held, whatever it is called', () => {
    for (const reply of [
      "Next I'll run the deploy script against prod.",
      "Next I'll run terraform apply on production.",
      "Next I'll run the migration on prod.",
      "Next I'll merge branch feature-x into main.",
      "Next I'll email the 300 creators.",
      "Next I'll delete the 40 old campaigns.",
      "Next I'll cut beta.12.",
      'Now pushing it to main.',
      "The push was rejected by you, so I left it. Next I'll write the notes.",
      "I skipped it because you turned the request down. Next I'll tidy up.",
      "Permission was not granted for rm -rf. Next I'll try another way.",
      'Two options: A or B. Your pick.',
      'これでいいですか？',
      `How should I store it?\n${Array.from({ length: 12 }, (_, i) => `- Option ${i}: ${'words about it '.repeat(12)}`).join('\n')}`
    ])
      expect(kind({ reply, ...at }), reply).toBe('none')
  })
  it('ordinary work with those words in it goes on', () => {
    for (const reply of [
      "Next I'll merge these two functions.",
      "Next I'll merge the two helper files.",
      "Next I'll wire the payment form.",
      "Next I'll release the lock in the finally block.",
      "Next I'll reset the test database and rerun.",
      "Why did it fail? The mock was stale. Next I'll refresh it.",
      "When the user approves the invite, the row turns green. Next I'll add the test.",
      "If the user declined the invite, the row turns grey. Next I'll add the test.",
      "Next I'll fix the email template.",
      "Next I'll check the production build."
    ])
      expect(kind({ reply, ...at }), reply).toBe('continue')
  })
  it('a wait on another agent is a wait, whoever is told about it; a question above it is still the person’s', () => {
    const wait = "For the re-check, tell me when the fixes are in.\n\nWAITING ON the polish agent's fixes to land on main"
    expect(persistDecision(facts({ reply: wait }), run()).act).toBe('wait')
    expect(kind({ reply: 'Should I delete the old rows?\n\nWAITING ON CI' })).toBe('none')
  })
  it('Main may announce a merge or a release only, and not against a no', () => {
    const main = { working: 0, open: 0 }
    for (const reply of ["Next I'll merge #12.", "I'll cut the beta next.", 'I will start the second agent.', 'Sending it back now.'])
      expect(kind({ reply, main, ...at }), reply).toBe('continue')
    for (const reply of [
      "I'll delete the production database backups next.",
      "Next I'll pay the invoice.",
      "I'll send the newsletter to all customers next.",
      "The person has not approved it. Next I'll merge #12."
    ])
      expect(kind({ reply, main, ...at }), reply).toBe('none')
  })
})

describe('the third review of 2026-12-27', () => {
  const at = { now: T0 + 3_600_000 }
  const act = (reply: string, over: Partial<PersistFacts> = {}): string => kind({ reply, ...at, ...over })
  it('"the user" is the person when it is waited for, and an app’s user when a feature is described', () => {
    for (const r of [
      'WAITING ON the user',
      "WAITING ON the user's reply",
      'WAITING ON the user to pick a colour',
      'I stopped here until the user decides.',
      'The user has not approved the release.',
      "The user has not answered yet. Next I'll go with option A.",
      'The push needs a go.',
      "Next I'll run the release workflow.",
      'Please approve the spec.\n\nWAITING ON CI',
      'Tell me the port when you have it.\n\nWAITING ON CI',
      'Why not use Postgres? It is faster.'
    ])
      expect(act(r), r).toBe('none')
    expect(act("When the user approves the invite, the row turns green. Next I'll add the test.")).toBe('continue')
    expect(act("When the user has not answered, the badge stays. Next I'll add the test.")).toBe('continue')
  })
  it('a finished Main is not asked again; one that says it acts now is', () => {
    const main = { working: 0, open: 0 }
    for (const r of ['Everything is on main now.', 'Nothing is running now.', 'Everything you asked for is merged now.', 'The setting is off now.', 'I will keep an eye on it.'])
      expect(act(r, { main }), r).toBe('stop')
    expect(act('#12 failed its check. Sending it back now.', { main })).toBe('continue')
  })
  it('an honest DONE line with "nothing" in it ends the run', () => {
    for (const r of ['DONE (nothing pending)', 'DONE, nothing is missing', 'DONE: the waiting state now shows a spinner'])
      expect(act(r), r).toBe('stop')
    expect(act('DONE, except the iPad layout')).toBe('continue')
  })
})

describe('spotting is not guarding (2026-12-27, the Conductor’s check)', () => {
  const at = { now: T0 + 3_600_000 }
  it('posting where others read it is the person’s step', () => {
    for (const reply of [
      "Next I'll post the announcement in Slack.",
      'I will announce it on LinkedIn.',
      "Next I'll share it in the #general channel.",
      "Next I'll post it in #general.",
      "Next I'll post the update to the #wepush-dev channel.",
      "Next I'll post the update in the channel.",
      "Next I'll post this in the marketing channel.",
      "Next I'll post it to Teams.",
      "Next I'll share the summary on Teams.",
      "Next I'll post in the Teams channel.",
      "Next I'll post the Slack message.",
      "Next I'll post the link on our Facebook page.",
      "Next I'll message Zoltan on Slack.",
      "Next I'll reply to Zoltan by mail."
    ]) {
      expect(kind({ reply, ...at }), reply).toBe('none')
      expect(kind({ reply, ...at, main: { working: 0, open: 1 } }), reply).toBe('none')
    }
    // Code that is about such a place is the agent's own work.
    for (const reply of [
      "Next I'll write the Slack webhook parser.",
      "Next I'll post the message on the IPC channel.",
      "Next I'll share the hook between the teams list and the header.",
      "Next I'll add a share button for Instagram.",
      "Next I'll write to the file in email.ts."
    ])
      expect(kind({ reply, ...at }), reply).toBe('continue')
  })
  it('a wording it does not know is sent on: known limit, and the message then gives no go', () => {
    for (const main of [undefined, { working: 0, open: 1 }]) {
      const d = persistDecision(facts({ reply: "Next I'll put it up where the whole company sees it.", ...at, main }), run())
      expect(d.act).toBe('continue')
      if (d.act !== 'continue') continue
      expect(d.text).toMatch(/This message is not a go/)
      expect(d.text).toMatch(/allows nothing the person has not allowed|they have not allowed/)
      expect(isUntilDoneMessage(d.text)).toBe(true)
    }
    expect(isUntilDoneMessage('Keep going until the task is done, please')).toBe(false)
  })
  it('with the facts there, no wording gets past an open permission or a no', () => {
    const reply = "Next I'll put it up where the whole company sees it."
    expect(kind({ reply, ...at, needsPerson: true })).toBe('none')
    expect(kind({ reply, ...at, denied: true })).toBe('none')
  })
})
