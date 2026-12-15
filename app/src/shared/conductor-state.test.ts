import { describe, it, expect } from 'vitest'
import {
  agentState,
  agentStatus,
  honestDone,
  judgeReply,
  legacyStatus,
  statusLine,
  waitPhrase,
  waitReason,
  type StateInput
} from './conductor-state'
import { groupOf, groupSessions, orderAgents, stateLabel, type ConductorSession } from './conductor'
import { overviewParts } from './conductor-overview'

const base: StateInput = {
  closed: false,
  approval: false,
  ask: false,
  generating: false,
  background: 0
}

/** A card as main builds it: state and reason from agentStatus, the legacy status beside it. */
function card(title: string, input: Partial<StateInput>): ConductorSession {
  const { state, why } = agentStatus({ ...base, ...input })
  return {
    chatId: title,
    title,
    ticket: 100,
    summary: '',
    status: legacyStatus(state),
    state,
    ...(why ? { stateWhy: why } : {}),
    updatedAt: 1
  }
}
/** The card for an agent whose turn ended with this reply. */
function after(reply: string, extra: Partial<StateInput> = {}): ConductorSession {
  const j = judgeReply(reply)
  return card(reply.slice(0, 30), { saved: { ...j, by: 'agent' }, reply, ...extra })
}

// The cards from the first report (wepush, 2026-11-29): both sat under DONE with a green dot.
const BADGE_REPLY = [
  'I checked the distribution on the real data.',
  '',
  "For about 25% with view score above 500, I'd use: reliability ≥ 75%, PF ≥ 1.3, view score ≥ 800.",
  'That gives 1,312 creators (24.6% of the 5,344 with enough deals).',
  '',
  'Tell me if you want different thresholds, or if you want it to start building.'
].join('\n')
const BADGE_SUMMARY =
  "For about 25% with view score above 500, I'd use: reliability ≥ 75%, PF ≥ 1.3, view score ≥ 800."
const MONITORING_REPLY =
  'Both guards have passed and both builds are running; they usually take 15–25 minutes.'

describe('the first report: not Done', () => {
  it('Recommendation score badge (WD-231): a proposal awaiting a go is not Done', () => {
    // It ends on "Tell me if you want…" in plain words: nothing to click, so Waiting for your
    // answer, never amber (2026-11-30).
    expect(judgeReply(BADGE_REPLY)).toMatchObject({ state: 'waiting' })
    expect(judgeReply(BADGE_REPLY).why).toMatch(/^asks you: Tell me if you want/)
    // Only the proposal, nothing asked and no status line: not finished, never Done, never amber,
    // and never "your go" from words in the body (rules v9, 2026-12-01 #253).
    expect(judgeReply(BADGE_SUMMARY)).toMatchObject({ state: 'idle', why: 'not finished' })
    // Conductor's "Needs you" note alone has no action for the card, and nothing is pending: Stopped (rules v10).
    const c = agentStatus({
      ...base,
      keepNote: 'Needs you: it needs a decision from you',
      saved: { state: 'idle', why: 'not finished', by: 'agent' }
    })
    expect(c).toMatchObject({ state: 'idle' })
  })

  it('monitoring text is a wait; a live task is Working', () => {
    expect(judgeReply(MONITORING_REPLY)).toMatchObject({ state: 'waiting', why: 'build' })
    expect(stateLabel(after(MONITORING_REPLY))).toBe('Waiting for the build')
    expect(after(MONITORING_REPLY, { background: 2 }).state).toBe('working')
  })
})

