import { describe, expect, it } from 'vitest'
import { withMark } from './chat-marks'
import type { Keyed } from './transcript-merge'

const msg = (id: string, role = 'user', more = {}): Keyed => ({
  kind: 'msg',
  msg: { id, role, text: id, ...more }
})
const step = (id: string): Keyed => ({ kind: 'tool', tool: { id } })
const ids = (items: Keyed[]): string[] => items.map((i) => ((i.msg ?? i.tool) as { id: string }).id)

describe('what a phone did, in the open window', () => {
  const chat = [msg('u1'), msg('a1', 'assistant'), msg('u2'), step('t1'), msg('a2', 'assistant')]
  it('pins one message and leaves the others as they are', () => {
    const now = withMark(chat, { id: 'a1', pinned: true })
    expect(now.map((i) => !!(i.msg as { pinned?: boolean })?.pinned)).toEqual([
      false,
      true,
      false,
      false,
      false
    ])
    expect(now[0]).toBe(chat[0])
  })
  it('cuts the edited message and all that followed it', () => {
    expect(ids(withMark(chat, { id: 'u2', cut: true, newer: [] }))).toEqual(['u1', 'a1'])
  })
  it('keeps what was sent from this window meanwhile, also when the Mac has not logged it yet', () => {
    const now = [...chat, msg('u3'), msg('a3', 'assistant')]
    expect(ids(withMark(now, { id: 'u2', cut: true }))).toEqual(['u1', 'a1', 'u3', 'a3'])
  })
  it('takes a notice of the old turn along, and keeps one that came meanwhile', () => {
    const old = msg('n1', 'user', { source: 'superagent' })
    const now = [...chat, old, msg('n2', 'user', { source: 'superagent' }), msg('a3', 'assistant')]
    expect(ids(withMark(now, { id: 'u2', cut: true, newer: ['n2'] }))).toEqual([
      'u1',
      'a1',
      'n2',
      'a3'
    ])
    expect(ids(withMark([...chat, old], { id: 'u2', cut: true, newer: [] }))).toEqual(['u1', 'a1'])
  })
  it('changes nothing when the message is not here', () => {
    expect(withMark(chat, { id: 'gone', cut: true })).toBe(chat)
  })
})
