import { expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import type { WireEvent } from '../../shared/companion-protocol'

/**
 * What index.ts does with a chat's live events: the real startCompanion, with stand-ins for the
 * phone's connection and everything else the Mac has.
 */
const h = vi.hoisted(() => {
  /** A module of which every export is a function that does nothing. */
  const nothing = (own: object = {}): object =>
    new Proxy(own, {
      has: (_, k) => k !== 'then',
      get: (o, k) => (k in o ? o[k as never] : k === 'then' ? undefined : () => undefined)
    })
  class FakeConn {
    authenticated = true
    fullPhone = true
    heard = true
    subs = new Set(['c'])
    behind = false
    sent: string[] = []
    held: string[] = []
    constructor(readonly id: string) {
      made.conn = this
    }
    replaying = (): boolean => this.behind
    heldBack = (e: WireEvent): void => void this.held.push(e.data.kind)
    send = (f: { t: string }): void => void this.sent.push(f.t)
  }
  const made = {
    nothing,
    FakeConn,
    noted: [] as { chatId: string; line: string; about?: string }[],
    pushes: 0,
    relay: null as unknown as EventEmitter,
    conn: null as unknown as FakeConn
  }
  return made
})
const bus = vi.hoisted(() => async (names: string[], own: object = {}) => {
  const { EventEmitter: E } = await import('events')
  return h.nothing({ ...own, ...Object.fromEntries(names.map((n) => [n, new E()])) })
})
vi.mock('./relay-client', async () => {
  const { EventEmitter: E } = await import('events')
  return {
    RelayClient: class extends E {
      start = (): void => undefined
      constructor() {
        super()
        h.relay = this as never
      }
    }
  }
})
vi.mock('./session', () => ({ ClientConn: h.FakeConn }))
vi.mock('./log', () => bus(['logBus'], { generatingChats: () => [] }))
vi.mock('../drafts', () => bus(['draftBus']))
vi.mock('../browser', () => bus(['browserBus']))
vi.mock('../simulator', () => bus(['simBus']))
vi.mock('../hooks', () => bus(['hookBus']))
vi.mock('../loops', () => bus(['loopsBus']))
vi.mock('../saved-prompts', () => bus(['savedPromptsBus']))
vi.mock('../prompt-library', () => bus(['promptLibraryBus']))
vi.mock('./pairing', () => bus(['pairingBus']))
vi.mock('./devices', () => h.nothing({ listDevices: () => [] }))
vi.mock('./push-digest', () =>
  h.nothing({ createPushDigest: () => h.nothing({ note: (_: string, m: never) => void h.noted.push(m) }), digestSender: () => () => undefined })
)
vi.mock('electron', () => h.nothing({ powerMonitor: { on: () => undefined }, powerSaveBlocker: { start: () => 1, stop: () => undefined } }))
vi.mock('../agent', () => h.nothing({ listSessions: () => [] }))
vi.mock('../store', () =>
  h.nothing({
    isIncognitoChat: (id: string) => id === 'secret',
    getChatIdBySession: (s: string) => ({ 's-secret': 'secret', 's-c': 'c' })[s],
    getChat: (id: string) => (id === 'secret' || id === 'c' ? { id, title: `${id} title` } : undefined),
    tailChatEvents: () => []
  })
)
vi.mock('../util', () => h.nothing())
vi.mock('./battery', () => h.nothing())
vi.mock('./status', () => h.nothing())
vi.mock('./reaper', () => h.nothing())
vi.mock('./push', () => h.nothing({ pushTargets: () => (h.pushes++, []) }))
vi.mock('./plus', () => h.nothing())
vi.mock('./conn-log', () => h.nothing())
vi.mock('./identity', () => h.nothing())
vi.mock('./rpc', () => h.nothing({ listChats: () => [], listTree: () => [] }))
vi.mock('../remote-control', () => h.nothing())
vi.mock('../remote-control/guarded-ipc', () => h.nothing())
vi.mock('../push-intent', () => h.nothing({ takeNotice: (id: string) => `${id} is finished` }))
vi.mock('../conductor-store', () => h.nothing())

import { startCompanion } from './index'
import { logBus } from './log'
import { hookBus } from '../hooks'
import { noteIncognitoSessionId } from '../incognito-ids'
import { chatHistoryBus } from '../chat-history-bus'

it('a live event goes to the phone, or, while its chat is caught up, tells the held text', () => {
  startCompanion()
  h.relay.emit('open', { conn: 'c1' })
  const say = (kind: string): void =>
    void logBus.emit('event', { event: { chatId: 'c', seq: 1, ts: 1, data: { kind, text: '' } } })
  h.conn.behind = true
  say('assistant')
  expect(h.conn).toMatchObject({ held: ['assistant'], sent: [] })
  h.conn.behind = false
  say('assistant')
  expect(h.conn).toMatchObject({ held: ['assistant'], sent: ['event'] })
})

it('changed pins are told to the app, never of an incognito chat, nor to the share sheet’s link', () => {
  h.conn.sent = []
  chatHistoryBus.emit('changed', 'secret')
  expect(h.conn.sent).toEqual([])
  h.conn.fullPhone = false
  chatHistoryBus.emit('changed', 'c')
  expect(h.conn.sent).toEqual([])
  h.conn.fullPhone = true
  chatHistoryBus.emit('changed', 'c')
  expect(h.conn.sent).toEqual(['history'])
})

it('a project’s push says a chat’s news and name, never an incognito chat’s', () => {
  vi.useFakeTimers()
  for (const sessionId of ['s-secret', 's-c'])
    hookBus.emit('event', { workspaceId: 'w', event: 'Stop', status: 'idle', sessionId, detail: '' })
  vi.advanceTimersByTime(2_000)
  vi.useRealTimers()
  expect(h.noted).toMatchObject([{ chatId: 'c', line: 'c is finished', about: 'c title' }])
  expect(JSON.stringify(h.noted)).not.toContain('secret')
})

it('no request of an incognito chat goes to a phone, also when its chat was just deleted', () => {
  noteIncognitoSessionId('s-gone')
  const ask = (sessionId: string, kind?: string): void =>
    void hookBus.emit('approval', { requestId: `r-${sessionId}`, workspaceId: 'w', sessionId, toolName: 'Bash', preview: 'Bash: ls', kind, expiresAt: 1 })
  h.pushes = 0
  for (const kind of [undefined, 'login', 'key', 'browser']) for (const s of ['s-secret', 's-gone']) ask(s, kind)
  expect(h.pushes).toBe(0)
  ask('s-c')
  expect(h.pushes).toBe(1)
})
