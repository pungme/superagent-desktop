import { describe, expect, it } from 'vitest'
import { pendingFromEvents } from '../main/pending-person-messages'
import { forbidsStep, isAgent, isBareGo, withRelayed } from './answered-by'
import { sameBrief } from './held-spawn'
import { ALSO_WROTE, leftOutNote, pickPersonWords, sortPersonWords, withPersonWords } from './person-words'

type Row = { kind: string; text?: string; replyTo?: { text: string }; from?: string; ok?: boolean }
const turn = (...rows: Row[]) => pendingFromEvents(rows.map((r, i) => ({ data: JSON.stringify(r), ts: i + 1 })))
const main = (text: string): Row => ({ kind: 'assistant', text })
const said = (text: string, replyTo?: string): Row => ({ kind: 'user', text, ...(replyTo ? { replyTo: { text: replyTo } } : {}) })
const ask = (question: string, options: string[], more: object = {}): Row =>
  main(`Some words.\n\n\`\`\`ask\n${JSON.stringify({ question, multiple: false, ...more, options: options.map((label) => ({ label })) })}\n\`\`\``)
const q819 = '#819 Finish the Inbox app: merge the one exact commit into main?'
const merge = ['Merge into main', 'Not yet']
const watch = 'X1 to X3 are settled in the Inbox and Watch review. Merge origin/main into your own branch. Nothing onto main, no release.'
const to = { agent: '#796 #796' }

/** For another agent: passed as no go; for a new one: not at all; for its own: their word. */
const onlyFor = (messages: ReturnType<typeof turn>, text: string, agent = '#819'): void => {
  const other = withPersonWords(watch, messages, to)
  expect(other).not.toContain('their words win')
  expect(other.startsWith(ALSO_WROTE)).toBe(true)
  expect(other).toContain(`> ${text}\n> (this answers ${agent} only: it is no go for you)`)
  expect(withPersonWords(watch, messages)).toBe(watch)
  expect(leftOutNote(messages, watch)).toContain(`"${text}"`)
  expect(pickPersonWords(messages, 'Join main now.', { agent })).toEqual([text])
}

describe('a pick belongs to the agent whose question it answered (2026-12-31)', () => {
  it.each([
    ['on the newest question, stored without a quote', turn(ask(q819, merge, { agent: 819 }), said('Merge into main'))],
    ['on an older question, quoted', turn(ask(q819, merge, { agent: 819 }), main('Working on it.'), said('Merge into main', q819))],
    ['named by the question only', turn(ask(q819, merge), said('Merge into main'))],
    ['from the phone, after more words of Main', turn(ask(q819, merge, { agent: 819 }), main('Looking.'), said('Merge into main'))],
    ['after another pick with the same button', turn(ask('#756 Agents: merge into main?', merge, { agent: 756 }), said('Merge into main'), ask(q819, merge, { agent: 819 }), said('Merge into main')).slice(1)]
  ])('%s', (_n, messages) => onlyFor(messages, 'Merge into main'))

  it('the same button under two open questions, not quoted: no go for anyone', () => {
    const m = turn(ask('#756 Agents: merge into main?', merge), ask(q819, merge), main('Looking.'), said('Merge into main'))
    for (const agent of ['#756', '#819', '#796']) expect(sortPersonWords(m, watch, { agent }).also).toHaveLength(1)
  })

  it('a question that names no agent: a merge is passed as no go, a plain choice about this work still wins', () => {
    const live = turn(ask('Put the start and end time per day live on the web?', ['Yes, merge and deploy web', 'Not yet']), said('Yes, merge and deploy web'))
    const brief = 'Show the start and end time on the iPhone too.'
    for (const t of [{ agent: '#167' }, {}]) expect(sortPersonWords(live, brief, t)).toMatchObject({ own: [], also: [{ text: 'Yes, merge and deploy web' }] })
    const look = turn(ask('Which header spacing?', ['Compact', 'Wide']), said('Compact'))
    expect(pickPersonWords(look, 'Set the header spacing.', to)).toEqual(['Compact'])
    expect(pickPersonWords(look, 'Set the header spacing.')).toEqual(['Compact'])
  })
})