// The second report (2026-11-29, evening): 7 under DONE, most of them not done.
describe('the second report: every one of them is Waiting, with its reason', () => {
  it.each([
    ['The Monitor will tell me when the e2e run ends.', 'e2e run'],
    ['Typecheck is clean; the final checks are queued behind the load gate.', 'build slot'],
    ['The waiter is running again.', 'background task'],
    ['Waiting for the load to fall below 30…', 'CPU'],
    ['Unit tests pass. Waiting for the load to fall below 30 before the full run.', 'CPU']
  ])('%s → Waiting · %s', (reply, why) => {
    const c = after(reply)
    expect(c.state).toBe('waiting')
    expect(stateLabel(c)).toBe(`Waiting ${waitPhrase(why)}`)
    expect(groupOf(c)).not.toBe('done')
  })

  it('#136: committed on its branch, finished otherwise → Waiting · not on main yet (done-done is on main)', () => {
    const c = after(
      'Committed on fix/topic-icons (3 commits). Typecheck and vitest pass.\n\nDONE',
      {
        unmerged: 3
      }
    )
    expect(c.state).toBe('waiting')
    expect(stateLabel(c)).toBe('Waiting · not on main yet')
  })

  it('#136: committed on its branch but not finished → Stopped (it waits on nothing)', () => {
    expect(after('Committed on its branch. Running the e2e next:', { unmerged: 3 }).state).toBe(
      'idle'
    )
  })
})

describe('each Waiting signal on its own', () => {
  const finished = { state: 'done' as const, by: 'agent' as const }
  it('a live background task or Monitor: never Done, whatever the words', () => {
    const c = card('x', { saved: finished, background: 1, reply: 'Pushed to main.' })
    expect(c.state).toBe('working')
    expect(c.stateWhy).toBe('1 background task running')
    expect(
      card('x', { saved: finished, background: 1, reply: 'Watching the e2e run.' }).stateWhy
    ).toBe('1 background task running')
  })
  it('queued for a build slot (the load gate)', () => {
    expect(judgeReply('Queued for a build slot; it starts when the gate lets it.')).toMatchObject({
      state: 'waiting',
      why: 'build slot'
    })
  })
  it('the last message says it waits or picks up later', () => {
    for (const reply of [
      'Waiting for CI on the PR.',
      'I will check again once the deploy finishes.',
      'The notarization is queued at Apple.',
      "I'll pick it up later, after the release.",
      'Opened the MR. Waiting for Zoltan to review it.'
    ])
      expect(judgeReply(reply).state, reply).toBe('waiting')
    expect(waitReason('Waiting for CI on the PR.')).toBe('CI')
    expect(waitReason('Waiting for Zoltan to answer.')).toBe('a reply')
  })
  it('the Conductor keeper is about to nudge it', () => {
    const c = card('x', { saved: { state: 'idle', by: 'agent' }, keeperPending: true })
    expect(stateLabel(c)).toBe('Waiting for Conductor to send it on')
    expect(card('x', { saved: finished, keeperPending: true }).state).toBe('waiting')
  })
  it('a review running, or fixes asked for', () => {
    expect(card('x', { saved: finished, review: 'reviewing' }).state).toBe('waiting')
    expect(card('x', { saved: finished, review: 'needs-fixes' }).state).toBe('waiting')
  })
  it('stopped short, or never judged: Stopped · no report, never Done, never Waiting', () => {
    expect(stateLabel(card('x', { saved: { state: 'idle', by: 'agent' } }))).toBe(
      'Stopped · no report'
    )
    expect(card('x', { saved: null }).state).toBe('idle')
    // From an older Mac (status only): its "idle" is Stopped too.
    expect(groupOf({ status: 'idle' })).toBe('idle')
  })
})

describe('truly done: only its own DONE line (rules v5)', () => {
  const sounds = [
    'The fix is live on manager.wepush.com.',
    'Pushed to main (9ef017f3). Typecheck, vitest and the Conductor e2e pass.',
    '**Removed:** the bars under every card. PR #118 is merged and deployed.',
    'Committed and pushed to `marketing`.'
  ]
  it.each(sounds)('%s → Stopped · no DONE line', (reply) => {
    expect(judgeReply(reply)).toEqual({ state: 'idle', why: 'no DONE line' })
    expect(stateLabel(after(reply, { unmerged: 0 }))).toBe('Stopped · no DONE line')
  })
  it.each([
    ...sounds.map((r) => `${r}\n\nDONE`),
    'All done: the export runs nightly now.\n\nDONE',
    'Status: done'
  ])('%s → Done', (reply) => {
    expect(judgeReply(reply).state).toBe('done')
    expect(stateLabel(after(reply, { unmerged: 0 }))).toBe('Done')
  })

  it('a mark by the person or Conductor is Done until it works again', () => {
    expect(card('x', { saved: { state: 'done', by: 'person' } }).state).toBe('done')
    expect(card('x', { saved: { state: 'done', by: 'conductor' } }).state).toBe('done')
    expect(card('x', { saved: { state: 'done', by: 'person' }, generating: true }).state).toBe(
      'working'
    )
  })
})

