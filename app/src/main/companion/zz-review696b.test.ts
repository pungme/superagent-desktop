import { describe, it, expect } from 'vitest'
import { fitFrame, sealedLength, RELAY_FRAME_MAX as MAX } from './fit-frame'
import { baseOf, planChats } from './chats-delta'
import { stringifyForPhone as s } from './wire-json'
import { todayCards } from './today-cards'
import { Sealer } from './crypto'

const chat = (i: number, title = 't') => ({ id: `c${i}`, workspaceId: 'w', title, updatedAt: i, live: false, preview: 'p'.repeat(100) }) as any
const within = (w: string[]) => w.every((x) => sealedLength(x) <= MAX)

describe('review #696: frames', () => {
  it('delta with emoji, CJK and escapes is split with nothing lost', () => {
    for (const unit of ['😀', '漢', '"\\\n', 'a😀']) {
      const text = unit.repeat(1_500_000 / unit.length)
      const r = fitFrame({ t: 'delta', chatId: 'c', text }, MAX)
      expect(within(r.wires)).toBe(true)
      expect(r.wires.map((w) => JSON.parse(w).text).join('')).toBe(text)
    }
  })
  it('every shape stays under the limit', () => {
    const big = '漢😀"\n'.repeat(400_000)
    const many = Array.from({ length: 60_000 }, (_, i) => 'line ' + i)
    const frames: any[] = [
      { t: 'res', id: 'r', ok: true, result: big },
      { t: 'event', event: { chatId: 'c', seq: 1, ts: 1, data: { kind: 'assistant', id: 'a', text: big } } },
      { t: 'event', event: { chatId: 'c', seq: 2, ts: 1, data: { kind: 'diff', id: 'd', file: 'f', hunks: [{ removed: [], added: many }] } } },
      { t: 'chats', chats: Array.from({ length: 9000 }, (_, i) => chat(i)) },
      { t: 'welcome', machine: {}, tree: [], chats: Array.from({ length: 9000 }, (_, i) => chat(i)) },
      { t: 'tree', tree: [big] },
      { t: 'draft', chatId: 'c', text: big }
    ]
    for (const f of frames) {
      const r = fitFrame(f, MAX)
      expect(within(r.wires)).toBe(true)
      console.log('FRAME', f.t, f.event?.data.kind ?? '', '->', r.wires.length, r.note)
    }
  })
  it('F: a diff of many short lines still shows something on the phone', () => {
    const r = fitFrame({ t: 'event', event: { chatId: 'c', seq: 2, ts: 1, data: { kind: 'diff', id: 'd', file: 'f.lock', hunks: [{ removed: [], added: Array.from({ length: 60_000 }, (_, i) => 'line ' + i) }] } } } as any, MAX)
    expect(JSON.parse(r.wires[0]).event.data.kind).not.toBe('hidden')
  })
  it('G: chats left out of a shortened welcome arrive once they change', () => {
    const chats = Array.from({ length: 9000 }, (_, i) => chat(i))
    const base = baseOf(chats, s) // session.ts builds the base from the WHOLE list
    const sent = JSON.parse(fitFrame({ t: 'welcome', machine: {} as any, tree: [], chats }, MAX).wires[0]).chats
    const have = new Set(sent.map((c: any) => c.id))
    const changed = chats.map((c) => (c.id === 'c0' ? { ...c, live: true, updatedAt: 99_999 } : c))
    const { plan } = planChats(base, changed, s, true)
    console.log('G: phone has', have.size, 'of', chats.length, '; next send =', plan.kind)
    expect(have.has('c0') || plan.kind === 'full').toBe(true)
  })
  it('H: a welcome with a very big project list still reaches the phone', () => {
    const r = fitFrame({ t: 'welcome', machine: {} as any, tree: [{ n: 'x'.repeat(1_100_000) }] as any, chats: [chat(1)] }, MAX)
    expect(r.wires.length).toBe(1)
  })
  it('sealedLength is what the sealer makes', () => {
    const sealer = new (Sealer as any)(Buffer.alloc(32), Buffer.alloc(4), Buffer.alloc(0))
    for (const t of ['', 'a', 'ab', '漢😀'.repeat(1000)]) expect(sealer.seal(t).length).toBe(sealedLength(t))
  })
  it('today: caps and counts', () => {
    const card = (w: number, i: number) => ({ id: `${w}-${i}`, workspaceId: `w${w}`, title: '漢'.repeat(200), body: 'b'.repeat(4000), status: ['todo', 'doing', 'testing'][i % 3], chatId: null, branch: null, images: ['x'], tags: ['y'], position: i, createdAt: 1, updatedAt: 1 }) as any
    for (const [boards, per] of [[1, 59], [14, 80], [100, 30], [600, 3]]) {
      const open = Array.from({ length: boards }, (_, w) => Array.from({ length: per }, (_, i) => card(w, i))).flat()
      const out = todayCards(open)
      const real = out.filter((c) => !c.id.startsWith('more:'))
      const rest = out.filter((c) => c.id.startsWith('more:')).reduce((n, c) => n + Number(c.title.split(' ')[0].replace(/,/g, '')), 0)
      console.log('TODAY', boards, 'x', per, ': rows', real.length, 'lines', out.length - real.length, 'bytes', sealedLength(s(out)))
      expect(real.length + rest).toBe(open.length)
    }
  })
})