describe('a bare go in words is read the same way', () => {
  it.each(['merge it', 'Yes, merge it into main now please', 'release it', 'yes do it', 'ok push it to main'])('%s', (text) => {
    onlyFor(turn(ask(q819, merge, { agent: 819 }), said(text)), text)
    onlyFor(turn(main('#819 Inbox is ready. Shall I merge it into main?'), said(text)), text)
    onlyFor(turn(main('Two are still running.'), said(text, q819)), text)
  })
  it('one that names its agent', () => onlyFor(turn(main('#796 and #819 are ready.'), said('merge 819 into main')), 'merge 819 into main'))
  it('a brief that forbids the step is not overruled by a go nobody can place', () => {
    const m = turn(said('merge it to main'))
    expect(sortPersonWords(m, watch, to)).toMatchObject({ own: [], also: [{ text: 'merge it to main' }] })
    expect(pickPersonWords(m, 'Merge to main now, the checks are green.', to)).toEqual(['merge it to main'])
  })
  it('knows a go from an order with a subject', () => {
    for (const t of ['merge it', 'Release a beta', 'release 2.1.38-beta.15 now', 'go ahead']) expect(isBareGo(t), t).toBe(true)
    for (const t of ['merge the header fix', 'do not merge it', 'merge it?', 'stop', 'please thanks']) expect(isBareGo(t), t).toBe(false)
    expect(forbidsStep('Merge origin/main into your branch and push it.')).toBe(false)
    expect(isAgent('#79', '#796 WD-231')).toBe(false)
    expect(isAgent('#231', '#796 WD-231')).toBe(true)
  })
})

describe('real orders still go along whole', () => {
  it('an order in the same turn as a pick keeps its place, and never vanishes', () => {
    const m = turn(ask(q819, merge, { agent: 819 }), said('Merge into main'), said('the Watch review text is too small'), said('and be careful please'))
    const s = sortPersonWords(m, watch, to)
    expect(s.own.map((x) => x.text)).toEqual(['the Watch review text is too small'])
    expect(s.also.map((x) => x.text)).toEqual(['Merge into main', 'and be careful please'])
    expect(s.out).toEqual([])
  })
  it('an answer with more than a go in it is not tied away', () => {
    const m = turn(ask(q819, merge, { agent: 819 }), said('merge it, and make the Watch review text bigger'))
    expect(pickPersonWords(m, watch, to)).toEqual(['merge it, and make the Watch review text bigger'])
  })
  it('a take-back of a pick never brings the pick to a new agent', () => {
    const m = turn(ask(q819, merge, { agent: 819 }), said('Merge into main'), said('actually no, cancel that'))
    expect(withPersonWords('Rotate the keys.', m)).toBe('Rotate the keys.')
  })
})

it('a held brief keeps the pick marked as no go, and is still known as the same brief', () => {
  const brief = 'Check the Watch guard again and write the findings into the review file of this project, with one line for each point that is still open.'
  const held = withPersonWords(brief, turn(ask(q819, merge, { agent: 819 }), said('Merge into main')), to)
  expect(held).toContain('no go for you')
  expect(sameBrief(held, brief)).toBe(true)
})

it('relayed words count for a message that is nothing else, written before', () => {
  const r = [{ quote: 'the second one', agent: '#819', question: 'Which?', at: 5 }]
  const [a, b, c] = withRelayed([{ text: 'The second one.', at: 4 }, { text: 'the second one', at: 6 }, { text: 'the second one, and stop #796', at: 4 }], r) as { answers?: unknown }[]
  expect(a.answers).toEqual({ agent: '#819', question: 'Which?' })
  expect(b.answers).toBeUndefined()
  expect(c.answers).toBeUndefined()
})

it('a malformed ask block never loses the message', () => {
  const m = turn(main('```ask\n{"question":"Merge?","options":[null]}\n```'), said('merge the header fix'))
  expect(m.map((x) => x.text)).toEqual(['merge the header fix'])
})
