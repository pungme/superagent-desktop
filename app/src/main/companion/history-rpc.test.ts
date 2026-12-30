import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WireHistoryPage } from '../../shared/companion-protocol'

type Row = { chatId: string; seq: number; ts: number; kind: string; data: string }
const s = vi.hoisted(() => ({
  rows: [] as { chatId: string; seq: number; ts: number; kind: string; data: string }[],
  cuts: [] as { from: number; to: number; key: string }[],
  busy: false,
  asked: [] as unknown[][],
  told: [] as unknown[][],
  sends: [] as { text: string; localId?: string }[],
  sendOk: true,
  worker: {} as Record<string, unknown>,
  /** Runs while the worker has the request, before it answers. */
  meanwhile: null as (() => void) | null,
  files: [] as string[],
  until: { on: false, count: 0, startedAt: null, note: '' }
}))
vi.mock('../store', () => ({
  addChatCut: (_: string, c: (typeof s.cuts)[0]) => s.cuts.push(c),
  chatCuts: () => s.cuts,
  chatCwd: () => '/p',
  chatEventsBefore: (_: string, before: number) =>
    s.rows
      .filter((r) => r.seq < before)
      .reverse()
      [Symbol.iterator](),
  getChat: (id: string) => (id === 'c' ? { id, workspaceId: 'w' } : undefined),
  getChatProvider: () => 'claude',
  getWorkspacePath: () => '/p',
  lastChatEventSeq: () => s.rows.at(-1)?.seq ?? 0,
  tailChatTexts: () => s.rows.filter((r) => r.kind === 'user' || r.kind === 'assistant')
}))
vi.mock('../files', () => ({ listProjectFilesShared: async () => s.files }))
vi.mock('../transcripts', () => ({
  transcriptRequest: async (...a: unknown[]) => {
    s.asked.push(a)
    await Promise.resolve()
    s.meanwhile?.()
    return s.worker[a[0] as string]
  }
}))
vi.mock('../util', () => ({ broadcastToWindows: (...a: unknown[]) => s.told.push(a) }))
vi.mock('./log', () => ({
  clipForPhone: (e: unknown) => e,
  isGenerating: () => s.busy,
  record: (chatId: string, data: { kind: string }) => {
    const e = add(data)
    return { ...e, chatId, data }
  }
}))
vi.mock('./rpc', () => ({
  sendToChat: async (p: { text: string; localId?: string }) => {
    if (!s.sendOk) return { ok: false, error: { code: 'unavailable', message: 'no' } }
    if (!s.sends.some((x) => x.localId === p.localId)) s.sends.push(p)
    return { ok: true, result: {} }
  }
}))
vi.mock('../conductor-tools', () => ({
  setKeepGoingUntilDone: (_: string, on: boolean) => ((s.until.on = on), true),
  untilDoneOf: () => s.until
}))
import { chatHistoryBus } from '../chat-history-bus'
import { historyRpc, PAGE_BYTES, PAGE_EVENTS } from './history-rpc'

function add(data: Record<string, unknown> & { kind: string }): Row {
  const seq = (s.rows.at(-1)?.seq ?? 0) + 1
  const r = { chatId: 'c', seq, ts: seq, kind: data.kind, data: JSON.stringify(data) }
  s.rows.push(r)
  return r
}
const page = async (before: number): Promise<WireHistoryPage> => {
  const r = await historyRpc('history.before', { chatId: 'c', before })
  if (!r?.ok) throw new Error('no page')
  return r.result as WireHistoryPage
}
beforeEach(() => {
  Object.assign(s, {
    rows: [],
    cuts: [],
    busy: false,
    asked: [],
    told: [],
    sends: [],
    sendOk: true,
    meanwhile: null
  })
  s.worker = { cut: { id: 'u2', removed: 2 }, pin: 'a1', pins: [] }
  s.until = { on: false, count: 0, startedAt: null, note: '' }
})

