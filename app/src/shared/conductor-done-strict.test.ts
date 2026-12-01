/**
 * Strict Done (rules v6, 2026-12-01: "a lot of things say Done but they're actually not done").
 * Done only when the latest turn's own report ends with an explicit DONE line, nothing was sent to it
 * since, nothing of it runs, no question or offer is open and it did not stop on an error or limit.
 * Every other quiet agent is Waiting with the reason in plain words, or Needs you with an ask block.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  afterLastReply,
  agentStatus,
  doneContradiction,
  honestDone,
  judgeReply,
  legacyStatus,
  waitPhrase,
  type StateInput
} from './conductor-state'
import { filterCounts, groupOf, stateLabel, type ConductorSession } from './conductor'
import { finishKind } from './conductor-finish'
import { stallDecision } from './conductor-stall'

const base: StateInput = {
  closed: false,
  approval: false,
  ask: false,
  generating: false,
  background: 0
}
const REPORT =
  'Fixed the header collapse on narrow windows: pushed to main as 1a2b3c4. Checked at 380, 400 and 1440 px, light and dark; typecheck and the header tests pass.'

const judged = (reply: string, extra: Partial<StateInput> = {}) =>
  agentStatus({ ...base, saved: { ...judgeReply(reply), by: 'agent' }, reply, ...extra })

describe('a DONE line is Done only when the report agrees', () => {
  it('a clean report with DONE is Done', () => {
    expect(judgeReply(`${REPORT}\n\nDONE`)).toMatchObject({ state: 'done' })
    expect(judged(`${REPORT}\n\nDONE`)).toEqual({ state: 'done' })
    // A "Progress" line after it changes nothing.
    expect(judgeReply(`${REPORT}\n\nDONE\nProgress: 5/5 steps`).state).toBe('done')
  })

  it('no DONE line: never Done, even when it sounds finished', () => {
    const s = judged(REPORT)
    expect(s.state).toBe('waiting')
    expect(stateLabel({ status: 'idle', state: s.state, stateWhy: s.why })).toBe(
      "Waiting · it hasn't said it is done"
    )
  })

  it('a question in plain words before DONE: Waiting · asks you', () => {
    const s = judged(`${REPORT}\n\nShall I also cut a beta with it?\n\nDONE`)
    expect(s).toEqual({ state: 'waiting', why: 'asks you: Shall I also cut a beta with it?' })
    expect(waitPhrase(s.why)).toBe('asks you: Shall I also cut a beta with it?')
  })

  it.each([
    'Want me to add the same fix to the iPad layout?',
    'If you want, I can also port it to the phone.',
    "Next I'll look at the footer, which has the same problem.",
    'Let me know if the 380 px cut-off should be 360 instead.'
  ])('an offer or announced next step before DONE: Waiting for your next step (%s)', (offer) => {
    const s = judged(`${REPORT}\n\n${offer}\n\nDONE`)
    expect(s.state).toBe('waiting')
    expect(['your next step', 'your go']).toContain(s.why?.replace(/^asks you: .*/, 'your go'))
  })

  it.each([
    ["## What's left\n- the release notes", /What's left/],
    ["I didn't get to the 17-agent check.", /didn't get to/],
    ['The footer is not fixed yet.', /not fixed/]
  ])('a report that lists work still left, then DONE: Waiting · left open (%s)', (open, what) => {
    const s = judged(`${REPORT}\n\n${open}\n\nDONE`)
    expect(s.state).toBe('waiting')
    expect(s.why).toMatch(/^left open: /)
    expect(s.why).toMatch(what)
  })

  it.each([
    ['**Not verified:**\n- the iPad landscape layout', /Not verified/],
    ["I couldn't check the unfolded Duo: its screen takes no input.", /couldn't check/],
    ['Real data was not tested: only the fixture.', /not tested/],
    ['It is still on the board in Testing as "Check the fix on the Duo".', /still on the board/]
  ])(
    'a DONE report whose only open items are checks for the person: Ready to check (%s)',
    (open, what) => {
      const s = judged(`${REPORT}\n\n${open}\n\nDONE`)
      expect(s.state).toBe('ready')
      expect(s.why).toMatch(what)
      expect(stateLabel({ status: 'idle', state: s.state, stateWhy: s.why })).toMatch(
        /^Ready to check · /
      )
    }
  )

  it('READY TO CHECK and "WAITING ON you to try…" are Ready to check, with what to look at', () => {
    expect(judged(`${REPORT}\n\nREADY TO CHECK: try it in TestFlight 233`)).toEqual({
      state: 'ready',
      why: 'try it in TestFlight 233'
    })
    expect(
      stateLabel({ status: 'idle', state: 'ready', stateWhy: 'try it in TestFlight 233' })
    ).toBe('Ready to check · try it in TestFlight 233')
    expect(judged(`${REPORT}\n\nWAITING ON you to install the build and confirm the pill`)).toEqual(
      {
        state: 'ready',
        why: 'install the build and confirm the pill'
      }
    )
    // A question still makes it a wait for the answer.
    expect(
      judged(`${REPORT}\n\nWhich one looks better?\n\nREADY TO CHECK: the two layouts`).state
    ).toBe('waiting')
    // New work outranks it.
    expect(judged(`${REPORT}\n\nREADY TO CHECK: the pill`, { unread: 1 }).state).toBe('waiting')
  })

  it('items it keeps outside the task do not count', () => {
    for (const aside of [
      'Two older e2e specs fail, but they fail the same way on the unchanged main.',
      "The iPad screenshots are still on the board card; they weren't part of this task.",
      "I didn't run the real-data check, because this static page has no app data.",
      'Each card reads "Waiting · not finished" when nothing more is known.'
    ])
      expect(doneContradiction(`${REPORT}\n\n${aside}\n\nDONE`)).toBeNull()
  })

  it('"DONE, except …" is not done', () => {
    expect(judged(`${REPORT}\n\nDONE, except the iPad check`)).toEqual({
      state: 'waiting',
      why: 'left open: except the iPad check'
    })
  })

  it('an ask block beats a DONE line: Needs you', () => {
    const reply = `${REPORT}\n\n\`\`\`ask\n{"question":"Cut a beta?","options":[{"label":"Yes"},{"label":"No"}]}\n\`\`\`\n\nDONE`
    expect(judgeReply(reply).state).toBe('needs-you')
    expect(judged(reply, { ask: true }).state).toBe('needs-you')
  })

  it('a WAITING ON line is never Done, and NEEDS YOU without choices says what it asks', () => {
    expect(judged(`${REPORT}\n\nWAITING ON CI for the release build`)).toEqual({
      state: 'waiting',
      why: 'CI for the release build'
    })
    expect(judged(`${REPORT}\n\nNEEDS YOU: your go to release 2.1.4-beta.1`)).toEqual({
      state: 'waiting',
      why: 'asks you for your go to release 2.1.4-beta.1'
    })
  })
})

describe('Done never outlives new work', () => {
  const events = (...e: [string, object][]) =>
    e.map(([kind, d]) => ({ kind, data: JSON.stringify(d) }))

  it('a message after its DONE report is new work: Waiting · a new message', () => {
    const e = events(
      ['assistant', { text: `${REPORT}\n\nDONE` }],
      ['turn_end', { ok: true }],
      ['user', { text: 'Also make the footer match.' }]
    )
    expect(afterLastReply(e)).toEqual({ reply: `${REPORT}\n\nDONE`, after: 'a new message' })
    expect(judged(`${REPORT}\n\nDONE`, { unread: 1 })).toEqual({
      state: 'waiting',
      why: 'a new message'
    })
  })

  it('a later turn that failed with no words: not the old Done', () => {
    const e = events(
      ['assistant', { text: `${REPORT}\n\nDONE` }],
      ['turn_end', { ok: true }],
      ['turn_end', { ok: false }]
    )
    expect(afterLastReply(e).after).toBe('stopped on an error')
  })

  it.each([
    ['error', 'its last turn stopped on an error'],
    ['limit', 'its last turn stopped on a usage limit']
  ] as const)('a turn that stopped on an %s is not done, whatever it said', (lastTurn, why) => {
    expect(
      honestDone({
        reply: `${REPORT}\n\nDONE`,
        unread: 0,
        generating: false,
        background: 0,
        lastTurn
      })
    ).toEqual({ done: false, why })
  })

  it('honestDone (conductor_verify and the Conductor mark) uses the same strict rule', () => {
    const v = honestDone({
      reply: `${REPORT}\n\nWant me to do the iPad too?\n\nDONE`,
      unread: 0,
      generating: false,
      background: 0,
      lastTurn: 'ok'
    })
    expect(v.done).toBe(false)
    expect(
      honestDone({
        reply: `${REPORT}\n\nDONE`,
        unread: 0,
        generating: false,
        background: 0,
        lastTurn: 'ok'
      })
    ).toEqual({ done: true })
    // #200: marked done by the Conductor while its own report ended "WAITING ON you …".
    expect(
      honestDone({
        reply:
          'Fix is on main.\n\nWAITING ON you to install a build with b3f02a7 and confirm the Account pill',
        unread: 0,
        generating: false,
        background: 0,
        lastTurn: 'ok'
      })
    ).toEqual({ done: false, why: 'its latest report has no DONE line' })
  })

  it('a Done mark gives way to a queued message or a Conductor nudge; a person mark holds otherwise', () => {
    const mark = { state: 'done' as const, by: 'person' as const }
    expect(agentStatus({ ...base, saved: mark })).toEqual({ state: 'done' })
    expect(agentStatus({ ...base, saved: mark, unread: 1 })).toEqual({
      state: 'waiting',
      why: 'a new message'
    })
    expect(
      agentStatus({ ...base, saved: { ...mark, by: 'conductor' }, keeperPending: true })
    ).toEqual({
      state: 'waiting',
      why: 'Conductor nudge'
    })
    expect(agentStatus({ ...base, saved: mark, background: 1 }).state).toBe('working')
  })

  it('a review that could not tell is not a verified finish', () => {
    expect(judged(`${REPORT}\n\nDONE`, { review: 'inconclusive' })).toEqual({
      state: 'waiting',
      why: 'review unclear'
    })
  })
})

describe('the rest of the Conductor reads the new reasons', () => {
  it('a contradicted DONE is still reported to Main, as a result or a question', () => {
    expect(finishKind(`${REPORT}\n\nThe footer is not fixed yet.\n\nDONE`)).toMatchObject({
      report: true,
      kind: 'result'
    })
    expect(finishKind(`${REPORT}\n\nNot verified: the iPad.\n\nDONE`)).toMatchObject({
      report: true
    })
    expect(finishKind(`${REPORT}\n\nREADY TO CHECK: try TestFlight 233`)).toMatchObject({
      report: true
    })
    expect(finishKind(`${REPORT}\n\nShall I cut a beta?\n\nDONE`)).toMatchObject({
      report: true,
      kind: 'needs-you'
    })
  })

  it('the stall watcher never pushes an agent that waits on the person', () => {
    const now = 1_000_000
    for (const reply of [
      `${REPORT}\n\nShall I cut a beta?`,
      `${REPORT}\n\nWant me to do the iPad?\n\nDONE`
    ]) {
      const j = judgeReply(reply)
      const d = stallDecision(
        {
          now,
          endedAt: now - 120_000,
          ok: true,
          closed: false,
          working: false,
          stoppedByPerson: false,
          keepOff: false,
          handMarked: false,
          needsPerson: false,
          background: 0,
          held: false,
          keeperPending: false,
          endedOnLimit: false,
          state: j.state,
          why: j.why,
          reply
        } as never,
        { resumes: 0, strikes: 0, gaveUp: false } as never
      )
      expect(d.act).toBe('none')
    }
  })
})

/**
 * One table of agents, judged once, read by every surface: the desktop card's pill, the list's
 * groups and filter counts, the sidebar / phone overview counts (counted from the same state) and
 * the iPhone app, which reads `shared/fixtures/agent-states-agree.json` (copied into its tests as
 * AgentStatesAgree.json) and must put each agent in the same group.
 */
const CASES: [string, Partial<StateInput> & { replyText?: string }][] = [
  ['clean DONE', { replyText: `${REPORT}\n\nDONE` }],
  ['DONE with a question', { replyText: `${REPORT}\n\nShall I cut a beta?\n\nDONE` }],
  ['DONE with an offer', { replyText: `${REPORT}\n\nWant me to do the iPad too?\n\nDONE` }],
  ['DONE with work left', { replyText: `${REPORT}\n\nThe footer is not fixed yet.\n\nDONE` }],
  [
    'DONE with a check for the person',
    { replyText: `${REPORT}\n\nNot verified: the iPad.\n\nDONE` }
  ],
  ['READY TO CHECK', { replyText: `${REPORT}\n\nREADY TO CHECK: try it in TestFlight 233` }],
  ['DONE, commits not on main', { replyText: `${REPORT}\n\nDONE`, unmerged: 2 }],
  ['DONE, in a release', { replyText: `${REPORT}\n\nDONE`, shipped: 'in beta.87' }],
  ['no DONE line', { replyText: REPORT }],
  ['WAITING ON you', { replyText: `${REPORT}\n\nWAITING ON you to install the build` }],
  [
    'ask block',
    {
      replyText: `${REPORT}\n\n\`\`\`ask\n{"question":"Cut a beta?","options":[{"label":"Yes"},{"label":"No"}]}\n\`\`\``,
      ask: true
    }
  ],
  ['DONE then a new message', { replyText: `${REPORT}\n\nDONE`, unread: 1 }],
  ['stopped on an error', { saved: { state: 'waiting', why: 'stopped on an error', by: 'agent' } }],
  ['usage limit', { saved: { state: 'waiting', why: 'usage limit', by: 'agent' } }],
  ['working', { replyText: `${REPORT}\n\nDONE`, generating: true }],
  ['sub-agents running', { replyText: `${REPORT}\n\nDONE`, background: 2, subAgents: 2 }],
  ['person marked Later', { saved: { state: 'later', by: 'person' } }],
  ['person marked done', { saved: { state: 'done', by: 'person' } }]
]

function wireOf(name: string, c: (typeof CASES)[number][1]) {
  const { replyText, ...rest } = c
  const saved =
    rest.saved ?? (replyText ? { ...judgeReply(replyText), by: 'agent' as const } : null)
  const st = agentStatus({ ...base, ...rest, saved, reply: replyText })
  return {
    name,
    // What the Mac sends the phone for this agent (ConductorSession), with a summary as real ones have.
    session: {
      status: legacyStatus(st.state),
      state: st.state,
      ...(st.why ? { stateWhy: st.why } : {}),
      summary: 'Fixed the header collapse on narrow windows.'
    },
    group: groupOf({ status: legacyStatus(st.state), state: st.state }),
    label: stateLabel({ status: legacyStatus(st.state), state: st.state, stateWhy: st.why })
  }
}

describe('desktop card, list counts, sidebar and iOS agree', () => {
  const rows = CASES.map(([n, c]) => wireOf(n, c))
  const file = join(__dirname, 'fixtures', 'agent-states-agree.json')

  it('only the clean DONE and the person-marked one are Done', () => {
    expect(rows.filter((r) => r.group === 'done').map((r) => r.name)).toEqual([
      'clean DONE',
      'DONE, in a release',
      'person marked done'
    ])
    expect(rows.filter((r) => r.group === 'ready').map((r) => r.name)).toEqual([
      'DONE with a check for the person',
      'READY TO CHECK',
      'WAITING ON you'
    ])
    expect(rows.find((r) => r.name === 'DONE, in a release')!.label).toBe('Done · in beta.87')
    expect(rows.find((r) => r.name === 'DONE, commits not on main')!.label).toBe(
      'Waiting · not on main yet'
    )
    expect(rows.find((r) => r.name === 'ask block')!.group).toBe('needs-you')
    for (const r of rows.filter((x) => x.group === 'waiting')) expect(r.label).toMatch(/^Waiting/)
  })

  it('the list counts and the overview counts are the card states', () => {
    const sessions = rows.map((r) => r.session as Pick<ConductorSession, 'status' | 'state'>)
    const c = filterCounts(sessions)
    const by = (g: string) => rows.filter((r) => r.group === g).length
    expect(c.done).toBe(by('done'))
    expect(c.waiting).toBe(by('waiting'))
    expect(c.needs).toBe(by('needs-you'))
    expect(c.working).toBe(by('working'))
    expect(c.later).toBe(by('later'))
    expect(c.ready).toBe(by('ready'))
    expect(c.active).toBe(rows.length)
  })

  it('the fixture the iPhone app tests read is current', () => {
    const json = JSON.stringify(rows, null, 2) + '\n'
    if (process.env.WRITE_AGREE) writeFileSync(file, json)
    expect(readFileSync(file, 'utf8')).toBe(json)
  })
})
