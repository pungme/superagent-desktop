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
  it('Recommendation score badge (WD-231): a proposal awaiting a go, flagged by Conductor → Needs you', () => {
    expect(judgeReply(BADGE_REPLY).state).toBe('needs-you')
    expect(judgeReply(BADGE_SUMMARY).state).toBe('needs-you')
    // The amber "Needs you: it needs a decision from you" line moves the card, whatever the reply said.
    const c = card('WD-231 Recommendation score badge', {
      keepNote: 'Needs you: it needs a decision from you',
      saved: { state: 'idle', by: 'agent' }
    })
    expect(c.state).toBe('needs-you')
    expect(groupSessions([c]).map((g) => g.key)).toEqual(['needs-you'])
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
    ['Merged. Want me to cut a beta too?', 'needs-you'],
    [
      '**Prod: waiting for your go.** The clean branches are ready.\n\nUser flow: skipped — backend only.',
      'needs-you'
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
    card('c', { keepNote: 'Needs you: it needs a decision from you' }),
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
