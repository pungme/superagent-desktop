import { beforeEach, expect, it } from 'vitest'
import {
  handleMacAskRpc,
  linkMacAsks,
  macAsksChanged,
  openMacAsks,
  type MacAskDeps
} from './mac-asks-live'
import { MacAsks, OWN_MS } from './mac-asks'
import type { WireMacAsk } from '../../shared/mac-asks'
import type { CleanupCard } from '../../shared/cleanup-agent'
import type { OneChoice, OneLook, OneResult } from '../conductor-bulk-flow'
import { WorkUnread } from '../work-mark'
import { closeAnywayConfirm } from '../../shared/close-guard'

const A = 'iphone-1'
const B = 'ipad-1'
let did: unknown[] = []
let held: { mark: string; reason: string } | null
let mark: string
let one: (choice?: OneChoice) => OneResult
let look: OneLook
let card: CleanupCard | null
let old: ReturnType<MacAskDeps['oldAgents']>
let told: WireMacAsk[][] = []

const choose: Extract<OneResult, { kind: 'choose' }> = {
  kind: 'choose',
  title: 'WD-299 Backend latency fix',
  ticket: 299,
  unmerged: 3,
  branch: 'latency-fix'
}
beforeEach(() => {
  did = []
  told = []
  held = { mark: 'm1', reason: 'site 2' }
  mark = 'work-1'
  one = (c) => (c ? { kind: 'started' } : choose)
  look = choose
  card = null
  old = null
  linkMacAsks(
    {
      isAgent: (ws, c) => ws === 'w' && c === 'c',
      held: async () =>
        held && { mark: held.mark, words: closeAnywayConfirm('#299', 'unmerged', held.reason) },
      close: (_w, c) => void did.push(['close', c]),
      keepOpen: async () => void did.push(['keep']),
      deleteOne: async (_w, _c, choice) => {
        did.push(['delete', choice ?? null])
        return one(choice)
      },
      lookOne: async () => {
        did.push(['look'])
        return look
      },
      workMark: async () => {
        if (mark === 'unreadable') throw new WorkUnread('git timed out')
        return mark
      },
      cleanupCard: () => card,
      answerCleanup: async (a) => {
        did.push(a)
        card = null
        macAsksChanged('clean-up')
        return { text: 'You said yes: freed 6.0 GB of disk.' }
      },
      oldAgents: () => old,
      answerOldAgents: async (c, shown) => {
        did.push(['old', c, ...(shown ? [shown.length] : [])])
        old = null
      },
      setDays: async (d) => void did.push(['days', d])
    },
    (a) => void told.push(a)
  )
})
type R = { ok: boolean; result?: { text?: string; ask?: WireMacAsk }; error?: { code: string } }
const open = (kind: string, device = A, chatId = 'c'): Promise<R> =>
  handleMacAskRpc(device, 'macAsk.open', { kind, workspaceId: 'w', chatId }) as Promise<R>
const answer = (id: string, button: string, ids?: string[], device = A): Promise<R> =>
  handleMacAskRpc(device, 'macAsk.answer', { id, button, ...(ids ? { ids } : {}) }) as Promise<R>
const gone = { ok: false, error: { code: 'gone' } }

it('closes at once when nothing is held, and asks in the Mac’s words when something is', async () => {
  held = null
  expect(await open('close')).toEqual({ ok: true, result: {} })
  expect(did).toEqual([['close', 'c']])
  did = []
  held = { mark: 'm1', reason: 'site 2' }
  const { ask } = (await open('close')).result!
  expect(ask).toMatchObject({ kind: 'close', title: 'Close #299?' })
  expect(ask!.text).toContain('commits that are not on main yet')
  expect(did).toEqual([])
  expect((await answer(ask!.id, 'close')).ok).toBe(true)
  expect(did).toEqual([['close', 'c']])
  // Once.
  expect(await answer(ask!.id, 'close')).toMatchObject(gone)
  expect(did).toHaveLength(1)
})

it('“Keep it open” closes nothing', async () => {
  const { ask } = (await open('close')).result!
  await answer(ask!.id, 'keep')
  expect(did).toEqual([['keep']])
})

