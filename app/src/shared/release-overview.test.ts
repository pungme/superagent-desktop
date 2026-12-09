import { describe, it, expect } from 'vitest'
import {
  isBookkeeping,
  nextReleaseWord,
  sinceWord,
  unreleasedBlock,
  unreleasedLine,
  unreleasedSig,
  type RepoUnreleased
} from './release-overview'
import { buildStateBlock } from './conductor-state-block'

const ios: RepoUnreleased = {
  repo: 'superagent-ios',
  since: 'TestFlight 240',
  kind: 'testflight',
  count: 2,
  subjects: ['A message sent while the agent works stays where it was sent', 'Fix the share sheet']
}
const desktop: RepoUnreleased = {
  repo: 'superagent-desktop',
  since: 'beta.4',
  kind: 'tag',
  count: 1,
  subjects: ['Conductor: unreleased overview']
}

describe('release overview', () => {
  it('words', () => {
    expect(sinceWord('v2.1.4-beta.4')).toBe('beta.4')
    expect(sinceWord('v2.1.4')).toBe('2.1.4')
    expect(nextReleaseWord(ios)).toBe('a new TestFlight build')
    expect(nextReleaseWord(desktop)).toBe('a beta')
    expect(nextReleaseWord({ ...desktop, since: '2.1.4' })).toBe('a release')
  })

  it('bookkeeping is not work', () => {
    for (const s of ['2.1.4-beta.4', 'iOS build 241 for TestFlight', 'x [skip ci]', 'Merge branch main'])
      expect(isBookkeeping(s)).toBe(true)
    expect(isBookkeeping('Fix the share sheet')).toBe(false)
  })

  it('one line per repository, with what is waiting', () => {
    const l = unreleasedLine(ios)
    expect(l).toContain('superagent-ios: 2 commits on main since TestFlight 240')
    expect(l).toContain('in no build yet')
    expect(l).toContain('stays where it was sent')
    expect(unreleasedLine({ ...desktop, count: 1 })).toContain('1 commit on main')
  })

  it('says nothing when nothing waits, and tells Main to ask once and never release alone', () => {
    expect(unreleasedBlock([])).toBe('')
    expect(unreleasedBlock([{ ...ios, count: 0, subjects: [] }])).toBe('')
    const b = unreleasedBlock([ios, desktop])
    expect(b).toMatch(/^NOT RELEASED YET/)
    expect(b).toContain('ONCE')
    expect(b).toContain('never release without their yes')
    expect(b.split('\n').length).toBe(3)
  })

  it('the signature changes only when the set does', () => {
    expect(unreleasedSig([ios, desktop])).toBe(unreleasedSig([desktop, ios]))
    expect(unreleasedSig([ios])).not.toBe(unreleasedSig([{ ...ios, count: 3 }]))
  })

  it('is in the state block whole once, then one line until it changes', () => {
    const base = { manifest: 'AGENTS', unreleased: unreleasedBlock([ios]) }
    const a = buildStateBlock(base)
    expect(a.text).toContain('NOT RELEASED YET')
    const b = buildStateBlock({ ...base, prev: a.sent, now: Date.now() + 1000 })
    expect(b.text).not.toContain('NOT RELEASED YET')
    expect(b.text).toContain('Not released yet: unchanged')
    const c = buildStateBlock({
      ...base,
      unreleased: unreleasedBlock([{ ...ios, count: 3 }]),
      prev: b.sent,
      now: Date.now() + 2000
    })
    expect(c.text).toContain('3 commits on main since TestFlight 240')
  })

  it('nothing in the block when nothing waits', () => {
    expect(buildStateBlock({ manifest: 'AGENTS' }).text).not.toContain('NOT RELEASED')
  })
})
