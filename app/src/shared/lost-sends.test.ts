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

  it('never brings back the app’s own lines, a retry, or what came before the saved part', () => {
    const at = T + 480_000
    expect(
      lostSends(items, [
        sent(2, T - 90_000, 'older than the conversation'),
        sent(3, at, 'continue'),
        sent(4, at, '[Superagent] notice'),
        sent(6, at + 1, 'then fix it'),
        sent(7, at + 9, 'then fix it')
      ]).map((s) => s.seq)
    ).toEqual([6])
  })

  it('names attached files the way the chat does', () => {
    const f = { ...lost, text: 'look\n\nAttached files:\n/a/b/one.pdf\n/c/two.mov' }
    expect((putBack(items, f, before, after)![5].msg as { text: string }).text).toBe('look\n📎 one.pdf · two.mov')
  })
})