describe('older messages, page by page', () => {
  it('reaches the first one, with no number missing or twice', async () => {
    for (let i = 0; i < 1234; i++)
      add(
        i % 7 === 0
          ? { kind: 'user', id: `u${i}`, text: `message ${i}` }
          : { kind: 'tool', id: `t${i}`, name: 'Bash', detail: 'x'.repeat(i % 3 ? 40 : 4000) }
      )
    const got: number[] = []
    let before = 1235
    for (let n = 0; n < 50; n++) {
      const p = await page(before)
      expect(p.events.length).toBeLessThanOrEqual(PAGE_EVENTS)
      expect(Buffer.byteLength(JSON.stringify(p)) * (4 / 3)).toBeLessThan(PAGE_BYTES * 1.05)
      got.unshift(...p.events.map((e) => e.seq))
      if (p.atStart) break
      before = p.events[0].seq
    }
    expect(got).toEqual(Array.from({ length: 1234 }, (_, i) => i + 1))
  })
  it('keeps the place of a step no answer could carry', async () => {
    add({
      kind: 'diff',
      id: 'd',
      file: 'a',
      hunks: [{ added: ['x'.repeat(2_000_000)], removed: [] }]
    })
    const p = await page(2)
    expect(p.events).toHaveLength(1)
    expect(p.events[0].data).toMatchObject({ kind: 'notice' })
    expect(p.atStart).toBe(true)
  })
  it('hides a wake-up’s steps also when the page begins inside its turn', async () => {
    add({
      kind: 'user',
      id: 'n',
      source: 'superagent',
      text: '[Superagent] heartbeat: nothing happened for 10 min.'
    })
    for (let i = 0; i < PAGE_EVENTS + 5; i++)
      add({ kind: 'tool', id: `t${i}`, name: 'Bash', detail: '' })
    const p = await page(s.rows.length + 1)
    expect(p.atStart).toBe(false)
    expect(new Set(p.events.map((e) => (e.data as { kind: string }).kind))).toEqual(
      new Set(['hidden'])
    )
  })
  it('shows nothing of what Edit & resend took out', async () => {
    for (const id of ['u1', 'u2', 'u3']) add({ kind: 'user', id, text: id })
    s.cuts = [{ from: 2, to: 3, key: 'k' }]
    expect((await page(4)).events.map((e) => (e.data as { kind: string }).kind)).toEqual([
      'user',
      'hidden',
      'user'
    ])
  })
})