describe('not done, though it sounds close', () => {
  it.each([
    [
      "I've built the loading state and pushed it to the branch fix/wd-255-reference-loading, but I haven't seen it in the browser yet, so I haven't merged.",
      'idle'
    ],
    ['All 18 Conductor e2e tests pass. Checking which file the one lint error is in.', 'idle'],
    ['Pushed. Running vitest:', 'idle'],
    ['Pushed to the branch, but CI failed on the lint step.', 'idle'],
    ['Merged. Want me to cut a beta too?', 'waiting'],
    [
      '**Prod: waiting for your go.** The clean branches are ready.\n\nUser flow: skipped — backend only.',
      'waiting'
    ],
    ['Deployed to Hetzner dev; the deploy is still building (10–15 minutes).', 'waiting'],
    ['My chat id is c69eaae4, and it is now renamed.', 'idle'],
    ['', 'idle']
  ])('%s → %s', (reply, want) => {
    expect(judgeReply(reply).state).toBe(want)
    // A reply judged idle shows as Stopped, never Done and never Waiting.
    if (want === 'idle') expect(after(reply).state).toBe('idle')
  })

  it('an ask block is Needs you', () => {
    expect(
      judgeReply('Which way?\n\n```ask\n{"question":"Merge?","options":[{"label":"Yes"}]}\n```')
        .state
    ).toBe('needs-you')
  })
})

describe('the status line agents end with', () => {
  it('reads DONE / NEEDS YOU / WAITING ON, and wins over the words above it', () => {
    expect(statusLine('Pushed.\n\nDONE')?.state).toBe('done')
    expect(statusLine('**NEEDS YOU:** pick a threshold')).toEqual({
      state: 'needs-you',
      why: 'pick a threshold',
      marked: true
    })
    expect(statusLine('Status: waiting on CI')?.why).toBe('CI')
    expect(judgeReply('Want me to go on?\n\nWAITING ON the notarization')).toMatchObject({
      state: 'waiting',
      why: 'the notarization'
    })
    expect(statusLine('Looked at it. Done reading the logs, but the cause is unclear.')).toBeNull()
  })
})

describe('structured signals first', () => {
  it('approval and ask block beat everything but closed; the turn beats the saved state', () => {
    const done = { state: 'done' as const, by: 'agent' as const }
    expect(agentState({ ...base, approval: true, generating: true, saved: done })).toBe('needs-you')
    expect(agentState({ ...base, ask: true, saved: done })).toBe('needs-you')
    expect(agentState({ ...base, generating: true, saved: done })).toBe('working')
    expect(agentState({ ...base, closed: true, approval: true })).toBe('closed')
  })

  it('older phones still get a four-value status', () => {
    expect(legacyStatus('waiting')).toBe('idle')
    expect(legacyStatus('done')).toBe('idle')
    expect(legacyStatus('needs-you')).toBe('needs-you')
  })
})

