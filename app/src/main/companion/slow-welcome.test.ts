import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerFrame, WireChat, WireGroup } from '../../shared/companion-protocol'

/**
 * A phone reaching the Mac through a slow upload. iPhone 1.0.16 hangs up when the whole welcome is
 * not there 12 s after it began to connect, and dials again. The real ClientConn and RelayPacer, on
 * a made-up line that carries so many bytes a second, in order, and forgets nothing already on it.
 */
const h = vi.hoisted(() => ({
  keys: null as unknown,
  chats: [] as unknown[],
  tree: [] as unknown[]
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9', getPath: () => '/tmp/superagent-slow-welcome' },
  powerMonitor: { on: () => undefined }
}))
vi.mock('./identity', () => ({ machineId: () => 'ab'.repeat(32), signNonce: () => 'sig' }))
vi.mock('./conn-log', () => ({ connLog: () => undefined }))
vi.mock('./devices', () => ({
  allDeviceKeys: () => [{ id: 'iphone', keys: h.keys, next: false }],
  tokenMatches: () => true,
  touchDevice: () => undefined,
  commitRekey: () => undefined,
  beginRekey: () => null
}))
vi.mock('./log', () => ({
  eventsAfter: () => ({ events: [], hasMore: false }),
  logDiverged: () => false,
  tailStart: () => 0
}))
vi.mock('../store', () => ({ lastChatEventSeq: () => 0 }))
vi.mock('../drafts', () => ({ draftOf: () => '', saveDraft: () => undefined }))
vi.mock('./pairing', () => ({ pendingPairing: () => null, prettyHostname: () => 'Mac' }))
vi.mock('./phone-diagnostics', () => ({ savePhoneDiagnostic: () => ({ ok: true }) }))
vi.mock('./rpc', () => ({
  handleRpc: async () => ({ ok: true, result: 'answer' }),
  listTree: () => h.tree,
  listChats: () => h.chats,
  listSplits: () => []
}))
vi.mock('../browser', () => ({ openPanes: () => [] }))
vi.mock('../simulator', () => ({ openSimulators: () => [], deviceLabel: async () => '' }))
vi.mock('./index', () => ({ wireBrowser: () => null, notePhoneSeen: () => undefined }))
vi.mock('./battery', () => ({ readWireBattery: async () => null, noteBattery: () => undefined }))
vi.mock('../remote-control', () => ({
  handleRemoteRpc: async () => ({ ok: true }),
  remoteConnGone: () => undefined,
  remoteControlOn: () => false,
  remoteHeard: () => undefined,
  remoteWire: () => null
}))

import { aadFor, deriveKeys, Opener, Sealer } from './crypto'
import { RelayPacer } from './relay-pacer'
import { ClientConn } from './session'
import { sealedLength } from './fit-frame'

const M = 'ab'.repeat(32)
const keys = deriveKeys(Buffer.alloc(32, 7), M)
h.keys = keys
/** Connection.swift `_handshakeTimeout`. */
const PHONE_GIVES_UP = 12_000
/** TCP, TLS and the relay's own greeting, before the phone's hello is at the Mac. */
const DIAL = 500

/** The shape of the list that did not arrive on 2026-12-29: 683 chats, 475 of them closed agents. */
function realShaped(): { tree: WireGroup[]; chats: WireChat[] } {
  const id = (n: number): string => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  const chats = Array.from({ length: 683 }, (_, i): WireChat => {
    const worker = i >= 150
    return {
      ...(worker ? { conductor: 'session' as const, ticket: i } : {}),
      ...(i >= 208 ? { closed: true } : {}),
      id: id(i),
      workspaceId: id(9000 + (i % 40)),
      title: `Conversation ${i} about a page of the portal`,
      updatedAt: 1_798_000_000_000 + i,
      pinned: i < 8,
      pinnedAt: i < 8 ? 1_798_000_000_000 + i : null,
      live: i % 50 === 0,
      preview: `Last words of ${i}: `.padEnd(136, 'so it was done '),
      provider: i % 3 ? 'claude' : 'codex',
      cwd: '',
      pending: false,
      loop: null,
      favorite: false,
      favoriteAt: null,
      spaceId: undefined
    }
  })
  const tree = [
    {
      id: 'g',
      name: 'Projects',
      color: '',
      workspaces: Array.from({ length: 40 }, (_, i) => ({
        id: id(9000 + i),
        name: `project-${i}`,
        path: `/Users/someone/code/project-${i}`,
        kind: 'app',
        status: 'idle',
        branch: 'main',
        browserUrl: null,
        subrepos: [],
        iconRev: ''
      }))
    }
  ] as unknown as WireGroup[]
  return { tree, chats }
}

