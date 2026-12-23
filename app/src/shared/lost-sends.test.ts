import { describe, expect, it } from 'vitest'
import { lostSends, putBack, withEarly, type SentMessage } from './lost-sends'
import type { Keyed } from './transcript-merge'

const T = 1_797_977_000_000
const user = (id: string, text: string, at?: number, more = {}): Keyed => ({
  kind: 'msg',
  msg: { id, role: 'user', text, at, ...more }
})
const said = (id: string, text: string): Keyed => ({ kind: 'msg', msg: { id, role: 'assistant', text } })
const tool = (id: string): Keyed => ({ kind: 'tool', tool: { id } })
const think = (id: string): Keyed => ({ kind: 'thinking', id, text: '' })
const sent = (seq: number, ts: number, text: string, more = {}): SentMessage => ({ seq, ts, id: `ev-${seq}`, text, ...more })
const keys = (items: Keyed[]): string[] =>
  items.map((i) => (i.kind === 'msg' ? (i.msg as { id: string }).id : i.kind === 'tool' ? (i.tool as { id: string }).id : (i.id as string)))

describe('sent while the conversation loads', () => {
  it('stays after what was saved, once', () => {
    const saved = [user('a', 'hi'), said('b', 'hello')]
    expect(keys(withEarly(saved, [user('new', 'this also scam?')]))).toEqual(['a', 'b', 'new'])
    // The load already holds it (it is stored the moment it is sent).
    expect(keys(withEarly([...saved, user('new', 'x')], [user('new', 'x')]))).toEqual(['a', 'b', 'new'])
    expect(withEarly(saved, [])).toBe(saved)
  })
})

describe('a message lost before that was so', () => {
  // The person's chat, 2026-12-22 23:11.
  const items = [
    user('u1', 'in portal, search by email', T),
    said('b', 'It already works'),
    user('n', '[Superagent] Watch fired', undefined, { system: true }),
    tool('t1'),
    said('c', 'The cap passed.'),
    think('th'),
    tool('t2'),
    said('d', 'No, nothing links Julia to the scammer.')
  ]
  const lost = sent(5, T + 480_000, 'this also scam?', { imageCount: 1 })
  const before = [{ said: 'The cap passed.' }, { tool: 't1' }]
  const after = [{ tool: 't2' }]

  it('is found and goes back where it was sent, with its picture', () => {
    expect(lostSends(items, [sent(1, T + 40, 'in portal, search by email'), lost])).toEqual([lost])
    const out = putBack(items, lost, before, after)!
    expect(keys(out)).toEqual(['u1', 'b', 'n', 't1', 'c', 'ev-5', 'th', 't2', 'd'])
    expect(out[5].msg).toMatchObject({ text: 'this also scam?', imageCount: 1, at: lost.ts, role: 'user' })
    // Looked for again: nothing more to do.
    expect(lostSends(out, [lost])).toEqual([])
    expect(putBack(out, lost, before, after)).toBeNull()
  })

  it('is left alone when its place is not certain', () => {
    // Its reply is gone too: the person went back and changed that part of the conversation.
    expect(putBack(items, lost, before, [{ tool: 'gone' }])).toBeNull()
    expect(putBack(items, lost, [{ said: 'gone' }], after)).toBeNull()
  })

  it('leaves an automatic resend alone, however long ago the message was sent', () => {
    // 2026-12-09: sent at 09:01 and in the chat; logged again under a new id when the app resent it.
    const again = sent(6, T + 480_000, 'in portal,  search by email')
    expect(lostSends(items, [sent(1, T + 40, 'in portal, search by email'), again])).toEqual([])
    // The log's own first copy is gone (an old chat): the conversation is what counts.
    expect(lostSends(items, [again])).toEqual([])
    expect(putBack(items, again, before, after)).toBeNull()
    // Far outside the stretch that is looked at for a place.
    const long = [...items, ...Array.from({ length: 6000 }, (_, i) => tool(`x${i}`)), user('u9', 'next', T + 900_000), tool('t9')]
    expect(lostSends(long, [sent(7, T + 960_001, 'in portal, search by email')])).toEqual([])
  })

  it('leaves the same words sent twice on purpose as they are', () => {
    const twice = [user('a', 'and now?', T), said('b', 'Not yet.'), user('c', 'and now?', T + 300_000), said('d', 'Yes.')]
    expect(lostSends(twice, [sent(1, T, 'and now?'), sent(3, T + 300_000, 'and now?')])).toEqual([])
    // One of the two is missing: it cannot be told from a resend, so nothing.
    const one = [twice[0], twice[1], twice[3]]
    expect(lostSends(one, [sent(1, T, 'and now?'), sent(3, T + 300_000, 'and now?')])).toEqual([])
    // Neither is there, logged twice: the person may have taken it out.
    expect(lostSends(items, [sent(6, T + 480_000, 'then fix it'), sent(7, T + 480_009, 'then fix it')])).toEqual([])
  })

  it('knows words that are there inside a quoted reply, joined messages or a file line', () => {
    const at = T + 480_000
    const chat = [...items, user('q', '> The cap passed.\n\nwhich cap do you mean', T + 900_000), user('f', 'look\n📎 one.pdf', T + 960_000)]
    expect(lostSends(chat, [sent(6, at, 'which cap do you mean', { replyTo: { role: 'assistant', text: 'The cap passed.' } })])).toEqual([])
    expect(lostSends(chat, [sent(6, at, 'something new\n\nin portal, search by email')])).toEqual([])
    expect(lostSends(chat, [sent(6, at, 'look\n\nAttached files:\n/a/b/one.pdf')])).toEqual([])
  })

  it('a really lost reply comes back with its quote', () => {
    const quote = { role: 'assistant' as const, text: 'The cap passed.' }
    const l = { ...lost, replyTo: quote }
    expect(lostSends(items, [l])).toEqual([l])
    expect(putBack(items, l, before, after)![5].msg).toMatchObject({ replyTo: quote })
  })

  it('never brings back a picture without words, the app’s own lines, or what came before', () => {
    const at = T + 480_000
    expect(
      lostSends(items, [
        sent(2, T - 90_000, 'older than the conversation'),
        sent(3, at, 'continue'),
        sent(4, at, '[Superagent] notice'),
        sent(5, at, '', { imageCount: 1 })
      ])
    ).toEqual([])
  })

  it('names attached files the way the chat does', () => {
    const f = { ...lost, text: 'look\n\nAttached files:\n/a/b/one.pdf\n/c/two.mov' }
    expect((putBack(items, f, before, after)![5].msg as { text: string }).text).toBe('look\n📎 one.pdf · two.mov')
  })
})

it('the conversation is read only for a message its time leaves in doubt', () => {
  let reads = 0
  const counted = (id: string, at: number): Keyed => ({
    kind: 'msg',
    msg: { id, role: 'user', at, get text() { reads++; return `words of ${id}` } }
  })
  const items = [counted('a', T), counted('b', T + 600_000)]
  const settled = [sent(1, T - 5_000, 'from before'), sent(2, T + 40, 'words of a'), sent(3, T + 600_040, 'other words')]
  expect(lostSends(items, settled)).toEqual([])
  expect(reads).toBe(0)
  const lost = sent(4, T + 300_000, 'gone')
  expect(lostSends(items, [...settled, lost])).toEqual([lost])
  expect(reads).toBeGreaterThan(0)
})
