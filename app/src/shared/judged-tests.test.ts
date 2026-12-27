import { describe, expect, it } from 'vitest'
import { changedJudged, cleanJudged, isJudged, judgedForReviewer } from './judged-tests'

describe('judged tests', () => {
  it('cleans the paths the Conductor gave', () => {
    expect(
      cleanJudged(
        [
          './e2e/a.spec.ts',
          '/repo/tests/acceptance/',
          '/elsewhere/x.ts',
          '../up.ts',
          '',
          'e2e/a.spec.ts'
        ],
        '/repo'
      )
    ).toEqual(['e2e/a.spec.ts', 'tests/acceptance/'])
  })
  it('matches files and folders', () => {
    const j = ['e2e/a.spec.ts', 'tests/acceptance/']
    expect(isJudged('e2e/a.spec.ts', j)).toBe(true)
    expect(isJudged('./tests/acceptance/login.test.ts', j)).toBe(true)
    expect(isJudged('e2e/b.spec.ts', j)).toBe(false)
    expect(isJudged('tests/acceptance-old/x.ts', j)).toBe(false)
  })
  it('finds changed, removed and added files', () => {
    expect(changedJudged({ a: '1', b: '2', c: '3' }, { a: '1', b: 'X', d: '4' })).toEqual([
      'b',
      'c',
      'd'
    ])
    expect(changedJudged({ a: '1' }, { a: '1' })).toEqual([])
  })
  it('tells the reviewer', () => {
    expect(judgedForReviewer([], [])).toBe('')
    expect(judgedForReviewer(['e2e/a.spec.ts'], ['e2e/a.spec.ts'])).toMatch(
      /CHANGED e2e\/a\.spec\.ts.*fail \(blocker\)/
    )
    expect(judgedForReviewer(['e2e/a.spec.ts'], [])).toMatch(/no change/)
  })
})