/** The Mac's one line to the relay, `rate` bytes a second, shared by every phone. */
class Line {
  private freeAt = Date.now()
  private phones = new Map<string, (d: string) => void>()
  readonly pacer: RelayPacer
  constructor(private rate: number) {
    this.pacer = new RelayPacer(
      (text) =>
        this.carry(Buffer.byteLength(text), () => {
          const f = JSON.parse(text) as { t: string; c?: string; d?: string }
          if (f.t === 'msg') this.phones.get(f.c!)?.(f.d!)
        }),
      (id) => this.carry(10, () => this.pacer.answered(id))
    )
  }
  private carry(bytes: number, then: () => void): void {
    this.freeAt = Math.max(this.freeAt, Date.now()) + (bytes / this.rate) * 1000
    setTimeout(then, this.freeAt + 40 - Date.now())
  }
  /** One dial of the phone, as 1.0.16 does it: the frames it got, and when it had its welcome. */
  async dial(
    name: string,
    waits = PHONE_GIVES_UP
  ): Promise<{ at: number | null; got: ServerFrame[] }> {
    const began = Date.now()
    const got: ServerFrame[] = []
    let at: number | null = null
    const sealer = new Sealer(keys.p2m, aadFor(M, 'p2m'))
    const opener = new Opener(keys.m2p, aadFor(M, 'm2p'))
    this.phones.set(name, (d) => {
      const f = JSON.parse(opener.open(d)!) as ServerFrame
      got.push(f)
      if (f.t === 'welcome') at ??= Date.now() - began
    })
    const pacer = this.pacer
    const conn = new ClientConn(
      name,
      {
        send: (c, d, first?: boolean) => pacer.send(c, JSON.stringify({ t: 'msg', c, d }), first),
        closeConn: () => undefined,
        get bufferedAmount() {
          return pacer.queuedBytes
        },
        get queued() {
          return pacer.queued
        }
      },
      () => undefined,
      () => undefined
    )
    this.conn = conn
    await vi.advanceTimersByTimeAsync(DIAL)
    const caps = ['chats-delta', 'direct', 'agent-page', 'bulk-delete', 'prompts', 'mac-asks']
    const hello = { t: 'hello', v: 1, device: 'iphone', token: 't', app: 'ios/1.0.16', caps }
    await conn.receive(sealer.seal(JSON.stringify(hello)))
    await vi.advanceTimersByTimeAsync(waits - DIAL)
    if (at === null) {
      this.phones.delete(name)
      pacer.drop(name)
      conn.dispose()
    }
    return { at, got }
  }
  conn!: ClientConn
}

/** What 1.0.16 holds after these frames: a list replaces, a delta only patches (Connection.swift). */
function held(got: ServerFrame[]): WireChat[] {
  let list: WireChat[] = []
  for (const f of got) {
    if (f.t === 'welcome' || f.t === 'chats') list = f.chats
    if (f.t === 'chatsDelta') {
      const by = new Map(f.chats.map((c) => [c.id, c]))
      list = list.map((c) => by.get(c.id) ?? c)
    }
  }
  return list
}
/** As its list shows them: closed agents hidden, a missing mark the same as "no". */
const shown = (chats: WireChat[]): unknown[] =>
  chats
    .filter((c) => !(c.conductor === 'session' && c.closed))
    .map((c) =>
      Object.fromEntries(
        Object.entries(c).filter(([, v]) => v !== null && v !== undefined && v !== false)
      )
    )

describe('the welcome through a slow upload', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(h, realShaped())
  })
  afterEach(() => void vi.useRealTimers())

  it('the list is the size the real one was', () => {
    const size = sealedLength(JSON.stringify({ t: 'welcome', tree: h.tree, chats: h.chats }))
    expect(size).toBeGreaterThan(430_000)
    expect(size).toBeLessThan(510_000)
  })

  for (const kb of [15, 30, 60, 120])
    it(`${kb} KB/s: in before the phone hangs up, and then the same list as ever`, async () => {
      const line = new Line(kb * 1000)
      const { at, got } = await line.dial('c1')
      expect(at).not.toBeNull()
      const first = got.find((f) => f.t === 'welcome')
      // Every chat the phone shows is there from the first moment: it forgets what is read of the rest.
      expect(shown(held([first!])).length).toBe(208)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(shown(held(got))).toEqual(shown(h.chats as WireChat[]))
      expect(first).toMatchObject({ tree: h.tree })
    })

  it('30 KB/s, dialling again and again: it gets in', async () => {
    const line = new Line(30_000)
    let tries = 0
    for (let at: number | null = null; at === null && tries < 10; tries++) {
      at = (await line.dial(`c${tries}`)).at
      if (at === null) await vi.advanceTimersByTimeAsync(3000)
    }
    expect(tries).toBe(1)
  })

  it('60 KB/s with another phone being sent a long chat: not behind all of that', async () => {
    const line = new Line(60_000)
    for (let i = 0; i < 40; i++)
      line.pacer.send('ipad', JSON.stringify({ t: 'x', d: 'x'.repeat(40_000) }))
    const { at } = await line.dial('c1')
    expect(at).not.toBeNull()
  })

  it('a change after the welcome goes as that change alone; closing an agent too', async () => {
    const line = new Line(120_000)
    const { got } = await line.dial('c1')
    await vi.advanceTimersByTimeAsync(10_000)
    const chats = (h.chats as WireChat[]).map((c) => ({ ...c }))
    const before = got.length
    line.conn.send({ t: 'chats', chats })
    chats[160] = { ...chats[160], closed: true }
    line.conn.send({ t: 'chats', chats: [...chats] })
    await vi.advanceTimersByTimeAsync(2000)
    expect(got.slice(before)).toMatchObject([{ t: 'chatsDelta', chats: [{ closed: true }] }])
    expect(shown(held(got))).toEqual(shown(chats))
    // Opened again on the Mac: one this phone was not sent before comes with the whole list.
    chats[400] = { ...chats[400], closed: undefined }
    line.conn.send({ t: 'chats', chats: [...chats] })
    await vi.advanceTimersByTimeAsync(5000)
    expect(got.at(-1)?.t).toBe('chats')
    expect(shown(held(got))).toEqual(shown(chats))
  })
})
