import { describe, it, expect } from 'vitest'
import {
  landingAdvice,
  landingSignature,
  projectPushesToMain,
  type LandingInput
} from './conductor-landing'

const base: LandingInput = {
  title: 'Agents list redesign',
  ticket: 106,
  branch: 'agents-list',
  unmerged: 3,
  files: ['Sidebar.tsx', 'main.css'],
  idle: true,
  verdict: 'finished',
  reply: 'Done. All tests pass.',
  others: [],
  alsoReady: [],
  mergeRunning: false,
  askedBefore: null,
  pushesToMain: false
}
const why = (o: Partial<LandingInput>): string => {
  const r = landingAdvice({ ...base, ...o })
  return r.ask ? 'ASK' : r.why
}

describe('landing: propose the merge once, as an ask block, never merge unasked', () => {
  it('asks for finished, idle work with unmerged commits, with the three options in order', () => {
    const r = landingAdvice(base)
    expect(r.ask).toBe(true)
    if (!r.ask) return
    expect(r.text).toContain(
      '"Agents list redesign" (#106) finished and is ready to land: 3 commits on agents-list'
    )
    expect(r.text).toContain('Ask the person ONCE, as an ask block')
    const at = ['"Merge into main"', '"Merge and close the agent"', '"Keep branch, not yet"'].map(
      (o) => r.text.indexOf(o)
    )
    expect(at.every((i) => i > 0) && at[0] < at[1] && at[1] < at[2]).toBe(true)
    expect(r.text).toContain('Merge only after they pick a merge option')
    expect(r.text).toContain("Check the project's CLAUDE.md")
  })

  it('says what overlaps with other agents', () => {
    const r = landingAdvice({
      ...base,
      others: [{ title: 'Pill removal', files: ['main.css', 'x.ts'] }]
    })
    expect(r.ask && r.text).toContain('overlaps with "Pill removal" (main.css): expect a conflict')
  })

  it('offers several ready agents one at a time, dependencies first', () => {
    const r = landingAdvice({ ...base, alsoReady: ['Rich rows', 'Icons'] })
    expect(r.ask && r.text).toContain('offer them one at a time, the one the others build on first')
  })

  it('stays quiet when it should', () => {
    expect(why({ unmerged: 0 })).toBe('nothing unmerged')
    expect(why({ idle: false })).toContain('still working')
    expect(why({ verdict: 'continue' })).toBe('not clearly finished')
    expect(why({ verdict: 'needs-person' })).toBe('not clearly finished')
    expect(why({ reply: 'Done, but 3 tests fail.' })).toBe('its tests are not passing')
    expect(why({ mergeRunning: true })).toBe('another merge is running')
    expect(why({ pushesToMain: true })).toBe('the project pushes to main itself')
  })

  it('never asks twice for the same work, but asks again when it changed', () => {
    const sig = landingSignature(3, ['Sidebar.tsx', 'main.css'])
    expect(why({ askedBefore: sig })).toBe('already asked, nothing changed')
    expect(why({ askedBefore: sig, unmerged: 4 })).toBe('ASK')
    expect(why({ askedBefore: sig, files: ['Sidebar.tsx', 'main.css', 'new.ts'] })).toBe('ASK')
    // file order does not count as a change
    expect(landingSignature(2, ['b', 'a'])).toBe(landingSignature(2, ['a', 'b']))
  })

  it('reads a project rule that agents push to main themselves', () => {
    expect(projectPushesToMain('Commit + push finished work to main in the same turn.')).toBe(false)
    expect(projectPushesToMain('Agents push to main themselves; no MRs.')).toBe(true)
    expect(projectPushesToMain('Push directly to main.')).toBe(true)
    expect(projectPushesToMain('Open an MR into master.')).toBe(false)
  })
})
