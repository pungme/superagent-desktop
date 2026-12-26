import { describe, expect, it } from 'vitest'
import { checkLine, checkTotals, parseFindings, type ReviewCheck } from './review-check'

const rec = (levels: string[], done: Record<number, 'fixed' | 'not_a_problem' | 'open'>, onMain = true): ReviewCheck => ({
  verdictAt: 1,
  reviewed: null,
  findings: parseFindings('VERDICT: fail\nFINDINGS:\n' + levels.map((l) => `[${l}] x.ts:1 bad`).join('\n')),
  checks: Object.entries(done).map(([n, result]) => ({
    n: Number(n), result, evidence: 'e', revision: 'b'.repeat(40), by: '#9', at: 1, ...(result === 'fixed' ? { fixedIn: 'a'.repeat(40) } : {})
  })),
  onMain
})

describe('review checks', () => {
  it('reads the findings after the last verdict, whatever the bullets', () => {
    const f = parseFindings('VERDICT: fail\n[major] old\n\nVERDICT: fail\nFINDINGS:\n- **[Blocker]** a.ts:1 x\n2. `[minor]` b.ts:2 y\nnone of [major] this')
    expect(f.map((x) => [x.n, x.level])).toEqual([[1, 'blocker'], [2, 'minor']])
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
