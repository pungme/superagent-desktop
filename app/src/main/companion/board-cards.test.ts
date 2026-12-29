import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Card } from '../store'
import { boardForPhone, bodyFromPhone, sentWhole } from './board-cards'
import { RELAY_FRAME_MAX, sealedLength } from './fit-frame'
import { stringifyForPhone } from './wire-json'

const kv = vi.hoisted(() => new Map<string, string>())
vi.mock('../store', () => ({
  kvGet: (k: string) => kv.get(k),
  kvSet: (k: string, v: string) => void kv.set(k, v)
}))
beforeEach(() => kv.clear())

const text = (i: number): string => `${i} start ${'word '.repeat(300)}THE END ${i}`
const cards = (n: number): Card[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `k${i}`,
    workspaceId: 'w',
    title: `Card ${i}`,
    body: i % 10 === 0 ? 'short' : text(i),
    status: 'todo',
    chatId: null,
    branch: null,
    images: [],
    tags: [],
    position: i,
    createdAt: 1,
    updatedAt: 1
  }))

describe('boardForPhone', () => {
  it('a board that fits goes whole, and saves as it is sent', () => {
    const list = cards(20)
    expect(boardForPhone(list)).toBe(list)
    expect(bodyFromPhone(list[1], 'new words')).toBe('new words')
  })
  it('a board over one message keeps every card, its long texts cut and saying so', () => {
    const list = cards(1200)
    expect(sealedLength(JSON.stringify(list))).toBeGreaterThan(RELAY_FRAME_MAX)
    const out = boardForPhone(list)
    expect(out).toHaveLength(1200)
    expect(sealedLength(JSON.stringify(out))).toBeLessThan(RELAY_FRAME_MAX)
    expect(out[10].body).toBe('short')
    expect(out[1].body).toMatch(/^1 start .*more characters on the Mac, [0-9a-f]{10}\]$/s)
  })
  it('texts of Done cards are cut first, open ones only if that is not enough', () => {
    const mixed = (n: number): Card[] =>
      cards(n).map((c, i) => ({ ...c, status: i % 2 ? 'done' : 'todo' }))
    const open = (l: Card[]): number =>
      Math.min(
        ...l.filter((c) => c.status === 'todo' && c.body !== 'short').map((c) => c.body.length)
      )
    const list = mixed(600)
    const out = boardForPhone(list)
    expect(sealedLength(JSON.stringify(out))).toBeLessThan(RELAY_FRAME_MAX)
    expect(out.filter((c, i) => c.status === 'todo' && c !== list[i])).toEqual([])
    expect(out.some((c, i) => c.status === 'done' && c !== list[i])).toBe(true)
    expect(open(boardForPhone(mixed(1400)))).toBeGreaterThan(200)
  })
  it('a save puts back what was cut, or is refused', () => {
    const list = cards(1200)
    const out = boardForPhone(list)
    // Only the title changed: the phone sends the text along as it got it.
    expect(bodyFromPhone(list[1], out[1].body)).toBe(text(1))
    // Words changed or added before the line: the rest follows them.
    expect(bodyFromPhone(list[1], out[1].body.replace('1 start', 'ONE'))).toBe(
      text(1).replace('1 start', 'ONE')
    )
    // The line taken away or damaged: the rest would be lost.
    expect(bodyFromPhone(list[1], 'all new')).toBeNull()
    expect(bodyFromPhone(list[1], out[1].body.slice(0, -1))).toBeNull()
    // Twice: which one counts is not certain.
    expect(bodyFromPhone(list[1], out[1].body + out[1].body.slice(-70))).toBeNull()
  })
})