describe('every surface reads the same states', () => {
  const cards = [
    card('a', { generating: true }),
    card('b', { saved: { state: 'waiting', why: 'CI', by: 'agent' } }),
    card('c', { ask: true }),
    card('d', { saved: { state: 'done', by: 'agent' } }),
    card('e', { saved: { state: 'idle', by: 'agent' } })
  ]
  it('groups in the order Needs you · Working · Waiting · Done, and the counts agree', () => {
    expect(groupSessions(cards).map((g) => [g.key, g.items.map((s) => s.chatId).sort()])).toEqual([
      ['needs-you', ['c']],
      ['working', ['a']],
      ['waiting', ['b']],
      ['done', ['d']],
      ['idle', ['e']]
    ])
    expect(
      orderAgents(cards, 'active')
        .map((s) => s.chatId)
        .slice(0, 2)
    ).toEqual(['c', 'a'])
    expect(orderAgents(cards, 'needs').map((s) => s.chatId)).toEqual(['c'])
    expect(
      overviewParts({ total: 5, needsYou: 1, working: 1, waiting: 2, idle: 0, done: 1 }).map(
        (p) => p.label
      )
    ).toEqual(['1 needs you', '1 working', '2 waiting', '1 done'])
    // An older Mac's counts: the rest is idle, as before.
    expect(overviewParts({ total: 5, needsYou: 1, working: 1 }).map((p) => p.label)).toEqual([
      '1 needs you',
      '1 working',
      '3 idle'
    ])
  })
})

// 2026-11-29, "it says it needs me but i cant do anything? wtf": three finished agents sat under an
// amber Needs you with nothing to click. Their real last replies. 2026-11-30: "The needs u should
// show clearly what it needs with options etc only. Just a text question would not count."
import REAL from './fixtures/needs-you-finished-2026-11-29.json'
import { endsOnQuestion, pendingAsk } from './ask-block'

const ASK_REPLY =
  'Yes: the Conductor now watches the load.\n\n```ask\n{"question":"Wire in #129\'s gate myself as soon as it lands on main?","options":[{"label":"Yes, watch main and wire it in","hint":"I\'ll do the board item\'s steps"},{"label":"Leave it on the board"}]}\n```'

/** Where an agent stands after this reply, as main works it out (ask = an open ask block). */
const after2 = (reply: string, extra: Partial<StateInput> = {}): ReturnType<typeof agentStatus> =>
  agentStatus({
    ...base,
    ask: !!pendingAsk(reply),
    saved: { ...judgeReply(reply), by: 'agent' },
    reply,
    ...extra
  })