it('refuses another phone, a made-up answer, a made-up id, and one that ran out', async () => {
  const { ask } = (await open('close')).result!
  expect(await answer(ask!.id, 'close', [], B)).toMatchObject(gone)
  expect(await answer('mac-made-up', 'close')).toMatchObject(gone)
  expect(await answer(ask!.id, 'discard')).toMatchObject({
    ok: false,
    error: { code: 'bad-params' }
  })
  expect(await answer(ask!.id, 'close', ['x'])).toMatchObject({
    ok: false,
    error: { code: 'bad-params' }
  })
  expect(await open('close', A, 'someone-else')).toMatchObject({
    ok: false,
    error: { code: 'not-found' }
  })
  expect(
    await handleMacAskRpc(A, 'macAsk.open', { kind: 'merge', workspaceId: 'w', chatId: 'c' })
  ).toMatchObject({ ok: false })
  expect(did).toEqual([])
})

it('work that changed since: nothing is done, the question comes back as it reads now', async () => {
  const { ask } = (await open('close')).result!
  held = { mark: 'm2', reason: 'site 5' }
  const r = (await answer(ask!.id, 'close')).result!
  expect(did).toEqual([])
  expect(r.text).toMatch(/changed since you were asked/)
  expect(r.ask!.id).not.toBe(ask!.id)
  expect(r.ask!.text).toContain('site 5')

  const del = (await open('delete')).result!.ask!
  mark = 'work-2'
  did = []
  const again = (await answer(del.id, 'discard')).result!
  expect(did).toEqual([['look']])
  expect(again.ask!.id).not.toBe(del.id)
})

// Re-review 2026-12-27, M1: "nothing was done", while looking again had started the delete.
it('delete: work that landed meanwhile deletes nothing, and the phone is told what is true', async () => {
  for (const [now, says] of [
    [{ kind: 'clear' }, /nothing was done\. Nothing in it would be lost now: delete it again/],
    [{ kind: 'holds' }, /nothing was done\. It holds something to look at first/],
    [{ kind: 'running' }, /stop it first/],
    [{ kind: 'gone' }, /gone already/]
  ] as [OneLook, RegExp][])
    for (const button of ['merge', 'keep', 'discard']) {
      mark = 'work-1'
      one = (c) => (c ? { kind: 'started' } : choose)
      const { ask } = (await open('delete')).result!
      mark = 'work-2'
      look = now
      one = () => ({ kind: 'started' }) // what the real one does now, choice or not
      did = []
      const r = (await answer(ask!.id, button)).result!
      expect(did).toEqual([['look']])
      expect(r.text).toMatch(says)
      expect(r.ask).toBeUndefined()
    }
})

it('delete: landed on main without a new commit of its own is a change too', async () => {
  const { ask } = (await open('delete')).result!
  look = { kind: 'clear' }
  one = () => ({ kind: 'started' })
  did = []
  expect((await answer(ask!.id, 'keep')).result!.text).toMatch(/nothing was done/)
  expect(did).toEqual([['look'], ['look']])
  look = { ...choose, unmerged: 4 }
  one = (c) => (c ? { kind: 'started' } : choose)
  const b = (await open('delete')).result!.ask!
  expect((await answer(b.id, 'discard')).result!.ask!.text).toContain('4 commits')
})

it('work git cannot read counts as changed: nothing is closed or deleted', async () => {
  const del = (await open('delete')).result!.ask!
  mark = 'unreadable'
  did = []
  expect((await answer(del.id, 'discard')).result!.text).toMatch(
    /could not read .* nothing was done/
  )
  expect(did).toEqual([])
  // Asked while it cannot be read: no question that could be answered blind.
  const r = (await open('delete')).result!
  expect(r.text).toMatch(/could not read/)
  expect(r.ask).toBeUndefined()
  expect(did).toEqual([['delete', null]])
})

it('delete: the Mac’s three choices, and a merge that fails leaves the other two', async () => {
  const { ask } = (await open('delete')).result!
  expect(ask!.text).toBe(
    '3 commits on latency-fix are not on main yet. What should happen to them?'
  )
  expect(ask!.buttons.map((b) => [b.id, !!b.proof])).toEqual([
    ['merge', true],
    ['keep', false],
    ['discard', true]
  ])
  one = () => ({
    kind: 'failed',
    why: 'Its changes conflict with main. Nothing was merged or deleted.'
  })
  const r = (await answer(ask!.id, 'merge')).result!
  expect(r.ask!.text).toContain('conflict with main')
  expect(r.ask!.buttons.map((b) => b.id)).toEqual(['keep', 'discard'])
  one = () => ({ kind: 'started' })
  did = []
  expect((await answer(r.ask!.id, 'discard')).result).toEqual({})
  expect(did).toEqual([['look'], ['delete', 'discard']])
  one = () => ({ kind: 'running' })
  expect((await open('delete')).result!.text).toMatch(/stop it first/)
})

