import { describe, expect, it } from 'vitest'
import { steady } from './state-changes'
import { buildStateBlock, CHANGES_REFRESH_EVERY, CHANGES_REFRESH_MS, type SentState, type StateBlockInput } from './conductor-state-block'

const ASK = 'ASKS THE PERSON (relay it): {"question":"Release now?","agent":103}'
const manifest = (o: Record<string, string> = {}): string =>
  ['Project: P. Routing: Auto.', 'Sessions:',
    `- #101 · Import · ${o[101] ?? 'Working · reads files'}`,
    `- #102 · Rules · ${o[102] ?? 'Waiting for the review · idle 3 min'}`,
    ...(o[103] === '' ? [] : [`- #103 · Release · Needs you · ${ASK}`]),
    'Long queue (a new topic goes to a new session, not to these): #101 has 40 messages.'].join('\n')
const promise = (what: string, on: string, age: string): string => `- ${what} (waiting on: ${on}; done when: it is live; ${age})`
const promises = (...p: string[]): string => `Open promises (what you told the person). Check each:\n${p.join('\n')}`
const base: StateBlockInput = {
  changesOnly: true,
  manifest: manifest(),
  promises: promises(promise('Show the import', '#101', '3 min old'), promise('Land the rules', '#102', '1 h old')),
  watches: 'Open watches (Superagent checks these):\n- ⏱ #102 idle 3 min → look',
  staleWaits: ['- #102 waits on "#90", but it already happened'],
  memory: [{ key: 'betas', kind: 'decision', text: 'Betas only', updatedAt: 9 }],
  message: 'go on',
  session: 's1'
}
const chain = (...more: Partial<StateBlockInput>[]): string[] => {
  let prev: SentState | null = null
  return [{}, ...more].map((m, i) => {
    const { text, sent } = buildStateBlock({ ...base, now: i * 60_000, ...m, prev: m.prev === null ? null : prev })
    prev = sent
    return text
  })
}

