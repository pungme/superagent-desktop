/**
 * 2026-12-02, MOFF #128 "Reminder emails": the agent asked "How fast should the remaining 187
 * reminders go?" (seq 687). The person answered in words in ITS chat ("1-2 mins"), the agent switched
 * pace and went on ("WAITING ON the reminder send…"). Main's relayed copy had no click on it, so the
 * keeper kept saying "it waits on you (a question relayed to the person)", Main relayed the question
 * again two hours later, and the person had to say "i think ive already answered that".
 * The rows are the real ones (shared/fixtures/stale-ask-128-2026-12-02.json, guest name scrubbed).
 */
import { describe, expect, it } from 'vitest'
import fixture from './fixtures/stale-ask-128-2026-12-02.json'
import { askThread, resolvesAsk, type ThreadRow } from './ask-link'
import { askSettledInRows, awaitsPerson, type TailRow } from './awaits-person'
import { ASK_WITHDRAWN, parseStatusCall, withStatus } from './agent-status'

interface Row {
  seq: number
  ts: number
  kind: 'user' | 'assistant'
  text: string
  source?: string
}
const agent = fixture.agent as Row[]
const main = fixture.main as Row[]
const tail = (rows: Row[]): TailRow[] =>
  rows.map((r) => ({ kind: r.kind, text: r.text, ...(r.source ? { source: r.source } : {}) }))
const thread = (rows: Row[]): ThreadRow[] =>
  rows.map((r) => ({
    kind: r.kind,
    text: r.text,
    at: r.ts,
    ...(r.source === 'superagent' ? { notice: true } : {})
  }))

describe('#128: an ask the agent moved past is not open anywhere', () => {
  it('the agent\'s own thread closes the ask once it went on after "1-2 mins"', () => {
    const asks = askThread(thread(agent))
    expect(asks).toHaveLength(1)
    expect(asks[0].closed).toBe('resolved')
  })

  it('the person\'s own words ("1-2 mins") answer it at once, before the agent replies', () => {
    const upTo = agent.filter((r) => r.seq <= 689)
    expect(askThread(thread(upTo))[0].closed).toBe('resolved')
    expect(askSettledInRows(tail(upTo))).toBe(true)
    // Still open at 687, when only the agent has spoken.
    const asked = agent.filter((r) => r.seq <= 687)
    expect(askThread(thread(asked))[0].closed).toBeUndefined()
  })

  it('the keeper no longer reads Main\'s old relay as "waits on the person" at 08:5x (seq 2517)', () => {
    const mainThen = main.filter((r) => r.seq <= 2511)
    const agentThen = agent.filter((r) => r.seq <= 704)
    expect(
      awaitsPerson({ rows: tail(agentThen), mainRows: tail(mainThen), ticket: 128 })
    ).toBeNull()
  })

  it('nor when Main relayed it a second time (seq 2861) and the keeper notice fired (2863)', () => {
    const mainThen = main.filter((r) => r.seq <= 2863)
    expect(awaitsPerson({ rows: tail(agent), mainRows: tail(mainThen), ticket: 128 })).toBeNull()
  })

  it('still waits when the relay is the agent\'s live question', () => {
    const asked = agent.filter((r) => r.seq <= 687)
    const mainThen = main.filter((r) => r.seq <= 2511)
    expect(awaitsPerson({ rows: tail(asked), mainRows: tail(mainThen), ticket: 128 })).toBe(
      'an open ask block'
    )
    // The agent's ask is gone from its tail but Main's relay is unanswered and nothing settled it.
    expect(
      awaitsPerson({
        rows: [{ kind: 'assistant', text: 'Working on it.' }],
        mainRows: tail(mainThen),
        ticket: 128
      })
    ).toBe('a question relayed to the person')
  })
})

describe('an ask expires when the agent says so', () => {
  const ask =
    'Which pace?\n\n```ask\n{"question":"Pace?","multiple":false,"options":[{"label":"Fast"},{"label":"Slow"}]}\n```'
  const rows = (reply: string): ThreadRow[] => [
    { kind: 'assistant', text: ask, at: 1 },
    { kind: 'assistant', text: reply, at: 2 }
  ]

  it('"the pace choice changes nothing, carrying on at iCloud\'s pace" closes it with nobody answering', () => {
    const t =
      "iCloud itself takes about 2½ minutes per email, so choosing a faster pace wouldn't change anything. Carrying on at iCloud's pace."
    expect(resolvesAsk(t)).toBe(true)
    expect(askThread(rows(t))[0].closed).toBe('resolved')
  })

  it('an ordinary later report does not close it', () => {
    const t = 'Still waiting for your pick.\n\nWAITING ON the reminder send'
    expect(askThread(rows(t))[0].closed).toBeUndefined()
  })

  it('agent_status withdraw_ask closes it; a new ask replaces it', () => {
    const call = parseStatusCall({ state: 'working', summary: 'Sending at its own pace', withdraw_ask: true })
    expect(call?.withdraw_ask).toBe(true)
    const folded = withStatus('Carrying on.', call)
    expect(folded).toContain(ASK_WITHDRAWN)
    expect(askThread(rows(folded))[0].closed).toBe('resolved')
    const next = parseStatusCall({
      state: 'needs_you',
      summary: 'Pick',
      ask: { question: 'New?', options: ['A', 'B'] }
    })
    expect(withStatus('', next)).not.toContain(ASK_WITHDRAWN)
    expect(askThread([...rows('x'), { kind: 'assistant', text: withStatus('', next), at: 3 }])[0].closed).toBe(
      'superseded'
    )
  })
})
