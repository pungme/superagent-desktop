import { describe, it, expect } from 'vitest'
import {
  MAX_IDLE_STRIKES,
  MAX_NUDGES_PER_RUN,
  decide,
  freshRun,
  judgeIdle
} from './conductor-keepgoing'

const kind = (t: string, o = {}): string => judgeIdle(t, o).kind

describe('judgeIdle: is the job finished, does it need the person, or did it stop early?', () => {
  it('sends on a "want me to continue?"', () => {
    expect(
      kind('I fixed the header and the footer. Want me to continue with the settings page?')
    ).toBe('continue')
    expect(kind('Step 2 of 4 is in. Shall I proceed to step 3?')).toBe('continue')
    expect(kind('Paused here. Let me know if you would like me to keep going.')).toBe('continue')
  })

  it('sends on a question it could answer itself', () => {
    const v = judgeIdle('The tests live in two folders. Should I put the new one in src/test?')
    expect(v.kind).toBe('continue')
    // It may settle what the task settles, never the person's question (2026-12-01, #124).
    expect(v.kind === 'continue' && v.nudge).toContain('settle it')
    expect(v.kind === 'continue' && v.nudge).toContain('do NOT answer it yourself')
    expect(v.kind === 'continue' && v.nudge).not.toContain('pick the most reasonable option')
  })

  it('sends on "next I will…" with the list unfinished', () => {
    expect(kind('Updated the schema. Next I will wire the API and add the tests.')).toBe('continue')
  })

  it('leaves a finished job alone, even when it offers an extra', () => {
    expect(kind('Done. The header no longer wraps and all tests pass.')).toBe('finished')
    expect(kind('All done and pushed. I can also add a dark mode variant if you like.')).toBe(
      'finished'
    )
    expect(kind('Finished: merged and deployed. Anything else?')).toBe('finished')
  })

  it('does not push on a decision, a permission, a payment or missing credentials', () => {
    for (const t of [
      'Which one do you prefer: Stripe or Paddle?',
      'I need your API key for the mail provider to continue. Want me to continue once you send it?',
      'I need your approval to delete the production database before going on.',
      'This needs a paid plan, so I need you to confirm the payment first.',
      'The login needs a two-factor code. Please give me the verification code.',
      'Permission denied writing to /etc. I need your permission to continue.'
    ])
      expect(kind(t), t).toBe('needs-person')
  })

  it('an open approval dialog is always the person', () => {
    expect(kind('Want me to continue?', { hasOpenApproval: true })).toBe('needs-person')
  })

  it('does nothing when it cannot tell', () => {
    expect(kind('')).toBe('unsure')
    expect(kind('Here is the summary of the header work.')).toBe('unsure')
  })
})

describe('decide: the limits', () => {
  const cont = judgeIdle('Want me to continue?')
  const turn = (
    tools = 3,
    reply = 'Did a step ' + Math.random()
  ): { tools: number; reply: string } => ({
    tools,
    reply
  })

  it('nudges, prefixed so the session shows who wrote it', () => {
    const d = decide(freshRun(), cont, turn())
    expect(d.act).toBe('nudge')
    expect(d.act === 'nudge' && d.text).toMatch(/^\[Conductor\] Yes, continue/)
  })

  it('caps the nudges in one run', () => {
    const run = freshRun()
    for (let i = 0; i < MAX_NUDGES_PER_RUN; i++)
      expect(decide(run, cont, turn(2, `step ${'x'.repeat(i)}`)).act).toBe('nudge')
    const d = decide(run, cont, turn(2, 'one more'))
    expect(d).toMatchObject({ act: 'stop', reason: 'limit' })
  })

  it('stops a loop: nudged turns that do nothing', () => {
    const run = freshRun()
    expect(decide(run, cont, turn(0, 'ok')).act).toBe('nudge')
    for (let i = 1; i < MAX_IDLE_STRIKES; i++)
      expect(decide(run, cont, turn(0, 'ok ' + 'y'.repeat(i))).act).toBe('nudge')
    expect(decide(run, cont, turn(0, 'ok zzz'))).toMatchObject({ act: 'stop', reason: 'loop' })
  })

  it('stops a loop: the same words again, even with tools', () => {
    const run = freshRun()
    decide(run, cont, turn(1, 'Still waiting. Want me to continue?'))
    decide(run, cont, turn(1, 'Still waiting. Want me to continue?'))
    expect(decide(run, cont, turn(1, 'Still waiting. Want me to continue?')).act).toBe('stop')
  })

  it('progress resets the strikes', () => {
    const run = freshRun()
    decide(run, cont, turn(0, 'a'))
    decide(run, cont, turn(0, 'b'))
    expect(run.strikes).toBe(1)
    decide(run, cont, turn(5, 'c'))
    expect(run.strikes).toBe(0)
  })

  it('tells the person about a block, and sends nothing', () => {
    const d = decide(freshRun(), judgeIdle('I need your password to continue.'), turn())
    expect(d.act).toBe('tell')
  })

  it('does nothing for a finished job', () => {
    expect(decide(freshRun(), judgeIdle('All done.'), turn()).act).toBe('none')
  })
})
