import { describe, expect, it } from 'vitest'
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
    // Never shortened: Main must not relay one of these as a wait.
    expect(b).toContain('but it already happened')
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
  it('without changesOnly (Codex, Antigravity: nobody hears of their compactions) the lists stay whole', () => {
    for (const t of chain({ changesOnly: false }, { changesOnly: false })) expect(t).toContain('Land the rules')
  })
})