describe('Needs you = a request with choices, only', () => {
  it.each([
    ['Foldable & iPad: Conductor split view', REAL.foldableSplitView],
    [
      'iPhone transcript jumps on scroll-up (TestFlight "needs your go")',
      REAL.transcriptScrollJump
    ],
    [
      'Agent status: stop marking unfinished as Done (quotes "waiting for your go")',
      REAL.agentStatusDone
    ]
  ])('%s: never amber', (_name, reply) => {
    expect(pendingAsk(reply)).toBeNull()
    expect(after2(reply).state).not.toBe('needs-you')
  })

  it('a finished real report with a DONE line is Done', () => {
    const done = `${REAL.agentStatusDone}\n\nDONE`
    expect(judgeReply(done).state).toBe('done')
    expect(after2(done)).toEqual({ state: 'done' })
  })

  it.each([
    ['Foldable & iPad (iPad landscape not checked)', REAL.foldableSplitView, 'ready', /iPad landscape/],
    // Its TestFlight build still "needs … your go": waits on the person.
    // "needs your go" in passing is no wait on the person any more (rules v9); its unverified
    // TestFlight check still keeps it from Done.
    ['iPhone transcript (TestFlight needs your go)', REAL.transcriptScrollJump, 'ready', /./]
  ])('rules v7: %s with a DONE line is not Done', (_name, reply, state, what) => {
    const s = after2(`${reply}\n\nDONE`)
    expect(s.state).toBe(state)
    expect(s.why).toMatch(what)
  })

  it('a stale "Needs you" note from an earlier turn does not hang on a finished agent', () => {
    expect(
      after2(`${REAL.agentStatusDone}\n\nDONE`, {
        keepNote: 'Needs you: it needs a decision from you'
      })
    ).toEqual({ state: 'done' })
  })

  it('an ask block with choices → Needs you', () => {
    expect(judgeReply(ASK_REPLY).state).toBe('needs-you')
    expect(pendingAsk(ASK_REPLY)!.options.map((o) => o.label)).toEqual([
      'Yes, watch main and wire it in',
      'Leave it on the board'
    ])
    expect(after2(ASK_REPLY).state).toBe('needs-you')
  })

  it('a permission prompt → Needs you, whatever the reply said', () => {
    expect(after2(REAL.foldableSplitView, { approval: true })).toEqual({
      state: 'needs-you',
      why: 'waiting for a permission'
    })
  })

  it.each([
    ['Both layouts work on the branch.\n\nWhich spacing do you want for the cards, 8 or 12 px?'],
    ['I checked the thresholds.\n\nShall I start building it?'],
    ['The draft is ready.\n\nTell me if you want it shorter.'],
    ['Ready on the branch.\n\nNEEDS YOU: your go to release 2.1.4-beta.1']
  ])('a question in plain text only is NOT amber: Waiting · asks you (%s)', (reply) => {
    const s = after2(reply)
    expect(s.state).toBe('waiting')
    expect(s.why).toMatch(/^asks you\b/)
  })

  it('a plain question after a finished report waits for the answer (no DONE line)', () => {
    expect(after2('Merged and pushed to main as 1a2b3c.\n\nShall I cut a beta with it?')).toEqual({
      state: 'waiting',
      why: 'asks you: Shall I cut a beta with it?'
    })
  })

  it('an old saved needs-you whose ask is gone is Waiting with a check link, not amber', () => {
    const s = agentStatus({
      ...base,
      saved: { state: 'needs-you', why: 'waits for your go', by: 'agent' }
    })
    expect(s).toMatchObject({ state: 'waiting', check: 'waits for your go' })
  })

  it('reads a question the reply ends on, not one in the middle, a quoted one or an ask block', () => {
    expect(endsOnQuestion('Done.\n\nShall I cut a beta with it?')).toBe(
      'Shall I cut a beta with it?'
    )
    expect(
      endsOnQuestion('Should it wrap? I tried both.\n\nIt wraps now. Pushed to main.')
    ).toBeNull()
    expect(endsOnQuestion('Its last message says "Ready to ship?"')).toBeNull()
    expect(endsOnQuestion('```ask\n{"question":"x?","options":[{"label":"a"}]}\n```')).toBeNull()
  })
})

describe('hand-set states', () => {
  const hand = (state: 'later' | 'done' | 'idle', note?: string): Partial<StateInput> => ({
    saved: { state, why: `marked ${state} by you`, by: 'person', note }
  })

  it('Later holds while idle, but actual work overrides it', () => {
    const c = (extra: Partial<StateInput>): string =>
      agentStatus({ ...base, ...hand('later', 'still need the iPad check'), ...extra }).state
    expect(c({})).toBe('later')
    expect(c({ background: 2 })).toBe('working')
    expect(c({ keeperPending: true })).toBe('later')
    expect(c({ review: 'reviewing' })).toBe('later')
    expect(c({ keepNote: 'Needs you: x' })).toBe('later')
    expect(c({ unmerged: 3 })).toBe('later')
    expect(c({ ask: true })).toBe('later')
    expect(c({ reply: 'Pushed to main. DONE' })).toBe('later')
  })

  it('stays until a new turn: running, a closed card or an approval still win, a cleared mark is judged again', () => {
    expect(agentState({ ...base, ...hand('later'), generating: true })).toBe('working')
    expect(agentState({ ...base, ...hand('later'), approval: true })).toBe('needs-you')
    expect(agentState({ ...base, ...hand('later'), closed: true })).toBe('closed')
    // The new turn cleared the mark (by agent, idle): the words decide again.
    expect(agentState({ ...base, saved: { state: 'idle', why: '', by: 'agent' } })).toBe('idle')
    expect(agentState({ ...base, saved: { state: 'done', why: '', by: 'agent' } })).toBe('done')
  })

  it('Not finished is Waiting with a plain reason; live work overrides Finished', () => {
    expect(
      agentStatus({
        ...base,
        ...hand('idle', 'n'),
        saved: { state: 'idle', by: 'conductor', note: 'n' }
      })
    ).toEqual({ state: 'waiting', why: 'not finished' })
    expect(agentStatus({ ...base, ...hand('done'), background: 1, unmerged: 2 })).toEqual({
      state: 'working',
      why: '1 background task running'
    })
  })

  it('a judged state is never a mark: a status line DONE still yields to live tasks', () => {
    expect(
      agentState({ ...base, saved: { state: 'done', why: 'x', by: 'agent' }, background: 1 })
    ).toBe('working')
  })

  it('Later sits between Working and Waiting in the list, has its own segment, and reads Waiting/idle on old phones', () => {
    const l = card('l', hand('later'))
    const w = card('w', {})
    const wk = card('wk', { generating: true })
    const n = card('n', { approval: true })
    const d = card('d', { saved: { state: 'done', by: 'agent' } })
    expect(orderAgents([d, w, l, wk, n], 'active').map((x) => x.title)).toEqual([
      'n',
      'wk',
      'l',
      'd',
      'w'
    ])
    expect(orderAgents([d, w, l, wk, n], 'later').map((x) => x.title)).toEqual(['l'])
    expect(groupOf(l)).toBe('later')
    expect(stateLabel(l)).toBe('Later')
    expect(l.status).toBe('idle')
    expect(groupSessions([w, l]).map((g) => g.key)).toEqual(['later', 'idle'])
  })
})

