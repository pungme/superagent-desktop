import { describe, it, expect } from 'vitest'
import { answerDone, HOLD_MS, requestKey, SENT_MS, withAnswer } from './card-answer'
import type { ConductorSession } from '../../../shared/conductor'

const asking: ConductorSession = {
  chatId: 'a',
  title: 'monitoring',
  ticket: 111,
  summary: '',
  status: 'needs-you',
  state: 'needs-you',
  stateWhy: 'asks you to choose',
  updatedAt: 1,
  ask: { question: 'Run it?', options: [{ label: 'Yes, run it' }, { label: 'No' }] }
}
const permission: ConductorSession = {
  ...asking,
  ask: undefined,
  stateWhy: 'waiting for a permission',
  approval: { requestId: 'r1', preview: 'git push' }
}
const T = 1_000_000

describe('an answer given on a card', () => {
  it('takes the card out of Needs you at once and says what was sent', () => {
    const a = { key: requestKey(asking)!, text: 'Yes, run it', at: T }
    const v = withAnswer(asking, a, T + 100)
    expect(v.sent).toBe('Yes, run it')
    expect(v.s).toMatchObject({ state: 'working', status: 'working', ask: undefined })
  })

  it('works the same for Allow / Deny on a permission', () => {
    const a = { key: requestKey(permission)!, text: 'Allowed', at: T }
    const v = withAnswer(permission, a, T + 100)
    expect(v.s.approval).toBeUndefined()
    expect(v.s.state).toBe('working')
    expect(v.sent).toBe('Allowed')
  })

  it('main caught up: its own state shows, the receipt stays a moment', () => {
    const a = { key: requestKey(asking)!, text: 'Yes, run it', at: T }
    const working: ConductorSession = {
      ...asking,
      ask: undefined,
      state: 'working',
      status: 'working'
    }
    expect(withAnswer(working, a, T + 1000)).toEqual({ s: working, sent: 'Yes, run it' })
    expect(withAnswer(working, a, T + SENT_MS + 1)).toEqual({ s: working })
    expect(answerDone(working, a, T + SENT_MS + 1)).toBe(true)
  })

  it('a NEW question after the answer is never hidden by it', () => {
    const a = { key: requestKey(asking)!, text: 'Yes, run it', at: T }
    const next: ConductorSession = {
      ...asking,
      ask: { question: 'And the tag?', options: [{ label: 'rc1' }] }
    }
    const v = withAnswer(next, a, T + 1000)
    expect(v.s.ask?.question).toBe('And the tag?')
    expect(v.s.state).toBe('needs-you')
  })

  it('if main never caught up, the request comes back after a while', () => {
    const a = { key: requestKey(asking)!, text: 'Yes, run it', at: T }
    expect(withAnswer(asking, a, T + HOLD_MS + 1).s).toBe(asking)
    expect(answerDone(asking, a, T + HOLD_MS + 1)).toBe(true)
  })

  it('a failed send shows the request again with why', () => {
    const a = { key: requestKey(asking)!, text: 'Yes, run it', at: T, failed: 'not a session' }
    expect(withAnswer(asking, a, T + 10)).toEqual({ s: asking, failed: 'not a session' })
  })

  it('never says "Allowed" beside a new permission of the same agent', () => {
    const asks = (requestId: string): Parameters<typeof withAnswer>[0] =>
      ({ approval: { requestId } }) as Parameters<typeof withAnswer>[0]
    const a = { key: requestKey(asks('one'))!, text: 'Allowed', at: 1000 }
    expect(withAnswer(asks('one'), a, 1100).sent).toBe('Allowed')
    expect(withAnswer(asks('two'), a, 1100)).toEqual({ s: asks('two') })
  })
})