describe('Edit & resend', () => {
  const edit = (more = {}): ReturnType<typeof historyRpc> =>
    historyRpc('history.editResend', {
      chatId: 'c',
      seq: 3,
      text: 'second, better',
      localId: 'k1',
      ...more
    })
  beforeEach(() => {
    add({ kind: 'user', id: 'u1', text: 'first' })
    add({ kind: 'assistant', id: 'a1', text: 'ok' })
    add({ kind: 'user', id: 'u2', text: 'second' })
    add({ kind: 'assistant', id: 'a2', text: 'wrong' })
  })
  const cutsMade = (): number => s.asked.filter((a) => a[0] === 'cut').length

  it('cuts, tells the windows and the phones, then sends', async () => {
    expect(await edit()).toMatchObject({ ok: true })
    expect(cutsMade()).toBe(1)
    expect(s.cuts).toEqual([{ from: 3, to: 5, key: 'k1' }])
    expect(s.rows.at(-1)!.data).toBe(JSON.stringify({ kind: 'cut', from: 3, to: 5 }))
    expect(s.told).toEqual([['chat:marked', { chatId: 'c', id: 'u2', cut: true, newer: [] }]])
    expect(s.sends.map((x) => x.text)).toEqual(['second, better'])
  })
  it('keeps a message the Mac sends while the cut is on its way, everywhere', async () => {
    s.meanwhile = () => {
      s.meanwhile = null
      add({ kind: 'user', id: 'u3', text: 'from the Mac, just now' })
      s.busy = true
    }
    expect(await edit()).toMatchObject({ ok: true })
    // The worker is told where the check ended, to refuse what it can still see.
    expect(s.asked[0]).toEqual(['cut', 'c', { seq: 3, to: 5 }])
    expect(s.cuts).toEqual([{ from: 3, to: 5, key: 'k1' }])
    // On a phone that is there...
    expect(JSON.parse(s.rows.at(-1)!.data)).toEqual({ kind: 'cut', from: 3, to: 5 })
    // ...on one that reads back later...
    const kinds = (await page(100)).events.map((e) => (e.data as { kind: string }).kind)
    expect(kinds).toEqual(['user', 'assistant', 'hidden', 'hidden', 'user', 'cut'])
    // ...and in the window.
    expect(s.told).toEqual([['chat:marked', { chatId: 'c', id: 'u2', cut: true, newer: ['u3'] }]])
    // The edit goes out too, once, after it.
    expect(s.sends.map((x) => x.text)).toEqual(['second, better'])
  })
  it('a repeated send cuts once and sends once, at the same time or later', async () => {
    await Promise.all([edit(), edit()])
    await edit()
    expect(cutsMade()).toBe(1)
    expect(s.sends).toHaveLength(1)
  })
  it('a send that failed after the cut goes again without another cut', async () => {
    s.sendOk = false
    expect(await edit()).toMatchObject({ ok: false })
    s.sendOk = true
    expect(await edit()).toMatchObject({ ok: true })
    expect(cutsMade()).toBe(1)
    expect(s.sends).toHaveLength(1)
  })
  it('refuses in words while the agent works, and removes nothing', async () => {
    s.busy = true
    const r = await edit()
    expect(r).toMatchObject({ ok: false, error: { message: expect.stringContaining('working') } })
    expect(cutsMade()).toBe(0)
    expect(s.sends).toEqual([])
  })
  it('refuses when a newer message came, or the Mac’s copy moved on', async () => {
    s.worker.cut = null
    expect(await edit()).toMatchObject({ ok: false })
    add({ kind: 'user', id: 'u3', text: 'from the Mac' })
    expect(await edit()).toMatchObject({ ok: false })
    expect(cutsMade()).toBe(1)
    expect(s.cuts).toEqual([])
    expect(s.sends).toEqual([])
  })
  it('a notice of Superagent after it does not count as a newer message', async () => {
    add({ kind: 'user', id: 'n', source: 'superagent', text: '[Superagent] x went idle' })
    expect(await edit()).toMatchObject({ ok: true })
  })
})

describe('the rest', () => {
  it('pins by number and tells the windows and the phones; words when it is not there', async () => {
    const heard: string[] = []
    chatHistoryBus.on('changed', (id) => heard.push(id))
    expect(await historyRpc('history.pin', { chatId: 'c', seq: 2, on: true })).toMatchObject({
      ok: true
    })
    expect(s.told).toEqual([['chat:marked', { chatId: 'c', id: 'a1', pinned: true }]])
    expect(heard).toEqual(['c'])
    s.worker.pin = null
    expect(await historyRpc('history.pin', { chatId: 'c', seq: 2, on: true })).toMatchObject({
      ok: false
    })
  })
  it('switches Until done and says where it stands', async () => {
    const r = await historyRpc('history.untilDone', { chatId: 'c', on: true })
    expect(r).toMatchObject({ ok: true, result: { on: true, count: 0, max: 50 } })
  })
  it('finds files, a match in the name first, no folders', async () => {
    s.files = ['app/', 'app/main/index.ts', 'app/app.ts', 'docs/notes.md']
    const r = await historyRpc('history.files', { chatId: 'c', query: 'APP' })
    expect(r).toMatchObject({ result: { files: ['app/app.ts', 'app/main/index.ts'] } })
  })
  it('knows no chat it was not told of', async () => {
    expect(await historyRpc('history.pins', { chatId: 'x' })).toMatchObject({ ok: false })
  })
})