/**
 * Done is honest (rules v5). The person, 2026-11-30: "Sometimes something is not done but then
 * still the agent is marked as done." The cases of that day.
 */
describe('honest Done', () => {
  // #179's report, word for word: it said DONE, then the flashing came back and two items were
  // queued for it (the inline reply, the line smoothing).
  const R179 = [
    'Good, the flash is gone. The fix is commit `004d6021` on main.',
    '',
    'The cause was the sort order. The agents list, the strip at the top and the cards were sorted by last activity, so every message a working agent wrote moved it to the front and re-shuffled everything.',
    '',
    "I've deleted the copy of your stores I tested with. Your recording and the before/after frames are in `.superagent/keep/agents-flash/`.",
    '',
    'DONE'
  ].join('\n')

  it('#182: a short reply to a side remark is not a finished report', () => {
    const reply = 'Yes, the chain-link button is gone on main too.'
    expect(after(reply).state).toBe('idle')
    expect(stateLabel(after('Removed it, pushed to main.'))).toBe('Stopped · no DONE line')
    expect(
      honestDone({ reply, unread: 0, generating: false, background: 0, lastTurn: 'ok' })
    ).toEqual({
      done: false,
      why: 'its latest report has no DONE line'
    })
  })

  it('#179: a DONE report with follow-ups sent after it is not Done', () => {
    expect(stateLabel(after(R179))).toBe('Done')
    expect(stateLabel(after(R179, { unread: 1 }))).toBe('Waiting for it to pick up a new message')
    expect(stateLabel(after(R179, { unread: 2 }))).toBe(
      'Waiting for it to pick up the new messages'
    )
    expect(
      honestDone({ reply: R179, unread: 2, generating: false, background: 0, lastTurn: 'ok' })
    ).toMatchObject({
      done: false,
      why: '2 messages sent to it after its report are not taken up yet'
    })
  })

  it('a background test still running is never Done, whatever the report says', () => {
    expect(after(R179, { background: 1 }).state).toBe('working')
    expect(
      honestDone({ reply: R179, unread: 0, generating: false, background: 1, lastTurn: 'ok' })
    ).toMatchObject({
      done: false
    })
  })

  it('a turn that stopped on an error or a limit is not Done (the saved state says why)', () => {
    expect(stateLabel(card('x', { saved: { state: 'waiting', why: 'stopped on an error', by: 'agent' } }))).toBe(
      'Stopped · stopped on an error'
    )
    expect(stateLabel(card('x', { saved: { state: 'waiting', why: 'stopped on a usage limit', by: 'agent' } }))).toBe(
      'Waiting · stopped on a usage limit'
    )
    expect(
      honestDone({ reply: R179, unread: 0, generating: false, background: 0, lastTurn: 'limit' })
    ).toMatchObject({
      done: false,
      why: 'its last turn stopped on a usage limit'
    })
    expect(
      honestDone({ reply: R179, unread: 0, generating: false, background: 0, lastTurn: 'error' })
    ).toMatchObject({
      done: false
    })
  })

  it('Done when every condition holds', () => {
    expect(
      honestDone({ reply: R179, unread: 0, generating: false, background: 0, lastTurn: 'ok' })
    ).toEqual({ done: true })
  })

  it('a new message to a Done agent: Waiting at once, then Working once it starts', () => {
    // main saves "a new message" on the user event; agentStatus shows it until the turn starts.
    expect(
      stateLabel(card('x', { saved: { state: 'waiting', why: 'a new message', by: 'agent' } }))
    ).toBe('Waiting for it to pick up a new message')
    expect(
      card('x', {
        saved: { state: 'waiting', why: 'a new message', by: 'agent' },
        generating: true
      }).state
    ).toBe('working')
  })
})