describe('a save belongs to the send it came from', () => {
  const body = Array.from({ length: 1200 }, (_, i) => `n${i} `).join('')
  const card = { id: 'two', body }
  /** The card as a phone gets it; less room (a longer list) cuts it shorter. */
  const sent = (room: number, of = body): string =>
    boardForPhone([{ ...cards(1)[0], id: 'two', body: of }], room)[0].body
  const LONG = 7000
  const SHORT = 4000
  const edit = (s: string): string => s.replace('n0 ', 'NEW ')

  it('cut long, then short; the long one is saved: nothing doubled', () => {
    const long = sent(LONG)
    expect(long.length).toBeGreaterThan(sent(SHORT).length + 1000)
    expect(bodyFromPhone(card, edit(long))).toBe(edit(body))
  })
  it('cut short, then long; the short one is saved: nothing lost', () => {
    const short = sent(SHORT)
    expect(sent(LONG).length).toBeGreaterThan(short.length + 1000)
    expect(bodyFromPhone(card, edit(short))).toBe(edit(body))
  })
  it('two phones: the first save lands, the second is refused as the text has changed', () => {
    const one = sent(LONG)
    const two = sent(SHORT)
    const after = bodyFromPhone(card, edit(one)) as string
    expect(bodyFromPhone({ ...card, body: after }, two)).toBeNull()
  })
  it('changed on the Mac since, also to the same length: refused', () => {
    const got = sent(LONG)
    expect(bodyFromPhone({ ...card, body: body + 'more' }, got)).toBeNull()
    expect(bodyFromPhone({ ...card, body: body.replace('n900 ', 'x900 ') }, got)).toBeNull()
    expect(bodyFromPhone({ ...card, body: 'short now' }, got)).toBeNull()
  })
  it('an edited count or code: refused', () => {
    const got = sent(LONG)
    const n = /\[([\d,]+) more/.exec(got)![1]
    for (const other of ['0', '1', '1,000', '999,999', ',', n.replace(/\d$/, (d) => `${9 - +d}`)])
      expect(bodyFromPhone(card, got.replace(`[${n} more`, `[${other} more`))).toBeNull()
    // One phone's count with another phone's code.
    const other = /Mac, (\w+)\]/.exec(sent(SHORT))![1]
    expect(bodyFromPhone(card, got.replace(/Mac, \w+\]/, `Mac, ${other}]`))).toBeNull()
  })
  it('a restart in between: the same answers', async () => {
    const got = sent(LONG)
    vi.resetModules()
    const again = await import('./board-cards')
    expect(again.bodyFromPhone(card, edit(got))).toBe(edit(body))
    expect(again.bodyFromPhone(card, 'all new')).toBeNull()
    expect(again.bodyFromPhone(card, got.slice(0, got.indexOf('\n\n…')))).toBeNull()
  })
  it('without the line: refused while this phone holds a cut text, however much of it is there', () => {
    const got = sent(SHORT)
    const bare = got.slice(0, got.indexOf('\n\n…'))
    expect(bodyFromPhone(card, bare)).toBeNull()
    // A note put on top on the Mac moves the old head to where the hidden part was.
    expect(bodyFromPhone({ ...card, body: `STATUS: waiting. ${body}` }, bare)).toBeNull()
    expect(bodyFromPhone(card, `${bare}${body.slice(-300)}`)).toBeNull()
    // Never sent cut: any text is the person's.
    expect(bodyFromPhone({ id: 'other', body }, 'all new')).toBe('all new')
  })
  it('sent whole, by the list or in an answer: that phone may write anything, another may not', () => {
    const one = [{ ...cards(1)[0], id: 'two', body }]
    for (const phone of ['a', 'b', 'c']) boardForPhone(one, SHORT, phone)
    boardForPhone(one, undefined, 'a')
    sentWhole('c', 'two')
    expect(bodyFromPhone(card, 'Done, see the PR.', 'a')).toBe('Done, see the PR.')
    expect(bodyFromPhone(card, 'Done, see the PR.', 'c')).toBe('Done, see the PR.')
    expect(bodyFromPhone(card, 'Done, see the PR.', 'b')).toBeNull()
  })
  it('sent whole, but an old cut copy is still on that screen: without its line it is refused', () => {
    const got = sent(SHORT)
    const old = got.slice(0, got.indexOf('\n\n…'))
    sentWhole('', 'two')
    for (const now of [body, `STATUS: waiting. ${body}`, body.replace('n700 ', 'changed ')])
      for (const text of [old, edit(old), `${old}\nCalled them.`])
        expect(bodyFromPhone({ ...card, body: now }, text)).toBeNull()
    // Changed on the Mac right behind the cut.
    const next = `${old}NEW WORDS ${body.slice(old.length)}`
    expect(bodyFromPhone({ ...card, body: next }, old)).toBeNull()
  })
  it('sent whole: rewriting and shortening work, at the other lengths a text may be cut at too', () => {
    const got = sent(SHORT)
    const at = got.indexOf('\n\n…')
    sentWhole('', 'two')
    const texts = [100, 250, 500, 1000, 2000, 3000, at - 30, at + 20, at + 300]
      .filter((n) => n !== at)
      .map((n) => body.slice(0, n))
    texts.push('', 'Done, see the PR.', edit(body), body.slice(0, at) + 'X' + body.slice(at + 1))
    for (const text of texts) expect(bodyFromPhone(card, text)).toBe(text)
  })
  it('a list too big even without its texts is not sent, so nothing changes hands', () => {
    boardForPhone([{ ...cards(1)[0], id: 'two', body }], 100, 'a')
    expect(bodyFromPhone(card, 'short', 'a')).toBe('short')
  })
  it('words after the line are kept, after the rest', () => {
    const got = sent(LONG)
    expect(bodyFromPhone(card, `${got}\nCalled them, ok.`)).toBe(`${body}\nCalled them, ok.`)
    expect(bodyFromPhone(card, `${got}Called them.`)).toBe(`${body}\nCalled them.`)
    expect(bodyFromPhone(card, edit(`${got}\n\nOne\nTwo`))).toBe(edit(`${body}\n\nOne\nTwo`))
    expect(bodyFromPhone(card, `${got}\n`)).toBe(body)
    expect(bodyFromPhone(card, got + got)).toBeNull()
  })
  it('line breaks and emoji at the cut come back as they were', () => {
    for (const odd of ['\n', '\n\n\n', '😀', 'x😀', ' \n '])
      for (let at = 3994; at <= 4001; at++) {
        const of = 'a'.repeat(at) + odd + body
        const got = sent(9000, of)
        expect(got.length).toBeLessThan(4100)
        const wire = (JSON.parse(stringifyForPhone(got)) as string) ?? ''
        expect(bodyFromPhone({ id: 'two', body: of }, wire)).toBe(of)
      }
  })
  it('a card whose own words end with such a line is saved like any other', () => {
    const own = `Seen on the phone:\n\n… [12 more characters on the Mac, 0123456789]`
    expect(bodyFromPhone({ id: 'own', body: own }, `New. ${own}`)).toBe(`New. ${own}`)
  })
})
