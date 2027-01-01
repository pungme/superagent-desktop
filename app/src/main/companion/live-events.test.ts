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
  h.nothing({ createPushDigest: () => h.nothing(), digestSender: () => () => undefined })
)
vi.mock('electron', () => h.nothing({ powerMonitor: { on: () => undefined } }))
vi.mock('../agent', () => h.nothing({ listSessions: () => [] }))
vi.mock('../store', () => h.nothing({ isIncognitoChat: (id: string) => id === 'secret' }))
vi.mock('../util', () => h.nothing())
vi.mock('./battery', () => h.nothing())
vi.mock('./status', () => h.nothing())
vi.mock('./reaper', () => h.nothing())
vi.mock('./push', () => h.nothing())
vi.mock('./plus', () => h.nothing())
vi.mock('./conn-log', () => h.nothing())
vi.mock('./identity', () => h.nothing())
vi.mock('./rpc', () => h.nothing({ listChats: () => [], listTree: () => [] }))
vi.mock('../remote-control', () => h.nothing())
vi.mock('../remote-control/guarded-ipc', () => h.nothing())
vi.mock('../push-intent', () => h.nothing())
vi.mock('../conductor-store', () => h.nothing())

import { startCompanion } from './index'
import { logBus } from './log'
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
