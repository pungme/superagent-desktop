import { describe, it, expect } from 'vitest'
import {
  nextRunAt,
  runOnBestAccount,
  skippedText,
  AFTER_RESET_MS,
  type Attempt,
  type RoutineAccount
} from './routine-accounts'
import type { RoutineStep } from './agent-backend'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 2, 9, 0, 0)

function acct(id: string, over: Partial<RoutineAccount> = {}): RoutineAccount {
  return {
    id,
    name: `${id}@x.com`,
    limitedUntil: null,
    needsAuth: null,
    usage: null,
    isDefault: false,
    ...over
  }
}
const text = (t: string): RoutineStep => ({ kind: 'text', text: t })
const done = (summary = 'Checked 3 pages'): Attempt => ({
  ok: true,
  summary,
  steps: [text(summary)],
  tokens: 10
})
const weekly = (until: number): Attempt => ({
  ok: false,
  summary: "You've hit your weekly limit",
  steps: [text('partial')],
  tokens: 5,
  limit: { until, window: 'weekly limit' },
  sessionId: 'sess-1'
})

/** A fake store of accounts: markLimited sets limitedUntil like the real one. */
function world(list: RoutineAccount[], attempts: (a: RoutineAccount, n: number) => Attempt) {
  const calls: { account: string; resume: unknown }[] = []
  let n = 0
  return {
    calls,
    run: () =>
      runOnBestAccount({
        accounts: () => list,
        now: () => NOW,
        tz: 'Europe/Berlin',
        markLimited: (id, until) => {
          const a = list.find((x) => x.id === id)!
          a.limitedUntil = until ?? NOW + 5 * HOUR
          return a.limitedUntil
        },
        attempt: async (account, resume) => {
          calls.push({ account: account.id, resume })
          return attempts(account, n++)
        }
      })
  }
}

describe('a routine run picks its account before it starts', () => {
  it('skips an account known to be out and runs on the next one', async () => {
    const list = [acct('a', { isDefault: true, limitedUntil: NOW + HOUR }), acct('b')]
    const w = world(list, () => done())
    const r = await w.run()
    expect(r.ok).toBe(true)
    expect(w.calls.map((c) => c.account)).toEqual(['b'])
  })

  it('skips an account near its limit when another has clearly more room', async () => {
    const usage = (percent: number) => ({
      windows: [{ label: 'week', percent, resetsAt: null }],
      at: NOW
    })
    const list = [acct('a', { isDefault: true, usage: usage(97) }), acct('b', { usage: usage(10) })]
    const w = world(list, () => done())
    await w.run()
    expect(w.calls.map((c) => c.account)).toEqual(['b'])
  })

  it('a limit at the start (the account is not known to be out) switches and carries on, no failure', async () => {
    const list = [acct('a', { isDefault: true }), acct('b')]
    const w = world(list, (a) =>
      a.id === 'a' ? { ...weekly(NOW + 3 * HOUR), steps: [], sessionId: null } : done()
    )
    const r = await w.run()
    expect(r.ok).toBe(true)
    expect(r.skipped).toBeUndefined()
    expect(w.calls.map((c) => c.account)).toEqual(['a', 'b'])
    // nothing to resume: the second account runs the routine's own prompt
    expect(w.calls[1].resume).toBeNull()
  })
})

