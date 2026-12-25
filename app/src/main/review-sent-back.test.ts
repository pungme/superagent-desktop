import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { failedVerdictAt, findingsSentTo, firstEventAt } from './conductor-store'

const H = 3_600_000
function db(rows: [chat: string, ts: number, kind: string, data: object][]): Database.Database {
  const d = new Database(':memory:')
  d.exec('CREATE TABLE chat_events (chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT, PRIMARY KEY (chatId, seq))')
  rows.forEach(([c, ts, k, data], i) =>
    d.prepare('INSERT INTO chat_events VALUES (?, ?, ?, ?, ?)').run(c, i, ts, k, JSON.stringify(data))
  )
  return d
}
const verdict = (v: string): [string, number, string, object] => ['rev', 10 * H, 'assistant', { text: `Looked.\nVERDICT: ${v}\nSUMMARY: x` }]
const FINDINGS = 'The independent review (#269) FAILED. Fix these four on your branch.'
const sent = (d: Database.Database): boolean => findingsSentTo(d, 'rev', 'auth', 269)

describe('sent back to the author', () => {
  it('yes when the Conductor sent the findings after the verdict', () => {
    expect(sent(db([verdict('fail'), ['auth', 10 * H + 60_000, 'user', { text: FINDINGS, via: 'conductor' }]]))).toBe(true)
  })
  it('no before the verdict, from someone else, long after, or about another thing', () => {
    expect(sent(db([verdict('fail')]))).toBe(false)
    expect(sent(db([['auth', 9 * H, 'user', { text: FINDINGS, via: 'conductor' }], verdict('fail')]))).toBe(false)
    expect(sent(db([verdict('fail'), ['auth', 11 * H, 'user', { text: FINDINGS }]]))).toBe(false)
    expect(sent(db([verdict('fail'), ['auth', 40 * H, 'user', { text: FINDINGS, via: 'conductor' }]]))).toBe(false)
    expect(sent(db([verdict('fail'), ['auth', 11 * H, 'user', { text: 'Commit your work.', via: 'conductor' }]]))).toBe(false)
    expect(sent(db([verdict('fail'), ['other', 11 * H, 'user', { text: FINDINGS, via: 'conductor' }]]))).toBe(false)
  })
  it('no when the review passed or gave no verdict', () => {
    const m: [string, number, string, object] = ['auth', 11 * H, 'user', { text: FINDINGS, via: 'conductor' }]
    expect(sent(db([verdict('pass'), m]))).toBe(false)
    expect(sent(db([m]))).toBe(false)
  })
})

it('when a review failed last, and when a chat began (which review took whose place)', () => {
  const again: [string, number, string, object] = ['rev', 12 * H, 'assistant', { text: 'VERDICT: fail\nSUMMARY: y' }]
  const d = db([verdict('fail'), again, verdict('pass')])
  expect(failedVerdictAt(d, 'rev')).toBe(10 * H)
  expect(failedVerdictAt(d, 'rev', 'last')).toBe(12 * H)
  expect(failedVerdictAt(d, 'other')).toBeNull()
  expect(firstEventAt(d, 'rev')).toBe(10 * H)
  expect(firstEventAt(d, 'none')).toBeNull()
})
