import { describe, it, expect } from 'vitest'
import { agentStatus, isActive, type StateInput } from './conductor-state'
import { stateLabel, buildManifest, type ConductorSession } from './conductor'
import { legacyStatus } from './conductor-state'

/**
 * One table for every real situation an agent can be in. `agentStatus` is the only judge: the card,
 * the stall detector, the watches, the Active count, conductor_verify and the phone all read it
 * (and `isActive` for "is anything running"). A running agent is never Waiting (#133, 2026-11-30).
 */
const base: StateInput = {
  closed: false,
  approval: false,
  ask: false,
  generating: false,
  background: 0
}
const handLater = { state: 'later' as const, by: 'person' as const }
const waitingCI = { state: 'waiting' as const, why: 'CI', by: 'agent' as const }
const doneSaved = { state: 'done' as const, why: 'status line: DONE', by: 'agent' as const }

const CASES: [string, Partial<StateInput>, string, string | null][] = [
  // name, input, state, chip (null = not checked)
  ['turn running', { generating: true }, 'working', 'Working'],
  [
    'tool running (long Bash, turn open, a task live)',
    { generating: true, background: 1, saved: waitingCI },
    'working',
    'Working'
  ],
  [
    'sub-agents running after its turn ended (#133)',
    {
      background: 9,
      subAgents: 9,
      saved: { state: 'waiting', why: 'the 9 audit agents', by: 'agent' }
    },
    'working',
    'Working · 9 sub-agents running'
  ],
  [
    'one sub-agent running',
    { background: 1, subAgents: 1, saved: waitingCI },
    'working',
    'Working · 1 sub-agent running'
  ],
  [
    'sub-agents running and a message queued behind',
    { background: 2, subAgents: 2, unread: 1, saved: doneSaved },
    'working',
    'Working · 2 sub-agents running'
  ],
  [
    'just resumed after a nudge',
    { generating: true, keeperPending: true, saved: waitingCI },
    'working',
    'Working'
  ],
  [
    'just resumed after a limit switch',
    {
      generating: true,
      keepNote: 'Stopped: usage limit',
      saved: { state: 'waiting', why: 'usage limit', by: 'agent' }
    },
    'working',
    'Working'
  ],
  [
    'background build only, nothing else',
    { background: 1, saved: { state: 'waiting', why: 'build', by: 'agent' } },
    'working',
    'Working · 1 background task running'
  ],
  [
    'background task with no reason saved',
    { background: 1, subAgents: 0, reply: 'Started it.' },
    'working',
    'Working · 1 background task running'
  ],
  [
    'waiting for a build slot',
    { saved: { state: 'waiting', why: 'build slot', by: 'agent' } },
    'waiting',
    'Waiting for a build slot'
  ],
  [
    'Conductor about to nudge',
    { keeperPending: true, saved: waitingCI },
    'waiting',
    'Waiting for Conductor to send it on'
  ],
  [
    'queued message, turn not started',
    { unread: 1, saved: doneSaved },
    'waiting',
    'Waiting for it to pick up a new message'
  ],
  ['stopped short, no saved reason', {}, 'waiting', 'Waiting · stopped before finishing'],
  [
    'asked in text',
    { saved: { state: 'waiting', why: 'your answer', by: 'agent' } },
    'waiting',
    'Waiting for your reply'
  ],
  ['finished with a DONE line', { saved: doneSaved }, 'done', 'Done'],
  [
    // Done-done means on main (rules v7, 2026-12-01).
    'finished, commits not on main',
    { saved: doneSaved, unmerged: 2 },
    'waiting',
    'Waiting · not on main yet'
  ],
  ['ask block open', { ask: true }, 'needs-you', 'Needs you'],
  ['approval open, turn running', { approval: true, generating: true }, 'needs-you', null],
  [
    'hand-set Later, sub-agents running',
    { background: 1, subAgents: 1, saved: handLater },
    'working',
    'Working · 1 sub-agent running'
  ],
  ['hand-set Later, idle', { saved: handLater }, 'later', 'Later'],
  [
    'hand-set Later but a new turn is running',
    { generating: true, saved: handLater },
    'working',
    'Working'
  ],
  ['closed with sub-agents', { closed: true, background: 3, subAgents: 3 }, 'closed', null]
]

describe('agent state, one table', () => {
  it.each(CASES)('%s', (_n, input, state, chip) => {
    const s = agentStatus({ ...base, ...input })
    expect(s.state).toBe(state)
    const session = {
      chatId: 'audit',
      title: 'Audit',
      status: legacyStatus(s.state),
      state: s.state,
      stateWhy: s.why
    } as ConductorSession
    // The prompt's state block and the phone's legacy status agree with the card label.
    if (s.state !== 'closed')
      expect(
        buildManifest({
          project: 'real project',
          routing: 'auto',
          sessions: [session],
          unlinked: []
        })
      ).toContain(stateLabel(session))
    if (state === 'working') expect(session.status).toBe('working')
    if (chip) expect(stateLabel({ status: 'idle', state: s.state, stateWhy: s.why })).toBe(chip)
  })

  it('anything running is never Waiting, Done or Later while actual activity continues', () => {
    for (const generating of [true, false])
      for (const subAgents of [0, 2])
        for (const saved of [
          undefined,
          waitingCI,
          doneSaved,
          { state: 'idle' as const, by: 'agent' as const }
        ])
          for (const unread of [0, 1])
            for (const keeperPending of [false, true]) {
              const i = {
                ...base,
                generating,
                subAgents,
                background: subAgents,
                saved,
                unread,
                keeperPending
              }
              const s = agentStatus(i)
              if (isActive(i)) expect(s.state, JSON.stringify(i)).toBe('working')
              else expect(s.state).not.toBe('working')
            }
  })
})