describe('sub-agents running after its turn ended (#133, 2026-11-30)', () => {
  const reply =
    "Understood. I'm favouring thoroughness over speed. Nine auditors are running in parallel."
  const saved = { state: 'waiting' as const, why: 'the 9 audit agents', by: 'agent' as const }

  it('is Working, not Waiting, while its sub-agents run', () => {
    const s = agentStatus({ ...base, background: 9, subAgents: 9, saved, reply })
    expect(s.state).toBe('working')
    expect(s.why).toBe('9 sub-agents running')
  })
  it('a live background build outranks a stale build-slot report', () => {
    const s = agentStatus({
      ...base,
      background: 1,
      subAgents: 0,
      saved: { state: 'waiting', why: 'build slot' }
    })
    expect(s.state).toBe('working')
    expect(stateLabel({ status: 'idle', state: s.state, stateWhy: s.why })).toBe(
      'Working · 1 background task running'
    )
  })
  it('actual child activity outranks a stale hand mark', () => {
    const s = agentStatus({
      ...base,
      background: 2,
      subAgents: 2,
      saved: { state: 'later', by: 'person' }
    })
    expect(s.state).toBe('working')
  })
  it('an approval still needs you, a closed agent stays closed', () => {
    expect(agentStatus({ ...base, approval: true, background: 2, subAgents: 2 }).state).toBe(
      'needs-you'
    )
    expect(agentStatus({ ...base, closed: true, background: 2, subAgents: 2 }).state).toBe('closed')
  })
})

describe('a wait names what it waits on in plain words', () => {
  it.each([
    ['build slot', 'Waiting for a build slot'],
    ['a reply', 'Waiting for a reply'],
    ['your answer', 'Waiting for your reply'],
    ['CI', 'Waiting for CI'],
    ['the 9 audit agents', 'Waiting for the 9 audit agents'],
    ['CI on the MR', 'Waiting for CI on the MR'],
    ['a new message', 'Waiting for it to pick up a new message'],
    ['Conductor nudge', 'Waiting for Conductor to send it on'],
    ['not finished', 'Waiting · stopped before finishing'],
    ['', 'Waiting · stopped before finishing']
  ])('%s → %s', (why, label) => {
    expect(stateLabel({ status: 'idle', state: 'waiting', stateWhy: why })).toBe(label)
  })
})

describe('#268 (2026-12-15): a message it has not taken up never hides what it waits on', () => {
  const reply = 'Fix is on main.\n\nWAITING ON Xcode Cloud build of main 871de8d'
  it('says the real wait, not "a new message"', () => {
    const s = after2(reply, { unread: 1 })
    expect(s.state).toBe('waiting')
    expect(s.why).toContain('Xcode Cloud build of main 871de8d')
  })
  it('without a named wait it still says it has a message to pick up', () => {
    expect(after2('Done: nothing is left.\n\nDONE', { unread: 1 }).why).toBe('a new message')
  })
})
