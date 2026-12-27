import { describe, expect, it } from 'vitest'
import { checkLine, checkTotals, readFindings, type ReviewCheck } from './review-check'

const rec = (levels: string[], done: Record<number, 'fixed' | 'not_a_problem' | 'open'>, onMain = true): ReviewCheck => ({
  verdictAt: 1,
  reviewed: null,
  findings: readFindings('VERDICT: fail\nFINDINGS:\n' + levels.map((l) => `[${l}] x.ts:1 bad`).join('\n')).findings,
  checks: Object.entries(done).map(([n, result]) => ({
    n: Number(n), result, evidence: 'e', revision: 'b'.repeat(40), by: '#9', at: 1, ...(result === 'fixed' ? { fixedIn: 'a'.repeat(40) } : {})
  })),
  onMain,
  workOnMain: onMain,
  authorHas: false
})

describe('review checks', () => {
  const read = (t: string): string[] => readFindings(t).findings.map((f) => `${f.level} ${f.text}`)
  it('reads every way a reviewer tags a finding, also above the verdict', () => {
    for (const tag of ['[blocker]', '- **[Blocker]**', '2. `[blocker]`', '### [blocker]', '[blocker, security]', '**Blocker**', '**Blocker:**', 'Blocker:', 'F1 [blocker]', '#### Finding 3: [Blocker]', '(blocker)', '- Blocker —', '**[security / blocker]**'])
      expect([tag, ...read(`${tag} a.ts:1 data is lost\nVERDICT: fail\nFINDINGS:\n[minor] b.ts:2 a name`)]).toEqual([tag, 'blocker a.ts:1 data is lost', 'minor b.ts:2 a name'])
  })
  it('says which lines name a blocker or major it could not read', () => {
    const list = '\nVERDICT: fail\nFINDINGS:\n[major] a.ts:1 wrong\n[minor] b.ts:2 a name'
    const unread = (t: string): number => readFindings(t + list).unread.length
    for (const t of ['**Blockers**', '### Major findings', 'a.ts:4 loses data [blocker]', 'a.ts:4 a name [minor]', '| 1 | Double credit (blocker) | open |', 'It fails on two major problems.', 'There is a blocker in the mailer.'])
      expect([t, unread(t)]).toEqual([t, 1])
    // Said in passing, and the list has it; or none of them.
    for (const t of ['It fails on one major problem.', 'I found no blocker there.', 'No blockers or majors in the rest.', 'See the major finding.'])
      expect([t, unread(t)]).toEqual([t, 0])
  })
  it('is resolved only when nothing that failed the review is left', () => {
    expect(checkTotals(rec(['major', 'minor'], { 1: 'fixed' }))).toMatchObject({ resolved: true, settled: false, openMinor: 1 })
    expect(checkTotals(rec(['major', 'minor'], { 1: 'fixed', 2: 'not_a_problem' })).settled).toBe(true)
    expect(checkTotals(rec(['major', 'major'], { 1: 'fixed' })).resolved).toBe(false)
    expect(checkTotals(rec(['major'], {})).resolved).toBe(false)
    expect(checkTotals(rec(['minor', 'minor'], { 1: 'fixed' })).resolved).toBe(false)
    expect(checkTotals(rec(['major'], { 1: 'not_a_problem' })).resolved).toBe(true)
  })
  it('says what was found and what became of it', () => {
    expect(checkLine(rec(['major'], {}))).toBeUndefined()
    expect(checkLine(rec(['major', 'major'], { 1: 'fixed', 2: 'fixed' }))).toBe('2 of 2 fixed in aaaaaaaa · checked by #9')
    expect(checkLine(rec(['major', 'major'], { 1: 'not_a_problem', 2: 'open' }))).toBe('1 of 2 still open · 1 not a problem · checked by #9')
  })
})
