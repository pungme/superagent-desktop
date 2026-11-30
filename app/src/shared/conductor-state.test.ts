import { describe, it, expect } from 'vitest'
import {
  agentState,
  agentStatus,
  judgeReply,
  legacyStatus,
  statusLine,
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
    expect(judgeReply(BADGE_REPLY)).toMatchObject({ state: 'waiting', why: 'your answer' })
    // Only the proposal, nothing asked: Waiting for your go, never amber with nothing to click.
    expect(judgeReply(BADGE_SUMMARY)).toMatchObject({ state: 'waiting', why: 'your go' })
    // Conductor's "Needs you" note alone has no action for the card: Waiting, with a check link.
    const c = agentStatus({
      ...base,
      keepNote: 'Needs you: it needs a decision from you',
      saved: { state: 'idle', why: 'not finished', by: 'agent' }
    })
    expect(c).toMatchObject({ state: 'waiting', check: 'it needs a decision from you' })
  })

  it('monitoring: builds running → Waiting · build, with or without the background task', () => {
    expect(judgeReply(MONITORING_REPLY)).toMatchObject({ state: 'waiting', why: 'build' })
    expect(stateLabel(after(MONITORING_REPLY))).toBe('Waiting · build')
    expect(after(MONITORING_REPLY, { background: 2 }).state).toBe('waiting')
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
    expect(stateLabel(c)).toBe(`Waiting · ${why}`)
    expect(groupOf(c)).not.toBe('done')
  })

  it('#136: committed on its branch, finished otherwise → Done · not on main yet', () => {
    const c = after(
      'Committed on fix/topic-icons (3 commits). Typecheck and vitest pass.\n\nDONE',
      {
        unmerged: 3
      }
    )
    expect(c.state).toBe('done')
    expect(stateLabel(c)).toBe('Done · not on main yet')
  })

  it('#136: committed on its branch but not finished → Waiting', () => {
    expect(after('Committed on its branch. Running the e2e next:', { unmerged: 3 }).state).toBe(
      'waiting'
    )
  })
})

describe('each Waiting signal on its own', () => {
  const finished = { state: 'done' as const, by: 'agent' as const }
  it('a live background task or Monitor: never Done, whatever the words', () => {
    const c = card('x', { saved: finished, background: 1, reply: 'Pushed to main.' })
    expect(c.state).toBe('waiting')
    expect(c.stateWhy).toBe('background task')
    expect(
      card('x', { saved: finished, background: 1, reply: 'Watching the e2e run.' }).stateWhy
    ).toBe('e2e run')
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
    expect(stateLabel(c)).toBe('Waiting · Conductor nudge')
    expect(card('x', { saved: finished, keeperPending: true }).state).toBe('waiting')
  })
  it('a review running, or fixes asked for', () => {
    expect(card('x', { saved: finished, review: 'reviewing' }).state).toBe('waiting')
    expect(card('x', { saved: finished, review: 'needs-fixes' }).state).toBe('waiting')
  })
  it('stopped short, or never judged: Waiting · not finished, never Done', () => {
    expect(stateLabel(card('x', { saved: { state: 'idle', by: 'agent' } }))).toBe(
      'Waiting · not finished'
    )
    expect(card('x', { saved: null }).state).toBe('waiting')
    // From an older Mac (status only): its "idle" is Waiting too.
    expect(groupOf({ status: 'idle' })).toBe('waiting')
  })
})

describe('truly done', () => {
  it.each([
    'The fix is live on manager.wepush.com.',
    'Pushed to main (9ef017f3). Typecheck, vitest and the Conductor e2e pass.',
    '**Removed:** the bars under every card. PR #118 is merged and deployed.',
    'Committed and pushed to `marketing`.',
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
    ['Merged. Want me to cut a beta too?', 'done'],
    [
      '**Prod: waiting for your go.** The clean branches are ready.\n\nUser flow: skipped — backend only.',
      'waiting'
    ],
    ['Deployed to Hetzner dev; the deploy is still building (10–15 minutes).', 'waiting'],
    ['My chat id is c69eaae4, and it is now renamed.', 'idle'],
    ['', 'idle']
  ])('%s → %s', (reply, want) => {
    expect(judgeReply(reply).state).toBe(want)
    // A reply judged idle shows as Waiting, never Done.
    if (want === 'idle') expect(after(reply).state).toBe('waiting')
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
      ['waiting', ['b', 'e']],
      ['done', ['d']]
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
  ])('%s: finished → Done', (_name, reply) => {
    expect(pendingAsk(reply)).toBeNull()
    expect(judgeReply(reply).state).toBe('done')
    expect(after2(reply)).toEqual({ state: 'done' })
  })

  it('a stale "Needs you" note from an earlier turn does not hang on a finished agent', () => {
    expect(
      after2(REAL.foldableSplitView, { keepNote: 'Needs you: it needs a decision from you' })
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
  ])('a question in plain text only is NOT amber: Waiting · your answer (%s)', (reply) => {
    const s = after2(reply)
    expect(s.state).toBe('waiting')
    expect(s.why).toBe('your answer')
  })

  it('a plain question after a finished report is just Done', () => {
    expect(after2('Merged and pushed to main as 1a2b3c.\n\nShall I cut a beta with it?')).toEqual({
      state: 'done'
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

  it('Later holds against everything the automatic logic says', () => {
    const c = (extra: Partial<StateInput>): string =>
      agentStatus({ ...base, ...hand('later', 'still need the iPad check'), ...extra }).state
    expect(c({})).toBe('later')
    expect(c({ background: 2 })).toBe('later')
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
    expect(agentState({ ...base, saved: { state: 'idle', why: '', by: 'agent' } })).toBe('waiting')
    expect(agentState({ ...base, saved: { state: 'done', why: '', by: 'agent' } })).toBe('done')
  })

  it('Not finished is Waiting with a plain reason, Finished is Done even with live tasks', () => {
    expect(
      agentStatus({
        ...base,
        ...hand('idle', 'n'),
        saved: { state: 'idle', by: 'conductor', note: 'n' }
      })
    ).toEqual({ state: 'waiting', why: 'not finished' })
    expect(agentStatus({ ...base, ...hand('done'), background: 1, unmerged: 2 })).toEqual({
      state: 'done'
    })
  })

  it('a judged state is never a mark: a status line DONE still yields to live tasks', () => {
    expect(
      agentState({ ...base, saved: { state: 'done', why: 'x', by: 'agent' }, background: 1 })
    ).toBe('waiting')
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
      'w',
      'd'
    ])
    expect(orderAgents([d, w, l, wk, n], 'later').map((x) => x.title)).toEqual(['l'])
    expect(groupOf(l)).toBe('later')
    expect(stateLabel(l)).toBe('Later')
    expect(l.status).toBe('idle')
    expect(groupSessions([w, l]).map((g) => g.key)).toEqual(['later', 'waiting'])
  })
})
