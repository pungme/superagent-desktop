import { describe, expect, it } from 'vitest'
import { fitFrame, RELAY_FRAME_MAX, sealedLength } from './fit-frame'
import { Sealer } from './crypto'
import type { ServerFrame, WireChat } from '../../shared/companion-protocol'

const MAX = RELAY_FRAME_MAX
const read = (wire: string): unknown => JSON.parse(wire)
const sizes = (frame: ServerFrame): { wires: string[]; note?: string } => {
  const out = fitFrame(frame, MAX)
  for (const w of out.wires) expect(sealedLength(w)).toBeLessThanOrEqual(MAX)
  return out
}
const chats = (n: number, preview: string): WireChat[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `chat-${i}`,
    workspaceId: 'w',
    title: `Chat ${i}`,
    updatedAt: i,
    live: false,
    pinned: i === 3,
    preview
  }))

describe('fitFrame', () => {
  it('knows what sealing makes of a text, multi-byte characters included', () => {
    for (const s of ['', 'a', 'ab', 'abc', 'ü🙂'.repeat(77)])
      expect(new Sealer(Buffer.alloc(32), Buffer.from('m')).seal(s).length).toBe(sealedLength(s))
  })
  it('leaves a frame that fits as it is', () => {
    const f: ServerFrame = { t: 'delta', chatId: 'c', text: 'hi' }
    expect(fitFrame(f, MAX)).toEqual({ wires: [JSON.stringify(f)] })
  })
  it('refuses an answer in words, under its own id', () => {
    const { wires, note } = sizes({ t: 'res', id: 'r7', ok: true, result: 'x'.repeat(900_000) })
    expect(read(wires[0])).toMatchObject({ t: 'res', id: 'r7', ok: false })
    expect((read(wires[0]) as { error: { message: string } }).error.message).toMatch(/1\.2 MB/)
    expect(note).toMatch(/refused/)
    expect(note).not.toMatch(/xxx/)
  })
  it('cuts the texts of an event and keeps its number', () => {
    const { wires } = sizes({
      t: 'event',
      event: {
        chatId: 'c',
        seq: 12,
        ts: 1,
        data: { kind: 'assistant', id: 'm', text: 'ü'.repeat(900_000) }
      }
    })
    const e = (read(wires[0]) as { event: { seq: number; data: { text: string } } }).event
    expect(e.seq).toBe(12)
    expect(e.data.text).toMatch(/^üü.*840,000 more characters, not sent to the phone\]$/s)
  })
  it('an event that cannot be cut goes hidden: a missing number reads as a gap', () => {
    const many = Array.from({ length: 200_000 }, () => 'abcdef')
    const { wires } = sizes({
      t: 'event',
      event: { chatId: 'c', seq: 13, ts: 1, data: { kind: 'x', many } as never }
    })
    expect(read(wires[0])).toMatchObject({ event: { seq: 13, data: { kind: 'hidden' } } })
  })
  it('splits streaming text, nothing lost and no character cut in two', () => {
    const text = '🙂a'.repeat(400_000)
    const { wires } = sizes({ t: 'delta', chatId: 'c', text })
    expect(wires.length).toBeGreaterThan(1)
    expect(wires.map((w) => (read(w) as { text: string }).text).join('')).toBe(text)
  })
  it('sends every chat, without its last words, before it leaves any out', () => {
    const { wires } = sizes({ t: 'chats', chats: chats(3000, 'p'.repeat(300)) })
    expect((read(wires[0]) as { chats: unknown[] }).chats).toHaveLength(3000)
  })
  it('of far too many chats the pinned and the latest go', () => {
    const { wires, note } = sizes({ t: 'chats', chats: chats(20_000, 'p') })
    const ids = (read(wires[0]) as { chats: { id: string }[] }).chats.map((c) => c.id)
    expect(ids).toContain('chat-3')
    expect(ids.at(-1)).toBe('chat-19999')
    expect(note).toMatch(/only 5000 of 20000/)
  })
  it('does not send what it cannot shorten without harm, and says so', () => {
    // A draft cut short would come back as the draft.
    const out = fitFrame({ t: 'draft', chatId: 'c', text: 'x'.repeat(1_000_000) }, MAX)
    expect(out.wires).toEqual([])
    expect(out.note).toMatch(/'draft' .* not sent/)
  })
})