describe('the state block says what changed', () => {
  it('the first is whole; with nothing new every agent keeps its name and state, an open question stays marked', () => {
    const [a, b] = chain({})
    for (const w of ['- #101 · Import', 'Show the import', 'Land the rules', '⏱ #102', 'Betas only']) expect(a).toContain(w)
    expect(a).not.toContain('what changed')
    expect(b).toContain('#101 Working; #102 Waiting; #103 Needs you, ASKS THE PERSON')
    expect(b).toContain('Open promises: 2 as before')
    expect(b).toContain('Open watches: 1 as before')
    expect(b).not.toContain('Land the rules')
    // Named on every message, with the rule: Main must not relay one of these as a wait.
    expect(b).toMatch(/STALE WAITS \(.*never call them waiting on it.*\): #102, as said before\./)
  })
  it('a stale wait goes in full when it is new or its words change, the others by name', () => {
    const [, , c, d] = chain({}, { staleWaits: [...base.staleWaits!, '- #103 waits on "CI", but it already happened'] }, { staleWaits: ['- #102 waits on "#91", but it already happened'] })
    expect(c).toContain('- #103 waits on "CI"')
    expect(c).toContain('- as said before: #102')
    expect(c).not.toContain('waits on "#90"')
    expect(d).toContain('waits on "#91"')
  })
  it('"status?" gets every agent whole, and the rest still as changes', () => {
    const [, b, c] = chain({ message: 'how far is it?', wholeAgents: true }, {})
    for (const w of ['- #101 · Import · Working', '- #102 · Rules', ASK]) expect(b).toContain(w)
    expect(b).toContain('Open promises: 2 as before')
    expect(b).not.toContain('Land the rules')
    expect(c).toContain('#101 Working; #102 Waiting')
  })
  it('the index names an entry once, and says a deleted one; another order of projects is no change', () => {
    const row = (key: string, text = key): { key: string; kind: string; text: string; updatedAt: number } => ({ key, kind: 'fact', text, updatedAt: 1 })
    const m = [row('alpha schema', 'alpha words'), row('gamma', 'gamma words')]
    const t = chain(
      { memory: m, otherConductors: ['Moff', 'Abel'], prev: null },
      { memory: m, otherConductors: ['Abel', 'Moff'], message: 'alpha schema' },
      { memory: [...m, row('delta', 'delta words')], otherConductors: ['Abel', 'Moff'] },
      { memory: [m[0]], otherConductors: ['Abel', 'Moff'] }
    )
    expect(t[1]).toContain('gamma words')
    expect(t[2]).not.toContain('gamma words')
    expect(t[2]).not.toContain('Moff')
    expect(t[3]).toMatch(/Index, new or changed:\n- \[fact\] delta: delta words\n(?!- )/)
    expect(t[4]).toContain('Deleted from your memory: gamma; delta.')
  })
  it("the Mac's lines go when they change; two of one subject go together", () => {
    const load = ['Mac load 3 on 18 cores.', 'iPhone simulator: held by #1', 'iPhone simulator: held by #2']
    const t = chain({ load, prev: null }, { load }, { load: ['Mac load 9 on 18 cores.', load[1]] })
    expect(t[1]).toContain('held by #2')
    expect(t[2]).not.toContain('held by')
    expect(t[2]).toContain('Unchanged since your last message: ')
    expect(t[3]).toContain('Mac load 9')
    expect(t[3]).toContain('held by #1')
    expect(t[3]).not.toContain('None any more')
  })
  it('an agent that changed goes whole, one that left is named, a clock is no change', () => {
    const [, b, c] = chain(
      { manifest: manifest({ 102: 'Waiting for the review · idle 9 min' }).replace('40 messages', '44 messages') },
      { manifest: manifest({ 101: 'Done · on main', 103: '' }) }
    )
    expect(b).not.toContain('- #102 · ')
    expect(b).not.toContain('Long queue')
    expect(c).toContain('- #101 · Import · Done · on main')
    expect(c).toContain('Not in the list any more (closed or removed): #103')
    expect(c).toContain('unchanged (conductor_list_sessions has the whole list): #102 Waiting')
  })
  it('a new, changed, stale or closed promise is said', () => {
    const [, b, c] = chain(
      { promises: promises(promise('Show the import', '#101', '3 h old, STALE'), promise('Land the rules', '#102', '1 h old'), promise('Ship it', 'me', '1 min old')) },
      { promises: promises(promise('Land the rules', '#102', '2 h old')) }
    )
    expect(b).toContain('Show the import (waiting on: #101; done when: it is live; 3 h old, STALE)')
    expect(b).toContain('- Ship it')
    expect(b).toContain('1 more as before')
    expect(b).not.toContain('Land the rules')
    expect(c).toContain('Promises no longer open: Show the import; Ship it')
  })
  it('all promises kept at once: each is named as closed', () => {
    expect(chain({ promises: undefined })[1]).toContain('Promises no longer open: Show the import; Land the rules')
  })
  it('what the message names is there in full, and #10 is not #101', () => {
    const [, b, c] = chain({ message: '[Superagent] Watch "#102 idle 3 min" fired' }, { message: 'and #10?' })
    expect(b).toContain('- #102 · Rules · Waiting for the review')
    expect(b).toContain('Land the rules (waiting on: #102')
    expect(b).not.toContain('Show the import')
    expect(c).not.toContain('- #101')
  })
  it('a saved entry goes in full once', () => {
    const memory = [{ key: 'campaign schema', kind: 'structure', text: 'campaigns table: id, status', updatedAt: 1 }]
    const [, b, c, d] = chain({ memory, message: 'campaign schema' }, { memory, message: 'campaign schema' }, { memory: [{ ...memory[0], text: 'campaigns table: id' }], message: 'campaign schema' })
    expect(b).toContain('campaigns table: id, status')
    expect(c).toContain('campaign schema: in full further up')
    expect(d).toContain('campaigns table: id')
  })
  it('whole again: forgotten (a compaction, a new run), another conversation, after many messages or hours', () => {
    expect(chain({ prev: null })[1]).toContain('Land the rules')
    expect(chain({ session: 's2' })[1]).toContain('Land the rules')
    expect(chain({ now: CHANGES_REFRESH_MS })[1]).toContain('Land the rules')
    const many = chain(...Array.from({ length: CHANGES_REFRESH_EVERY }, () => ({})))
    expect(many.map((t, i) => (t.includes('Land the rules') ? i : -1)).filter((i) => i >= 0)).toEqual([0, CHANGES_REFRESH_EVERY])
  })
  // The independent review of 4fc1f0df + c7b65a3f (2026-12-28): its probe, as tests.
  describe('the review: nothing that ended is left standing', () => {
    const whole: Partial<StateBlockInput> = {
      unreleased: 'NOT RELEASED YET: superagent-desktop: 4 commits', todos: ['Fix header'], groups: ['Phone: #1, #2'], git: 'Project git: main.',
      load: ['Mac load 3 on 18 cores.', 'Heavy now: running #101 build.'], staleTitles: ['- #101'], pictures: ['/a.png'], otherConductors: ['Moff'], rules: 'Rules: be brief.',
      watches: 'Open watches (Superagent checks these):\n- ⏱ #102 idle 3 min → look\n- ⏱ #101 done → tell',
      manifest: `${manifest()}\nOverlap: #101 and #102 both change a.ts.\nOverlap: #101 and #103 both change b.ts.\n5 closed (list them).`
    }
    const second = (m: Partial<StateBlockInput>): string => chain({ ...whole, prev: null }, { ...whole, ...m })[2]
    it('nothing changed: nothing is said to be over', () => {
      expect(second({})).not.toMatch(/None any more|No longer|gone|Withdrawn/)
    })
    it.each([
      ['unreleased', { unreleased: undefined }, 'None any more: Not released yet.'],
      ['to-dos', { todos: [] }, 'None any more: Open to-dos.'],
      ['groups', { groups: [] }, 'None any more: Groups in the agents list.'],
      ['decisions', { memory: [] }, 'None any more: Recent decisions and directions.'],
      ['decisions, named', { memory: [{ key: 'x', kind: 'decision', text: 'y', updatedAt: 1 }] }, 'do not follow these any more: betas.'],
      ['stale waits', { staleWaits: undefined }, 'None any more: Stale waits.'],
      ['stale titles', { staleTitles: [] }, 'None any more: Stale titles.'],
      ['rules', { rules: undefined }, "None any more: Changes to your person's rules."],
      ['pictures', { pictures: [] }, 'None any more: Pictures the person sent earlier.'],
      ['other projects', { otherConductors: [] }, 'None any more: Other projects with a Conductor.'],
      ['the Mac', { load: ['Mac load 9 on 18 cores.'] }, 'None any more: Heavy now.'],
      ['all watches', { watches: undefined }, 'None any more: Open watches.'],
      ['all watches, named', { watches: undefined }, 'removed): ⏱ #102 idle 3 min → look; ⏱ #101 done → tell'],
      ['one watch', { watches: 'Open watches (Superagent checks these):\n- ⏱ #102 idle 3 min → look' }, 'Watches that are gone (fired, replaced or removed): ⏱ #101 done → tell'],
      ['all promises', { promises: undefined }, 'None any more: Open promises.'],
      ['one overlap', { manifest: whole.manifest!.replace(/Overlap: #101 and #103.*\n/, '') }, 'No longer so: Overlap: #101 and #103'],
      ['the long queue', { manifest: whole.manifest!.replace(/Long queue.*\n/, '') }, 'No longer so: Long queue']
    ] as [string, Partial<StateBlockInput>, string][])('%s', (_n, m, says) => expect(second(m)).toContain(says))
    it.each([
      ['Open watches', { watches: whole.watches!.replace('3 min', '2 min') }, '#102 idle 2 min'],
      ['Open promises', { promises: base.promises!.replace('on: #101', 'on: #103') }, 'on: #103']
    ] as [string, Partial<StateBlockInput>, string][])('one changed, one not: the heading "%s" stands there once', (head, m, says) => {
      const t = second(m)
      expect(t).toContain(says)
      expect(t).toContain('\n- and 1 more as before')
      expect(t.split(head)).toHaveLength(2)
    })
    it('said once; the same section back again is new, not "unchanged"', () => {
      const t = chain({ ...whole, prev: null }, { ...whole, unreleased: undefined }, { ...whole, unreleased: undefined }, whole)
      expect(t[3]).not.toContain('None any more')
      expect(t[4]).toContain('superagent-desktop: 4 commits')
    })
    it('a number in words is what they say; only a clock and a counter of ours are not', () => {
      const line = (s: string): string => `- #1 · T · Working · ${s}`
      for (const [a, b] of [
        ['review has 3 blockers', 'review has 0 blockers'],
        ['Release in 2 h?', 'Release in 20 min?'],
        ['waits until 5 days', 'waits until 1 day'],
        ['got 5 failures', 'got 0 failures'],
        ['has 0 uncommitted files', 'has 7 uncommitted files'],
        ['has 3 messages for you', 'has 1 messages for you']
      ])
        expect([a, steady(line(a)) === steady(line(b))]).toEqual([a, false])
      const [, b] = chain({ manifest: manifest({ 101: 'Working · review has 0 blockers' }) })
      expect(b).toContain('- #101 · Import · Working · review has 0 blockers')
      expect(steady(line('idle 3 min'))).toBe(steady(line('idle 3 h')))
      expect(steady('- Ship (waiting on: me; done when: in 2 h; 3 min old)')).toBe(steady('- Ship (waiting on: me; done when: in 2 h; 2 days old)'))
      expect(steady('- Ship (waiting on: me; done when: in 2 h; 3 h old)')).not.toBe(steady('- Ship (waiting on: me; done when: in 3 h; 3 h old)'))
      expect(steady('- Ship (waiting on: me; done when: x; 3 h old)')).not.toBe(steady('- Ship (waiting on: me; done when: x; 3 h old, STALE)'))
    })
  })
  it('without changesOnly (Codex, Antigravity: nobody hears of their compactions) the lists stay whole', () => {
    for (const t of chain({ changesOnly: false }, { changesOnly: false })) expect(t).toContain('Land the rules')
  })
})
