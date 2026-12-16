import { describe, expect, it } from 'vitest'
import { pollOf, pollWhy, pollStillWhy } from './bg-poll'
import { agentStatus, isActive, waitPhrase, type StateInput } from './conductor-state'

/** WD-549's real tasks (2026-12-16, data copy): it had submitted to both stores and only polled Apple. */
const WD549_LOOP = {
  kind: 'local_bash',
  description: 'Poll iOS review state every 20 min until it changes',
  command:
    'cd /Users/pungme/HOBBY/wepush/.superagent/asc && for i in 1 2 3 4 5; do sleep 1200; s=$(python3 poll864.py 1); echo "$s"; case "$s" in *WAITING_FOR_REVIEW*) ;; *) break;; esac; done'
}
const WD549_ONCE = {
  kind: 'local_bash',
  description: 'Check iOS review state again in 20 minutes',
  command: 'cd /Users/pungme/HOBBY/wepush/.superagent/asc && python3 poll864.py 12'
}

describe('pollOf', () => {
  it('reads WD-549 polls as waits on Apple', () => {
    expect(pollOf(WD549_LOOP)).toEqual({ on: 'Apple review', every: 'every 20 min' })
    expect(pollOf(WD549_ONCE)).toEqual({ on: 'Apple review', every: 'again in 20 min' })
  })

  it('knows CI watches, deploy polls and Play review', () => {
    expect(pollOf({ description: 'Watch CI', command: 'gh run watch 123 --exit-status' })?.on).toBe('CI')
    expect(pollOf({ description: 'Wait for prod deploy', command: 'while true; do sleep 300; curl -s x; done' })).toEqual({
      on: 'the deploy',
      every: 'every 5 min'
    })
    expect(pollOf({ description: 'Check Play Console review every 30 minutes' })?.on).toBe('Google Play review')
  })

  it('never calls real work a poll', () => {
    expect(pollOf({ kind: 'local_agent', description: 'Poll every 20 min' })).toBeNull()
    expect(pollOf({ description: 'Build and wait', command: 'sleep 120; xcodebuild -scheme App build' })).toBeNull()
    expect(pollOf({ description: 'Run e2e', command: 'npx playwright test' })).toBeNull()
    expect(pollOf({ description: 'Dev server', command: 'npm run dev' })).toBeNull()
    // A short settle is not a poll.
    expect(pollOf({ description: 'Let it load', command: 'sleep 6; curl -s localhost:3000' })).toBeNull()
    expect(pollOf({ description: 'Tail the log', command: 'tail -f app.log' })).toBeNull()
  })

  it('says it in plain words', () => {
    const p = [pollOf(WD549_LOOP)!]
    expect(pollWhy(p)).toBe('Apple review, checks every 20 min')
    expect(waitPhrase(pollWhy(p))).toBe('for Apple review, checks every 20 min')
    expect(pollStillWhy(p)).toBe('still checks Apple review every 20 min')
  })
})

describe('an agent whose only activity is a poll', () => {
  const base: StateInput = {
    closed: false,
    approval: false,
    ask: false,
    generating: false,
    background: 1,
    subAgents: 0,
    polls: [pollOf(WD549_LOOP)!],
    saved: { state: 'ready', why: 'Android 8.6.4 waits for your Publish click', by: 'agent' }
  }

  it('is Waiting with the reason, not Working (was: Working · 1 background task running)', () => {
    expect(agentStatus({ ...base, polls: [] })).toEqual({ state: 'working', why: '1 background task running' })
    expect(agentStatus(base)).toEqual({ state: 'waiting', why: 'Apple review, checks every 20 min' })
  })

  it('a Done mark holds and says the check goes on', () => {
    for (const by of ['conductor', 'person'] as const)
      expect(agentStatus({ ...base, saved: { state: 'done', by } })).toEqual({
        state: 'done',
        why: 'still checks Apple review every 20 min'
      })
  })

  it('is still alive for sleep, close and honest-Done', () => {
    expect(isActive(base)).toBe(true)
  })

  it('real work beside the poll is still Working', () => {
    expect(agentStatus({ ...base, background: 2 })).toEqual({ state: 'working', why: '1 background task running' })
    expect(agentStatus({ ...base, background: 2, subAgents: 1 }).state).toBe('working')
    expect(agentStatus({ ...base, generating: true }).state).toBe('working')
  })

  it('an open ask still comes first', () => {
    expect(agentStatus({ ...base, ask: true }).state).toBe('needs-you')
  })
})