describe('a limit mid-run', () => {
  it('switches to the best account, resumes the same conversation and logs one quiet line', async () => {
    const list = [acct('a', { isDefault: true }), acct('b')]
    const w = world(list, (a) => (a.id === 'a' ? weekly(NOW + 3 * HOUR) : done('All good')))
    const r = await w.run()
    expect(r.ok).toBe(true)
    expect(r.summary).toBe('All good')
    expect(w.calls[1].resume).toMatchObject({ sessionId: 'sess-1' })
    expect(list[0].limitedUntil).toBe(NOW + 3 * HOUR)
    const notes = r.steps.filter((s) => s.kind === 'text' && s.text.startsWith('↻'))
    expect(notes).toHaveLength(1)
    expect((notes[0] as { text: string }).text).toContain(
      'Switched to b@x.com (a@x.com hit its weekly limit'
    )
    // steps of both attempts are kept, tokens add up
    expect(r.steps.map((s) => (s as { text?: string }).text)).toEqual([
      'partial',
      expect.stringContaining('↻'),
      'All good'
    ])
    expect(r.tokens).toBe(15)
  })

  it('a model-only limit or a plain failure stays a failure and never switches', async () => {
    const list = [acct('a', { isDefault: true }), acct('b')]
    const w = world(list, () => ({ ...weekly(NOW + HOUR), limit: { until: null, model: 'opus' } }))
    const r = await w.run()
    expect(r.ok).toBe(false)
    expect(w.calls).toHaveLength(1)
    const w2 = world([acct('a'), acct('b')], () => ({
      ok: false,
      summary: 'Timed out',
      steps: [],
      tokens: 0
    }))
    expect((await w2.run()).skipped).toBeUndefined()
  })
})

describe('every account out', () => {
  it('at the start: nothing runs and the run is skipped with the earliest reset', async () => {
    const list = [
      acct('a', { limitedUntil: NOW + 6 * HOUR }),
      acct('b', { limitedUntil: NOW + 3 * HOUR })
    ]
    const w = world(list, () => done())
    const r = await w.run()
    expect(w.calls).toHaveLength(0)
    expect(r.ok).toBe(false)
    expect(r.skipped).toEqual({ until: NOW + 3 * HOUR })
    expect(r.summary).toBe(
      `All accounts out · next try after ${skippedText(NOW + 3 * HOUR, NOW, 'Europe/Berlin').split('after ')[1]}`
    )
    expect(r.summary).toMatch(/^All accounts out · next try after /)
  })

  it('mid-run: the last account runs out too, the run is skipped, not failed', async () => {
    const list = [acct('a', { isDefault: true }), acct('b')]
    const w = world(list, (a) => weekly(a.id === 'a' ? NOW + 2 * HOUR : NOW + 4 * HOUR))
    const r = await w.run()
    expect(w.calls.map((c) => c.account)).toEqual(['a', 'b'])
    expect(r.skipped).toEqual({ until: NOW + 2 * HOUR })
  })

  it('an account that needs signing in does not count as having room', async () => {
    const list = [acct('a', { needsAuth: 'signed out' })]
    const r = await world(list, () => done()).run()
    expect(r.skipped).toEqual({ until: null })
    expect(r.summary).toBe('All accounts out · next try on the next run')
  })
})

describe('the next scheduled run after a reset', () => {
  it('a skipped routine is due right after the earliest reset, not one interval later', () => {
    const until = NOW + 3 * HOUR
    expect(nextRunAt({ skipped: { until } }, NOW, HOUR)).toBe(until + AFTER_RESET_MS)
    // an interval of 4 h would have been later than the reset
    expect(nextRunAt({ skipped: { until } }, NOW, 4 * HOUR)).toBe(until + AFTER_RESET_MS)
  })
  it('with no reset time or a normal run it is one interval on', () => {
    expect(nextRunAt({ skipped: { until: null } }, NOW, HOUR)).toBe(NOW + HOUR)
    expect(nextRunAt({}, NOW, HOUR)).toBe(NOW + HOUR)
  })
  it('after the reset the routine runs again on the account that has room', async () => {
    const list = [acct('a', { isDefault: true, limitedUntil: NOW + 3 * HOUR })]
    const first = await world(list, () => done()).run()
    expect(first.skipped).toBeDefined()
    // time passes: the mark has expired (limitedUntil is cleared once past)
    list[0].limitedUntil = null
    const again = await world(list, () => done('Back')).run()
    expect(again.ok).toBe(true)
    expect(again.summary).toBe('Back')
  })
})
