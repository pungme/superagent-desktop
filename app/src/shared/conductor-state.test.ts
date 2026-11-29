import { describe, it, expect } from 'vitest'
import {
  agentState,
  judgeReply,
  legacyStatus,
  statusLine,
  type StateInput
} from './conductor-state'
import { groupSessions, orderAgents, type ConductorSession } from './conductor'
import { overviewParts } from './conductor-overview'

const base: StateInput = {
  closed: false,
  approval: false,
  ask: false,
  generating: false,
  background: 0
}

/** A card as main builds it: the state from agentState, the legacy status beside it. */
function card(
  title: string,
  summary: string,
  input: Partial<StateInput>,
  extra: Partial<ConductorSession> = {}
): ConductorSession {
  const state = agentState({ ...base, ...input })
  return {
    chatId: title,
    title,
    ticket: 100,
    summary,
    status: legacyStatus(state),
    state,
    updatedAt: 1,
    ...extra
  }
}

// The two cards from the bug report (wepush, 2026-11-29): both sat under DONE with a green dot.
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

describe('the reported cards are not Done', () => {
  it('Recommendation score badge (WD-231): a proposal awaiting a go, flagged by Conductor → Needs you', () => {
    expect(judgeReply(BADGE_REPLY).state).toBe('needs-you')
    // Its summary line alone is a proposal too.
    expect(judgeReply(BADGE_SUMMARY).state).toBe('needs-you')
    // The amber "Needs you: it needs a decision from you" line moves the card, whatever the reply said.
    const c = card('WD-231 Recommendation score badge', BADGE_SUMMARY, {
      keepNote: 'Needs you: it needs a decision from you',
      saved: { state: 'idle', by: 'agent' }
    })
    expect(c.state).toBe('needs-you')
    const groups = groupSessions([c])
    expect(groups.map((g) => g.key)).toEqual(['needs-you'])
    expect(groups.find((g) => g.key === 'done')).toBeUndefined()
  })

  it('monitoring: builds running that it waits on → Waiting, or Working while its background task is live', () => {
    const j = judgeReply(MONITORING_REPLY)
    expect(j.state).toBe('waiting')
    expect(
      card('monitoring', MONITORING_REPLY, { saved: { state: j.state, by: 'agent' } }).state
    ).toBe('waiting')
    expect(
      card('monitoring', MONITORING_REPLY, {
        saved: { state: j.state, by: 'agent' },
        background: 2
      }).state
    ).toBe('working')
  })

  it('an idle agent with a summary is no longer Done by itself', () => {
    const c = card('x', 'I looked at the logs.', { saved: null })
    expect(c.state).toBe('idle')
    // From an older Mac (no state): the plain status, never Done.
    expect(groupSessions([{ ...c, state: undefined, status: 'idle' }])[0].key).toBe('idle')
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
  })

  it('a mark by the person or Conductor is Done until it works again', () => {
    expect(card('x', '', { saved: { state: 'done', by: 'person' } }).state).toBe('done')
    expect(card('x', '', { saved: { state: 'done', by: 'conductor' } }).state).toBe('done')
    // Working again outranks the mark.
    expect(card('x', '', { saved: { state: 'done', by: 'person' }, generating: true }).state).toBe(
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
    ['Opened the MR. Waiting for Zoltan to review it.', 'waiting'],
    ['My chat id is c69eaae4, and it is now renamed.', 'idle'],
    ['', 'idle']
  ])('%s → %s', (reply, want) => {
    expect(judgeReply(reply).state).toBe(want)
  })

  it('an ask block is Needs you', () => {
    expect(
      judgeReply('Which way?\n\n```ask\n{"question":"Merge?","options":[{"label":"Yes"}]}\n```')
        .state
    ).toBe('needs-you')
  })

  it('a review running or failed keeps a finished report out of Done', () => {
    expect(
      card('x', '', { saved: { state: 'done', by: 'agent' }, review: 'reviewing' }).state
    ).toBe('waiting')
    expect(
      card('x', '', { saved: { state: 'done', by: 'agent' }, review: 'needs-fixes' }).state
    ).toBe('idle')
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
    expect(statusLine('Status: waiting on CI')?.why).toBe('waiting on CI')
    expect(judgeReply('Want me to go on?\n\nWAITING ON the notarization')).toMatchObject({
      state: 'waiting',
      why: 'waiting on the notarization'
    })
    // "Done." inside the prose is not the marker.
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
    expect(agentState({ ...base, saved: done, keepNote: 'Stopped: it kept stopping' })).toBe('done')
  })

  it('older phones still get a four-value status', () => {
    expect(legacyStatus('waiting')).toBe('idle')
    expect(legacyStatus('done')).toBe('idle')
    expect(legacyStatus('needs-you')).toBe('needs-you')
  })
})

describe('every surface reads the same states', () => {
  const cards = [
    card('a', '', { generating: true }),
    card('b', '', { saved: { state: 'waiting', by: 'agent' } }),
    card('c', '', { keepNote: 'Needs you: it needs a decision from you' }),
    card('d', '', { saved: { state: 'done', by: 'agent' } }),
    card('e', '', { saved: { state: 'idle', by: 'agent' } })
  ]
  it('list groups, card order, fleet counts and the sidebar line agree', () => {
    expect(groupSessions(cards).map((g) => [g.key, g.items.map((s) => s.chatId)])).toEqual([
      ['needs-you', ['c']],
      ['working', ['a']],
      ['waiting', ['b']],
      ['idle', ['e']],
      ['done', ['d']]
    ])
    expect(
      orderAgents(cards, 'active')
        .slice(0, 3)
        .map((s) => s.chatId)
    ).toEqual(['c', 'a', 'b'])
    expect(orderAgents(cards, 'needs').map((s) => s.chatId)).toEqual(['c'])
    expect(
      overviewParts({ total: 5, needsYou: 1, working: 1, waiting: 1, idle: 1, done: 1 }).map(
        (p) => p.label
      )
    ).toEqual(['1 needs you', '1 working', '1 waiting', '1 idle', '1 done'])
  })
})