const question: CleanupCard = {
  type: 'question',
  items: [
    {
      id: 'cache:1',
      kind: 'cache',
      title: 'Gradle cache',
      what: 'Build files.',
      detail: 'last changed 40 days ago',
      bytes: 6e9
    },
    {
      id: 'proc:2',
      kind: 'process',
      title: 'node server.js',
      what: 'A left server.',
      detail: 'started 3 days ago',
      bytes: 4e8
    }
  ]
}
it('the clean-up card is on every phone, and any one of them answers it once', async () => {
  card = question
  macAsksChanged('clean-up')
  const [ask] = told.at(-1)!
  expect(openMacAsks()).toEqual([ask])
  // The same card said again is the same question.
  macAsksChanged('clean-up')
  expect(told).toHaveLength(1)
  expect(await answer(ask.id, 'go', [])).toMatchObject({ ok: false }) // nothing ticked
  expect(await answer(ask.id, 'go', ['cache:1', 'cache:other'])).toMatchObject({ ok: false }) // not on the card
  expect(did).toEqual([])
  const both = await Promise.all([
    answer(ask.id, 'go', ['cache:1']),
    answer(ask.id, 'go', ['proc:2'], B)
  ])
  expect(did).toEqual([{ type: 'question', ids: ['cache:1'] }])
  expect(both[1]).toMatchObject(gone)
  expect(told.at(-1)).toEqual([])
})

it('a card that changed or was answered on the Mac takes no answer, even before the phones heard', async () => {
  card = question
  macAsksChanged('clean-up')
  const [ask] = told.at(-1)!
  card = { type: 'question', items: [{ ...question.items[0], bytes: 9e9 }] }
  expect(await answer(ask.id, 'go', ['cache:1'])).toMatchObject(gone)
  const now = told.at(-1)![0]
  expect(now.items).toHaveLength(1)
  card = null
  expect(await answer(now.id, 'none')).toMatchObject(gone)
  expect(did).toEqual([])
})

it('the other two clean-up cards, and the first question about old agents', async () => {
  card = { type: 'choose', why: 'Downloads take 12 GB.', estimate: 'It could free about 12 GB.' }
  macAsksChanged('clean-up')
  await answer(told.at(-1)![0].id, 'ask')
  expect(did).toEqual([{ type: 'choose', pick: 'ask' }])
  did = []
  const items = Array.from({ length: 45 }, (_, i) => ({
    chatId: `o${i}`,
    title: `Agent ${i}`,
    project: 'Site',
    bytes: 1e6
  }))
  old = {
    at: 1,
    days: 30,
    bytes: 45e6,
    items,
    kept: [{ chatId: 'k', title: 'K', label: 'commits not on main' }]
  }
  macAsksChanged('old-agents')
  const ask = told.at(-1)![0]
  expect(ask.items).toHaveLength(40)
  expect(ask.note).toBe('And 5 more. Staying: 1 (commits not on main).')
  await answer(ask.id, 'days:14')
  expect(did).toEqual([['days', 14]])
  const next = openMacAsks()[0]
  expect(await answer(next.id, 'days:3')).toMatchObject({
    ok: false,
    error: { code: 'bad-params' }
  })
  await answer(next.id, 'now')
  expect(did.at(-1)).toEqual(['old', 'now', 45]) // all it was about, the five not listed too
  expect(openMacAsks()).toEqual([])
})

it('a question nobody answered runs out and does nothing', async () => {
  let now = 1_000
  const asks = new MacAsks(
    () => {},
    () => now
  )
  let acted = 0
  const ask = asks.open(A, {
    words: {
      kind: 'close',
      title: 't',
      text: '',
      buttons: [{ id: 'close', label: 'x', look: 'danger' }]
    },
    act: async () => (acted++, {})
  })
  now += OWN_MS
  expect(await asks.answer(A, ask.id, 'close', [])).toBe('gone')
  expect(acted).toBe(0)
})
