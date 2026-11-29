import { describe, expect, it } from 'vitest'
import {
  orderAgents,
  groupSessions,
  humanApproval,
  plainText,
  type ConductorSession
} from './conductor'

const s = (over: Partial<ConductorSession>): ConductorSession => ({
  chatId: Math.random().toString(36),
  title: 'T',
  ticket: null,
  summary: '',
  status: 'idle',
  updatedAt: 1,
  ...over
})

describe('plainText', () => {
  it('strips markdown to plain words', () => {
    expect(plainText("**What's live** `npm test` ![image](x.png) and [a link](http://a)")).toBe(
      "What's live npm test image and a link"
    )
  })
})

describe('humanApproval', () => {
  it('says edit with the file name and keeps the raw text behind it', () => {
    expect(humanApproval('Edit e2e/conductor.spec.ts').line).toBe('Wants to edit conductor.spec.ts')
  })
  it('never makes a script the line', () => {
    const r = humanApproval("source ~/.nvm/nvm.sh; python3 - <<'E'\nprint(1)\nE")
    expect(r.line).toBe('Wants to run a command')
    expect(r.command).toContain('python3')
  })
})

describe('groupSessions', () => {
  it('groups by state (Done only when it reported finished, never for a mere summary), and filters by query', () => {
    const list = [
      s({ title: 'a', status: 'needs-you' }),
      s({ title: 'b', status: 'working' }),
      s({ title: 'c', summary: 'ok', state: 'done' }),
      s({ title: 'd', summary: 'I looked at it.' }),
      s({ title: 'w', state: 'waiting' }),
      s({ title: 'e', status: 'closed' })
    ]
    expect(groupSessions(list).map((g) => g.key)).toEqual([
      'needs-you',
      'working',
      'waiting',
      'done',
      'closed'
    ])
    expect(groupSessions(list, 'c').map((g) => g.key)).toEqual(['done'])
    // Stopped without a finished report: Waiting, never Done.
    expect(groupSessions(list, 'd').map((g) => g.key)).toEqual(['waiting'])
  })
})

import { agentTopic } from './conductor'
describe('agentTopic', () => {
  const t = (title: string, icon?: string) => agentTopic({ title, summary: '', icon })
  it('guesses from the title, ignoring the ticket key', () => {
    expect(t('WD-412 Campaign list crash')).toBe('bug')
    expect(t('WD-404 Downpayment flow')).toBe('backend')
    expect(t('Release notes')).toBe('release')
    expect(t('Creator Discovery')).toBe('research')
    expect(t('Something odd')).toBe('default')
  })
  it('lets the Conductor override, and ignores an unknown override', () => {
    expect(t('Fix the header', 'docs')).toBe('docs')
    expect(t('Fix the header', 'nonsense')).toBe('bug')
  })
})

describe('orderAgents', () => {
  const list = [
    s({ title: 'idle old', updatedAt: 1 }),
    s({ title: 'work', status: 'working', updatedAt: 2 }),
    s({ title: 'ask', status: 'needs-you', updatedAt: 0 }),
    s({ title: 'idle new', updatedAt: 9 }),
    s({ title: 'gone', status: 'closed' })
  ]
  it('puts Needs you, then Working, then the rest by recency', () => {
    expect(orderAgents(list, 'active').map((x) => x.title)).toEqual([
      'ask',
      'work',
      'idle new',
      'idle old'
    ])
  })
  it('filters Needs you and Closed, and a search looks through everything', () => {
    expect(orderAgents(list, 'needs').map((x) => x.title)).toEqual(['ask'])
    expect(orderAgents(list, 'closed').map((x) => x.title)).toEqual(['gone'])
    expect(orderAgents(list, 'active', 'gon').map((x) => x.title)).toEqual(['gone'])
  })
})

import { sameLine, dedupeParagraphs } from './conductor'
import { stepLine } from './chat-now'
describe('one line per source on a card', () => {
  const text = 'Prefix covered. Now the e2e spec.'
  it('sees the live line and the summary as the same line', () => {
    expect(sameLine(text, text)).toBe(true)
    expect(
      sameLine('prefix covered. now the e2e spec', '**Prefix covered.** Now the e2e spec!')
    ).toBe(true)
    expect(sameLine('Prefix covered', text)).toBe(true)
    expect(sameLine('Running the tests', text)).toBe(false)
    expect(sameLine('', text)).toBe(false)
  })
  it('a message that repeats itself is shown once', () => {
    expect(dedupeParagraphs(`${text}\n\n${text}`)).toBe(text)
    expect(dedupeParagraphs(`${text} ${text}`)).toBe(text)
    expect(dedupeParagraphs('A first.\n\nA second.')).toBe('A first.\n\nA second.')
  })
  it('the live line is the step, never the reply being written', () => {
    expect(stepLine([{ kind: 'user' }, { kind: 'say', text }])).toBeUndefined()
    expect(
      stepLine([
        { kind: 'user' },
        { kind: 'say', text },
        { kind: 'tool', verb: 'Bash', about: 'Run the e2e spec' }
      ])
    ).toBe('Run the e2e spec')
    expect(stepLine([{ kind: 'user' }, { kind: 'think' }])).toBe('Thinking')
  })
})
