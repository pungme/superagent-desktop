import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { EventEmitter } from 'events'
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, randomBytes } from 'crypto'
import { existsSync, mkdirSync, statSync } from 'fs'
import WebSocket from 'ws'

interface RelayServer {
  address: () => { port: number } | null
  close: () => void
}

/**
 * The whole desktop side against a real relay and a fake phone:
 * pair → hello/welcome → subscribe/replay → chat.send → live event → approval.
 * Electron and the SQLite store are replaced with in-memory stand-ins; the
 * crypto, the relay client, the sessions and the RPC table are the real ones.
 */

const h = vi.hoisted(() => {
  // No battery: the phone reads frames in strict order, and a real MacBook's `pmset` reading (late
  // when the Mac is busy, or a level change during a long run) slipped a 'battery' frame between them
  // ("expected a 'battery' frame to match an 'event'", 2026-12-01). battery.ts reads this as "none".
  process.env.COVE_E2E_BATTERY = 'none'
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require('events') as typeof import('events')
  return {
    agentBus: new EventEmitter(),
    hookBus: new EventEmitter(),
    cleared: [] as ((ids: string[]) => void)[],
    drafts: new Map<string, string>(),
    kv: new Map<string, string>(),
    /** conductor-cleanup's door for the phone, set by the test that uses it. */
    removedCopies: [] as string[],
    unkept: 'none' as 'none' | 'changes' | 'unknown',
    merges: 0,
    queued: [] as { id: string; text: string }[],
    /** Every open card of every board; also what any one board lists. */
    cards: [] as Record<string, unknown>[],
    mergeGate: null as Promise<void> | null,
    mergeAnswer: { ok: true, committed: true } as { ok: boolean; reason?: string; committed?: boolean },
    bulk: {} as typeof import('../conductor-cleanup').bulkForPhone,
    devices: new Map<
      string,
      {
        id: string
        name: string
        model: string
        secret: Buffer
        token: string
        pushToken: string | null
      }
    >(),
    events: new Map<string, { seq: number; kind: string; data: string; ts: number }[]>(),
    items: new Map<string, unknown[]>(),
    stopped: [] as string[],
    sessions: new Map<
      string,
      { id: string; chatId?: string; workspaceId?: string; owned: boolean }
    >(),
    sent: [] as {
      id: string
      text: string
      from: string
      localId?: string
      replyTo?: { role: string; text: string }
    }[],
    /** The agent takes no message with this id. */
    refuse: '' as string,
    /** The opening message of every chat a branch was cut for, in order. */
    branchCuts: [] as string[],
    created: [] as string[],
    /** Where the next branch cut puts its copy; null: no copy (no repo here). */
    cutTo: null as string | null,
    /** Each chat's own copy of the project, once one is cut for it. */
    chatCwd: new Map<string, string>(),
    /** The folder every agent was started in, in order. */
    startedIn: [] as (string | undefined)[],
    gates: new Map<string, boolean>(),
    identityPem: '' as string,
    /** What the conversation's browser pane was sent (browser.input). */
    paneEvents: [] as { type: string; x?: number; y?: number; deltaY?: number; keyCode?: string }[],
    paneTyped: [] as string[],
    /** Whether c1 has a browser pane open, and on what. */
    paneUrl: '' as string
  }
})

// One pane, for c1, that records what it is sent instead of being a page.
vi.mock('../browser', async (importOriginal) => {
  const real = await importOriginal<typeof import('../browser')>()
  const wc = {
    isDestroyed: () => false,
    getURL: () => h.paneUrl,
    sendInputEvent: (e: { type: string }) => void h.paneEvents.push(e),
    insertText: async (t: string) => void h.paneTyped.push(t)
  }
  return {
    ...real,
    getPaneWebContents: (id: string) => (id === 'w1::c1' && h.paneUrl ? wc : undefined),
    paneViewSize: (id: string) => (id === 'w1::c1' ? { width: 1000, height: 800 } : null),
    holdCompositing: () => undefined,
    skipNativeMenuFor: () => undefined
  }
})

vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9', getPath: () => '/tmp/superagent-e2e' },
  safeStorage: {
    isEncryptionAvailable: () => false
  },
  ipcMain: { handle: () => undefined, on: () => undefined },
  powerMonitor: { on: () => undefined },
  powerSaveBlocker: { start: () => 1, stop: () => undefined },
  BrowserWindow: { getAllWindows: () => [] }
}))

vi.mock('../util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../util')>()),
  broadcastToWindows: () => undefined
}))

vi.mock('../store', () => ({
  getDb: () => {
    throw new Error('not used in e2e')
  },
  DESKTOP_WORKSPACE_ID: '__desktop_chat__',
  TABS_GROUP: '__tabs',
  ensureDesktopWorkspace: () => ({ workspaceId: '__desktop_chat__', cwd: '/tmp' }),
  getFullTree: () => [
    {
      id: 'g1',
      name: 'My projects',
      color: '#fff',
      workspaces: [{ id: 'w1', name: 'rowfill', path: '/tmp/rowfill', kind: 'app' }]
    }
  ],
  listAllChats: () => [
    {
      id: 'c1',
      workspaceId: 'w1',
      title: 'Fix login',
      claudeSessionId: 'sess-1',
      updatedAt: 1,
      cwd: null
    }
  ],
  // c1 is the chat in the project folder; c-new is what chat.create returns.
  // Both have no cwd — the pending flag is the only thing that tells them apart.
  isIncognitoChat: () => false,
  getChat: (id: string) =>
    id === 'c1'
      ? {
          id: 'c1',
          workspaceId: 'w1',
          title: 'Fix login',
          claudeSessionId: 'sess-1',
          updatedAt: 1,
          cwd: h.chatCwd.get('c1') ?? null
        }
      : id === 'c-new'
        ? {
            id: 'c-new',
            workspaceId: 'w1',
            title: null,
            claudeSessionId: null,
            updatedAt: 2,
            cwd: h.chatCwd.get('c-new') ?? null
          }
        : undefined,
  getWorkspace: (id: string) =>
    id === 'w1' || id === 'w2'
      ? {
          id,
          groupId: 'g1',
          name: 'rowfill',
          path: '/tmp/rowfill',
          position: 0,
          browserUrl: null,
          lastSessionId: null,
          kind: 'app'
        }
      : undefined,
  getChatIdBySession: (sid: string) => (sid === 'sess-1' ? 'c1' : undefined),
  getWorkspaceName: (id: string) => (id === 'w1' ? 'rowfill' : undefined),
  // Which agent a conversation runs on. The companion reads it to tell the
  // phone; the harness has one kind.
  getChatProvider: () => 'claude',
  getChatModel: () => null,
  setChatProvider: () => undefined,
  kvGet: (k: string) => h.kv.get(k),
  watchKv: () => {},
  renameWorkspace: () => true,
  moveChatToWorkspace: () => false,
  kvSet: (k: string, v: string) => h.kv.set(k, v),
  kvDel: (k: string) => h.kv.delete(k),
  kvByPrefix: (p: string) => new Map([...h.kv].filter(([k]) => k.startsWith(p))),
  listCalendarEvents: () => [],
  openCards: () => h.cards,
  isPendingBranch: (id: string) => h.kv.get(`pendingBranch:${id}`) === '1',
  markPendingBranch: (id: string) => h.kv.set(`pendingBranch:${id}`, '1'),
  takePendingBranch: (id: string) => h.kv.delete(`pendingBranch:${id}`),
  announceBoard: () => {},
  listCards: () => h.cards,
  getCard: (id: string) => h.cards.find((c) => c.id === id),
  updateCard: (id: string, patch: object) =>
    Object.assign(h.cards.find((c) => c.id === id)!, patch),
  createChat: (workspaceId: string) => (h.created.push(workspaceId), 'c-new'),
  spaceOfChat: () => 'default',
  deleteChat: () => undefined,
  listQueuedSends: () => [...h.queued],
  cancelQueuedSend: (_chatId: string, id: string) => {
    h.queued = h.queued.filter((q) => q.id !== id)
    return true
  },
  setChatTitle: () => undefined,
  setChatSession: () => undefined,
  lastChatPreview: () => null,
  appendChatEvent: (chatId: string, kind: string, data: unknown) => {
    const buf = h.events.get(chatId) ?? []
    const seq = buf.length + 1
    buf.push({ seq, kind, data: JSON.stringify(data), ts: Date.now() })
    h.events.set(chatId, buf)
    return seq
  },
  listChatEvents: (chatId: string, afterSeq: number, limit: number) =>
    (h.events.get(chatId) ?? [])
      .filter((e) => e.seq > afterSeq)
      .slice(0, limit)
      .map((e) => ({ chatId, ...e })),
  tailChatTexts: (chatId: string, n: number) =>
    (h.events.get(chatId) ?? [])
      .filter((e) => e.kind === 'user' || e.kind === 'assistant')
      .slice(-n)
      .map((e) => ({ chatId, ...e })),
  chatEventCount: (chatId: string) => (h.events.get(chatId) ?? []).length,
  lastChatEventSeq: (chatId: string) => (h.events.get(chatId) ?? []).length,
  chatEventTs: (chatId: string, seq: number) =>
    (h.events.get(chatId) ?? []).find((e) => e.seq === seq)?.ts,
  onChatsCleared: (cb: (ids: string[]) => void) => h.cleared.push(cb),
  chatDraft: (chatId: string) => h.drafts.get(chatId) ?? '',
  setChatDraft: (chatId: string, text: string) => {
    if (text) h.drafts.set(chatId, text)
    else h.drafts.delete(chatId)
    return true
  },
  loadChatItems: (chatId: string) => h.items.get(chatId) ?? [],
  appendChatItems: (chatId: string, items: unknown[]) => {
    h.items.set(chatId, [...(h.items.get(chatId) ?? []), ...items])
    return Promise.resolve()
  }
}))

vi.mock('./devices', async () => {
  const { deriveKeys } = await import('./crypto')
  const { deriveDirectSecrets } = await import('./direct-crypto')
  const { machineId } = await import('./identity')
  return {
    directPhones: () =>
      [...h.devices.values()].map((d) => ({
        id: d.id,
        secrets: deriveDirectSecrets(d.secret, machineId())
      })),
    listDevices: () =>
      [...h.devices.values()].map((d) => ({
        id: d.id,
        name: d.name,
        model: d.model,
        pushToken: d.pushToken,
        pushEnv: 'production',
        createdAt: 0,
        lastSeenAt: null
      })),
    addDevice: (
      d: { id: string; name: string; model: string; pushToken?: string },
      secret: Buffer,
      token: string
    ) => h.devices.set(d.id, { ...d, secret, token, pushToken: d.pushToken ?? null }),
    removeDevice: (id: string) => h.devices.delete(id),
    touchDevice: () => undefined,
    setPushToken: () => undefined,
    tokenMatches: (id: string, token: string) => h.devices.get(id)?.token === token,
    beginRekey: () => null,
    commitRekey: () => undefined,
    devicesWithPush: () => [],
    approvalKeyOf: () => null,
    enrollApprovalKey: () => 'refused',
    allDeviceKeys: () =>
      [...h.devices.values()].map((d) => ({ id: d.id, keys: deriveKeys(d.secret, machineId()) }))
  }
})

vi.mock('../agent', () => ({
  agentBus: h.agentBus,
  setResendWithoutWindow: () => {},
  listSessions: () => [...h.sessions.values()],
  findSessionByChat: (chatId: string) => [...h.sessions.values()].find((s) => s.chatId === chatId),
  startAgent: (_owner: null, opts: { chatId?: string; workspaceId?: string; cwd?: string }) => {
    h.startedIn.push(opts.cwd)
    const id = `s-${h.sessions.size + 1}`
    h.sessions.set(id, { id, chatId: opts.chatId, workspaceId: opts.workspaceId, owned: false })
    h.agentBus.emit('started', { id, chatId: opts.chatId, workspaceId: opts.workspaceId })
    return id
  },
  sendToAgent: (
    id: string,
    text: string,
    _images: unknown[],
    origin: { from: string; localId?: string; replyTo?: { role: string; text: string } }
  ) => {
    const s = h.sessions.get(id)
    if (!s || (h.refuse && origin.localId === h.refuse)) return false
    h.sent.push({ id, text, from: origin.from, localId: origin.localId, replyTo: origin.replyTo })
    h.agentBus.emit('user', {
      id,
      chatId: s.chatId,
      workspaceId: s.workspaceId,
      text,
      images: [],
      from: origin.from,
      localId: origin.localId
    })
    return true
  },
  isFolding: () => false,
  agentPidsOf: () => [],
  hardInterruptAgent: async () => true,
  stopAgent: (id: string) => {
    h.stopped.push(id)
    return h.sessions.delete(id)
  },
  getSessionOpts: () => ({})
}))

vi.mock('../hooks', () => ({
  hookBus: h.hookBus,
  notifyPrefs: { done: true, needsYou: true },
  gateIsMacOnly: () => false,
  gateIsLogin: () => false,
  onPhoneAllowedMac: () => {},
  setPhonePairedProbe: () => {},
  resolveSecureGate: () => false,
  TOOL_WAIT_MS: 240_000,
  resolveGate: (id: string, approve: boolean) => {
    if (!h.gates.has(id)) return false
    h.gates.delete(id)
    h.hookBus.emit('approval-end', {
      requestId: id,
      outcome: approve ? 'approved' : 'denied',
      by: 'ios'
    })
    return true
  }
}))
vi.mock('../skills', () => ({
  discoverSkills: (projectPath?: string, provider = 'claude') => [
    { name: 'pdf', description: 'Read PDFs', scope: 'claude.ai', kind: 'skill' },
    {
      name: `mine-${provider}`,
      description: projectPath ?? 'no project',
      scope: 'global',
      kind: 'skill'
    }
  ]
}))
vi.mock('../today', () => ({
  handCard: async () => ({ ok: false, error: 'no' }),
  todayAsk: async () => ({ ok: false, error: 'no' })
}))
vi.mock('../chat-duplicate', () => ({
  duplicateChat: async (id: string) =>
    id === 'c1' ? { workspaceId: 'w1', chatId: 'c-copy' } : null
}))
vi.mock('../conductor-cleanup', () => ({ bulkForPhone: h.bulk }))
vi.mock('../routines', () => ({ listRoutines: () => [], runRoutine: async () => {} }))
vi.mock('../files', () => ({
  gitBranch: () => 'main',
  gitSubrepos: () => [],
  listWorktrees: async () => []
}))
// Saving ignored files, on real repos: chat-delete.test.ts.
vi.mock('../close-guard-core', () => ({
  saveIgnoredFiles: async () => true,
  saveSuperagents: async () => true
}))
vi.mock('../chat-copy', () => ({
  copyKind: () => 'repo',
  // The first message cuts a branch on a real project. Here there is no repo to
  // cut one in, and the chat keeps running in the folder it was given — but who
  // it was tried for is the thing worth watching.
  cutChatBranch: async (chatId: string, _path: string, hint: string) => {
    h.branchCuts.push(hint)
    if (h.cutTo) h.chatCwd.set(chatId, h.cutTo)
    return h.cutTo
  },
  removeAndSay: async (_project: string, path: string) => {
    h.removedCopies.push(path)
    return { removed: true }
  },
  copyUse: () => ({ state: 'free' }),
  // What the copy holds: the real answers are in chat-delete.test.ts, on real repos.
  unkeptWork: async () => ({ state: h.unkept, repos: [] }),
  copyUnchanged: async () => true,
  mergeCopy: async () => {
    h.merges++
    await h.mergeGate
    return h.mergeAnswer
  }
}))

// Identity: a fixed Ed25519 key, no disk.
vi.mock('./identity', async () => {
  const { generateKeyPairSync, createPublicKey, sign } = await import('crypto')
  const { privateKey } = generateKeyPairSync('ed25519')
  const pub = (
    createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer
  ).subarray(-32)
  const id = pub.toString('hex')
  return {
    machineId: () => id,
    loadedMachineId: () => id,
    KeychainDeniedError: class extends Error {},
    loadIdentity: () => ({ machineId: id, privateKey }),
    signNonce: (nonce: Buffer) => sign(null, nonce, privateKey).toString('base64'),
    protect: (b: Buffer) => b,
    unprotect: (b: Buffer) => b
  }
})

// The relay is a sibling REPO, not a dependency of this one — present in a
// full checkout of the workspace, absent on a machine (or a CI runner) that
// only has the desktop. Resolved through a URL rather than a literal
// specifier so the typechecker doesn't try to follow it either; the suite
// skips itself below when it isn't there.
// Asking for it IS the check: the path is source, so it resolves through
// vite (node.js → node.ts) rather than existing on disk under that name. It is
// checked out as `relay` or under its repo name, `superagent-relay`.
let relay: { startRelay: (port: number) => RelayServer } | null = null
for (const dir of ['relay', 'superagent-relay']) {
  const relayUrl = new URL(`../../../../../${dir}/src/node.js`, import.meta.url)
  relay = await import(relayUrl.href).catch(() => null)
  if (relay) break
}
const hasRelay = relay !== null
const startRelay: (port: number) => RelayServer =
  relay?.startRelay ?? ((): RelayServer => ({ address: () => ({ port: 0 }), close: () => {} }))
import { deriveKeys, aadFor, Sealer, Opener, pairingDigest } from './crypto'
import {
  pairingCodeFromDigest,
  type ServerFrame,
  type PairPayload
} from '../../shared/companion-protocol'
import { machineId, signNonce } from './identity'
import { logBus, startCompanionLog } from './log'
import {
  companionBus,
  companionState,
  linkBulkDelete,
  revokePhone,
  setDirectOn,
  startCompanion,
  stopCompanion
} from './index'
import { RelayClient } from './relay-client'
import { openWork, WorkActivity } from './work-activity'
import { workActivityLeaving } from './work-activity-live'
import { BulkAsks } from '../conductor-bulk-asks'
import type { BulkItem } from '../../shared/conductor-bulk-delete'
import { createBulkFlow } from '../conductor-bulk-flow'
import { _setLanForTests } from './direct-server'
import { DirectPhone } from './direct-phone.testkit'
import { startPairing, decidePairing, pairingBus } from './pairing'

const server = startRelay(0)
const port = (): number => (server.address() as { port: number }).port

/** A phone, as far as the Mac can tell. */
class FakePhone {
  /** Every phone a test connected: hung up after it. The relay takes three from one address. */
  static live: WebSocket[] = []
  ws!: WebSocket
  sealer!: Sealer
  opener!: Opener
  inbox: ServerFrame[] = []
  /** false: count frames that do not open, as the iOS app drops them, instead of failing. */
  strict = true
  unreadable = 0
  waiters: ((f: ServerFrame) => void)[] = []
  constructor(secret: Buffer) {
    const m = machineId()
    const keys = deriveKeys(secret, m)
    this.sealer = new Sealer(keys.p2m, aadFor(m, 'p2m'))
    this.opener = new Opener(keys.m2p, aadFor(m, 'm2p'))
  }
  async connect(): Promise<void> {
    this.ws = new WebSocket(`ws://127.0.0.1:${port()}/c/${machineId()}`)
    FakePhone.live.push(this.ws)
    this.ws.on('message', (d) => {
      const text = d.toString()
      if (text.startsWith('{')) return // relay's own {"t":"offline"} etc.
      const plain = this.opener.open(text)
      if (plain === null) {
        // What a real phone does with a frame it cannot open: drop it.
        if (!this.strict) return void this.unreadable++
        throw new Error('phone could not decrypt a frame')
      }
      const frame = JSON.parse(plain) as ServerFrame
      const w = this.waiters.shift()
      if (w) w(frame)
      else this.inbox.push(frame)
    })
    await new Promise<void>((r) => this.ws.once('open', () => r()))
  }
  send(frame: unknown): void {
    this.ws.send(this.sealer.seal(JSON.stringify(frame)))
  }
  next(): Promise<ServerFrame> {
    const queued = this.inbox.shift()
    if (queued) return Promise.resolve(queued)
    return new Promise((r) => this.waiters.push(r))
  }
  async until(pred: (f: ServerFrame) => boolean): Promise<ServerFrame> {
    for (;;) {
      const f = await this.next()
      if (pred(f)) return f
    }
  }
}

beforeAll(async () => {
  _setLanForTests([{ address: '127.0.0.1', netmask: '255.0.0.0' }])
  // Tests may only reach a relay that is allowed by name, and on this Mac (network-policy.ts).
  vi.stubEnv('COVE_E2E_RELAY', '1')
  vi.stubEnv('COVE_RELAY_URL', `ws://127.0.0.1:${port()}`)
  h.kv.set('companion.relay', `ws://127.0.0.1:${port()}`)
  startCompanionLog()
  startCompanion()
  // No phone paired and none being paired: the Mac does not dial the relay at
  // all. An install that never uses the companion never opens a socket.
  await new Promise((r) => setTimeout(r, 100))
  expect(companionState().relay.state).toBe('offline')
})
afterEach(async () => {
  for (const ws of FakePhone.live.splice(0)) ws.close()
  await new Promise((r) => setTimeout(r, 30))
})
afterAll(() => {
  stopCompanion()
  vi.unstubAllEnvs()
  server.close()
})

describe.skipIf(!hasRelay)('desktop ⇄ relay ⇄ phone', () => {
  let token = ''
  let secret: Buffer

  it('pairs a phone: QR secret → pair frame → Accept on the Mac → token', async () => {
    const { payload, code } = startPairing(`ws://127.0.0.1:${port()}`)
    // Starting a pairing is what brings the relay connection up; wait for the
    // Mac to authenticate before the phone shows up.
    for (let i = 0; i < 100 && companionState().relay.state !== 'connected'; i++)
      await new Promise((r) => setTimeout(r, 20))
    expect(companionState().relay.state).toBe('connected')
    const p: PairPayload = payload
    expect(p.m).toBe(machineId())
    secret = Buffer.from(p.k, 'base64url')
    // The phone computes the same 6-digit code from the QR alone.
    expect(pairingCodeFromDigest(pairingDigest(secret, p.m))).toBe(code)

    const phone = new FakePhone(secret)
    await phone.connect()
    const request = new Promise<{ code: string }>((r) => pairingBus.once('request', r))
    phone.send({ t: 'pair', device: { id: 'iphone-1', name: 'Test iPhone', model: 'iPhone17,1' } })
    expect((await request).code).toBe(code)
    decidePairing(true)
    const paired = await phone.next()
    expect(paired.t).toBe('paired')
    token = (paired as { token: string }).token
    expect(token.length).toBeGreaterThan(30)
    expect(companionState().devices.map((d) => d.id)).toEqual(['iphone-1'])
    phone.ws.close()
  })

  it('rejects a phone with the wrong secret', async () => {
    const stranger = new FakePhone(Buffer.alloc(32, 9))
    await stranger.connect()
    const closed = new Promise<number>((r) => stranger.ws.once('close', (code) => r(code)))
    stranger.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    expect(await closed).toBe(1000)
  })

  it('welcomes a paired phone, replays a chat, streams a turn it started, and settles an approval', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    const welcome = await phone.next()
    expect(welcome).toMatchObject({ t: 'welcome', machine: { appVersion: '9.9.9' } })
    expect((welcome as { tree: { workspaces: unknown[] }[] }).tree[0].workspaces).toHaveLength(1)

    // Old transcript: backfilled on first subscribe.
    h.items.set('c1', [
      { kind: 'msg', msg: { id: 'a0', role: 'assistant', text: 'earlier reply' } }
    ])
    phone.send({ t: 'subscribe', chatId: 'c1', afterSeq: 0 })
    const replay = await phone.next()
    expect(replay).toMatchObject({
      t: 'event',
      event: { seq: 1, data: { kind: 'assistant', text: 'earlier reply' } }
    })

    // Send a prompt from the phone: agent starts, user event comes back with our localId.
    phone.send({
      t: 'req',
      id: 'r1',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'ship it', localId: 'L-1' }
    })
    const userEv = await phone.until((f) => f.t === 'event')
    expect(userEv).toMatchObject({
      event: { seq: 2, data: { kind: 'user', id: 'L-1', from: 'ios', text: 'ship it' } }
    })
    const res = await phone.until((f) => f.t === 'res')
    expect(res).toMatchObject({ id: 'r1', ok: true })
    expect(h.sent[0]).toMatchObject({ text: 'ship it', from: 'ios' })
    // The desktop transcript was updated too (no window owns this session).
    expect(h.items.get('c1')).toHaveLength(2)

    // The agent streams: a delta, then the final text.
    const sid = h.sent[0].id
    h.agentBus.emit('event', {
      id: sid,
      chatId: 'c1',
      event: {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'On ' } }
      }
    })
    expect(await phone.next()).toEqual({ t: 'delta', chatId: 'c1', text: 'On ' })
    h.agentBus.emit('event', {
      id: sid,
      chatId: 'c1',
      event: {
        type: 'assistant',
        message: { id: 'm1', content: [{ type: 'text', text: 'On it.' }] }
      }
    })
    expect(await phone.next()).toMatchObject({
      t: 'event',
      event: { seq: 3, data: { kind: 'assistant', text: 'On it.' } }
    })

    // A guardrail approval appears in the log; the phone answers it.
    h.gates.set('gate-7', true)
    h.hookBus.emit('approval', {
      requestId: 'gate-7',
      workspaceId: 'w1',
      sessionId: 'sess-1',
      toolName: 'Bash',
      preview: 'rm -rf build',
      expiresAt: Date.now() + 120000
    })
    expect(await phone.next()).toMatchObject({
      t: 'event',
      event: { data: { kind: 'approval', id: 'gate-7', toolName: 'Bash' } }
    })
    phone.send({
      t: 'req',
      id: 'r2',
      method: 'approval.answer',
      params: { id: 'gate-7', approve: true }
    })
    const frames = [await phone.next(), await phone.next()]
    expect(frames.find((f) => f.t === 'res')).toMatchObject({ id: 'r2', ok: true })
    expect(frames.find((f) => f.t === 'event')).toMatchObject({
      event: { data: { kind: 'approval_end', outcome: 'approved', by: 'ios' } }
    })
    // The computer tools ask under the chat's own id, not a session's: seen all the same.
    h.gates.set('gate-8', true)
    h.hookBus.emit('approval', {
      requestId: 'gate-8',
      workspaceId: 'w1',
      sessionId: 'c1',
      toolName: 'mcp__cove-browser__computer_use',
      preview: 'Computer use is off. Turn it on?',
      kind: 'permission',
      macOnly: true,
      expiresAt: Date.now() + 120000
    })
    expect(await phone.next()).toMatchObject({
      t: 'event',
      event: { data: { kind: 'approval', id: 'gate-8', approvalKind: 'permission' } }
    })
    h.hookBus.emit('approval-end', { requestId: 'gate-8', outcome: 'approved', by: 'desktop' })
    expect(await phone.next()).toMatchObject({
      event: { data: { kind: 'approval_end', id: 'gate-8', outcome: 'approved' } }
    })
    // Work an Apple Watch message started: the phone gets the Mac's reason, which an ordinary card has not.
    const watchCard = { workspaceId: 'w1', sessionId: 'c1', toolName: 'Bash', kind: 'guardrail', preview: 'git push origin main', expiresAt: Date.now() + 120000 }
    for (const [requestId, why] of [['gate-w', 'A message from your Apple Watch started this work.'], ['gate-o', undefined]] as const) {
      h.hookBus.emit('approval', { ...watchCard, requestId, ...(why ? { why } : {}) })
      const data = ((await phone.next()) as { event: { data: Record<string, unknown> } }).event.data
      expect(data).toMatchObject({ kind: 'approval', id: requestId, approvalKind: 'guardrail' })
      expect(data.why).toBe(why)
      h.hookBus.emit('approval-end', { requestId, outcome: 'denied', by: 'desktop' })
      await phone.next()
    }
    // Answering twice reports "gone".
    phone.send({
      t: 'req',
      id: 'r3',
      method: 'approval.answer',
      params: { id: 'gate-7', approve: false }
    })
    expect(await phone.until((f) => f.t === 'res')).toMatchObject({
      id: 'r3',
      ok: false,
      error: { code: 'gone' }
    })

    // Reconnect after "backgrounding": ask for everything after seq 3.
    phone.ws.close()
    const again = new FakePhone(secret)
    await again.connect()
    again.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await again.next() // welcome
    again.send({ t: 'subscribe', chatId: 'c1', afterSeq: 3 })
    const catchUp = await again.next()
    expect(catchUp).toMatchObject({ t: 'event', event: { seq: 4, data: { kind: 'approval' } } })
    expect(await again.next()).toMatchObject({
      t: 'event',
      event: { seq: 5, data: { kind: 'approval_end' } }
    })
    again.ws.close()
  })

  it('a cleared chat: the phone is told to drop its copy and gets the new one from 1', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const before = (h.events.get('c1') ?? []).length
    expect(before).toBeGreaterThan(1)

    // What store.clearChat does. The phone is connected but not watching the
    // chat, and still hears about it: it keeps a copy of chats it has opened.
    h.events.delete('c1')
    h.items.delete('c1')
    for (const cb of h.cleared) cb(['c1'])
    expect(await phone.until((f) => f.t === 'reset')).toMatchObject({ t: 'reset', chatId: 'c1' })
    phone.ws.close()

    // A phone that was away for the clear comes back holding the old log,
    // further along than the Mac now is.
    const late = new FakePhone(secret)
    await late.connect()
    late.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await late.until((f) => f.t === 'welcome')
    late.send({ t: 'subscribe', chatId: 'c1', afterSeq: before })
    expect(await late.next()).toMatchObject({ t: 'reset', chatId: 'c1' })

    // And what it sends next comes back to it, numbered from 1.
    late.send({
      t: 'req',
      id: 'rc',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'after the clear', localId: 'L-clear' }
    })
    const echo = await late.until((f) => f.t === 'event')
    expect(echo).toMatchObject({
      t: 'event',
      event: { seq: 1, data: { kind: 'user', id: 'L-clear', text: 'after the clear' } }
    })
    late.ws.close()
  })

  it('an unsent draft travels both ways, and not back to whoever typed it', async () => {
    const { saveDraft, draftOf } = await import('../drafts')
    saveDraft('c1', 'started on the Mac', null)

    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    // Opening the chat brings what is in the Mac's composer.
    phone.send({ t: 'subscribe', chatId: 'c1', afterSeq: 0 })
    expect(await phone.until((f) => f.t === 'draft')).toMatchObject({
      chatId: 'c1',
      text: 'started on the Mac'
    })

    // Typing on the Mac while the phone watches.
    saveDraft('c1', 'started on the Mac, and more', null)
    expect(await phone.until((f) => f.t === 'draft')).toMatchObject({
      text: 'started on the Mac, and more'
    })

    // Typing on the phone: the Mac keeps it, and the phone is not told its own words.
    phone.send({
      t: 'req',
      id: 'd1',
      method: 'chat.draft',
      params: { chatId: 'c1', text: 'finished on the phone' }
    })
    const next = await phone.until((f) => f.t === 'draft' || f.t === 'res')
    expect(next).toMatchObject({ t: 'res', id: 'd1', ok: true })
    expect(draftOf('c1')).toBe('finished on the phone')

    // Sent from the Mac: the composer there empties, and the phone hears it.
    saveDraft('c1', '', null)
    expect(await phone.until((f) => f.t === 'draft')).toMatchObject({ chatId: 'c1', text: '' })
    phone.ws.close()
  })

  it("saved for later: the phone sees the Mac's list, adds and removes, and every phone hears it", async () => {
    h.kv.set('cove.savedPrompts:c1', JSON.stringify([{ id: 'a1', text: 'from the Mac', at: 1 }]))
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    phone.send({ t: 'req', id: 's1', method: 'saved.list', params: { chatId: 'c1' } })
    expect(await phone.until((f) => f.t === 'res')).toMatchObject({
      id: 's1',
      ok: true,
      result: [{ id: 'a1', text: 'from the Mac' }]
    })
    phone.send({
      t: 'req',
      id: 's2',
      method: 'saved.add',
      params: { chatId: 'c1', text: ' on the phone ' }
    })
    const pushed = await phone.until((f) => f.t === 'saved')
    expect(pushed).toMatchObject({
      chatId: 'c1',
      prompts: [{ text: 'on the phone' }, { id: 'a1' }]
    })
    expect(await phone.until((f) => f.t === 'res')).toMatchObject({ id: 's2', ok: true })
    expect(JSON.parse(h.kv.get('cove.savedPrompts:c1')!)).toHaveLength(2)
    phone.send({ t: 'req', id: 's3', method: 'saved.remove', params: { chatId: 'c1', id: 'a1' } })
    expect(await phone.until((f) => f.t === 'saved')).toMatchObject({
      prompts: [{ text: 'on the phone' }]
    })
    const newest = (pushed as { prompts: { id: string }[] }).prompts[0].id
    phone.send({ t: 'req', id: 's4', method: 'saved.remove', params: { chatId: 'c1', id: newest } })
    expect(await phone.until((f) => f.t === 'saved')).toMatchObject({ prompts: [] })
    expect(h.kv.has('cove.savedPrompts:c1')).toBe(false)
    phone.send({ t: 'req', id: 's5', method: 'saved.add', params: { chatId: 'nope', text: 'x' } })
    expect(await phone.until((f) => f.t === 'res' && f.id === 's5')).toMatchObject({
      ok: false,
      error: { code: 'not-found' }
    })
    phone.ws.close()
  })

  it('a Live Activity: registered over the sealed link, its update leaves sealed with its own key', async () => {
    const push = vi.spyOn(RelayClient.prototype, 'push').mockReturnValue(true)
    // This harness has no database for the Conductor to count in.
    const count = vi.spyOn(WorkActivity.prototype, 'facts')
    count.mockReturnValue({ needsYou: 0, working: 2, ready: 0, at: Date.now(), until: Date.now() + 1000 })
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    expect(await phone.until((f) => f.t === 'welcome')).toMatchObject({ machine: { workActivity: 2 } })
    const ask = async (method: string, params: unknown): Promise<ServerFrame> => {
      phone.send({ t: 'req', id: method, method, params })
      return phone.until((x) => x.t === 'res' && x.id === method)
    }
    expect(await ask('activity.facts', {})).toMatchObject({ ok: true, result: { working: 2 } })
    expect(await ask('activity.register', { token: 'zz', env: 'production', key: 'AA==' })).toMatchObject({ ok: false })
    const key = Buffer.alloc(32, 5)
    const card = { token: 'cd'.repeat(40), env: 'production', key: key.toString('base64') }
    expect(await ask('activity.register', card)).toMatchObject({ ok: true })
    expect(push).toHaveBeenCalledTimes(1)
    workActivityLeaving()
    expect(push).toHaveBeenCalledTimes(2)
    const sent = push.mock.calls[1][0] as { payload: { aps: { 'content-state': { sealed: string } } } }
    expect(sent).toMatchObject({ token: card.token, pushType: 'liveactivity' })
    expect(openWork(key, sent.payload.aps['content-state'].sealed)).toMatchObject({ away: true, working: 2 })
    // Removed on the phone: said last, and the socket goes right behind it.
    expect(h.kv.get('companion.workActivity')).toBeTruthy()
    phone.send({ t: 'req', id: 'bye', method: 'activity.forget', params: {} })
    phone.ws.close()
    await vi.waitFor(() => expect(h.kv.get('companion.workActivity')).toBe(''))
    push.mockRestore()
    count.mockRestore()
  })

  it('the prompt library: read, added to and edited from the phone; an older app hears nothing of it', async () => {
    const hello = { t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' }
    const old = new FakePhone(secret)
    await old.connect()
    old.send(hello)
    expect(await old.until((f) => f.t === 'welcome')).toMatchObject({
      machine: { promptLibrary: 1 }
    })
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ ...hello, caps: ['prompts'] })
    await phone.until((f) => f.t === 'welcome')
    const ask = async (method: string, params: unknown): Promise<Record<string, never>> => {
      const id = `${method}-${Math.random()}`
      phone.send({ t: 'req', id, method, params })
      const f = await phone.until((x) => x.t === 'res' && x.id === id)
      expect(f).toMatchObject({ ok: true })
      return (f as { result: Record<string, never> }).result
    }
    const { prompt } = await ask('prompts.save', { name: '', text: 'Greet [name] kindly' })
    const told = await phone.until((f) => f.t === 'prompts')
    const list = await ask('prompts.list', {})
    expect(list).toMatchObject({ rev: (told as { rev: string }).rev })
    expect(list.prompts[0]).toMatchObject({ text: 'Greet [name] kindly', blanks: ['[name]'] })
    expect(await ask('prompts.list', { have: list.rev })).toEqual({ rev: list.rev, same: true })
    const { id, updatedAt } = prompt as { id: string; updatedAt: number }
    await ask('prompts.save', { id, base: updatedAt, name: 'Greeting', text: 'Greet [name]' })
    await phone.until((f) => f.t === 'prompts')
    expect(JSON.parse(h.kv.get(`promptLibrary.item:${id}`)!)).toMatchObject({ name: 'Greeting' })
    old.send({ t: 'ping' })
    await old.until((f) => {
      expect(f.t).not.toBe('prompts')
      return f.t === 'pong'
    })
    phone.ws.close()
    old.ws.close()
  })

  it('deleting agents: the phone sees the question, answers it, and undoes it; an older app hears nothing', async () => {
    const applied: string[][] = []
    const toWindows: string[] = []
    const row = (chatId: string, outcome: 'go' | 'tick' | 'refuse'): BulkItem => ({
      chatId,
      workspaceId: 'w1',
      ticket: null,
      title: chatId,
      closedAt: 1,
      outcome,
      hasFolder: false
    })
    let tell: ReturnType<typeof linkBulkDelete> = () => {}
    const asks = new BulkAsks({
      windows: (_c, p) => void toWindows.push((p as { type?: string }).type ?? 'ask'),
      phones: (e) => tell(e),
      over: () => {}
    })
    const flow = createBulkFlow({
      plan: async () => ({
        items: [row('safe', 'go'), row('work', 'tick'), row('kept', 'tick'), row('busy', 'refuse')],
        missing: []
      }),
      ask: (r) => asks.ask(r),
      apply: async (_w, ids) => {
        applied.push(ids)
        return { removed: ids.map((chatId) => ({ chatId, workspaceId: 'w1', title: chatId })), kept: [] }
      },
      announce: (e) => asks.event(e),
      undoMs: 300
    })
    Object.assign(h.bulk, {
      state: () => asks.snapshot(),
      triage: (requestId: string) => {
        asks.triage({
          type: 'done',
          requestId,
          items: [
            { chatId: 'work', verdict: 'ask', words: 'Saved first.', details: ['a.ts'] },
            { chatId: 'kept', verdict: 'keep', words: 'Still working.', details: [] }
          ]
        })
        return true
      },
      answer: (id: string, ids: string[] | null) => asks.answer(id, ids),
      undo: (id: string) => flow.undo(id)
    })
    tell = linkBulkDelete(() => asks.snapshot())

    const hello = { t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' }
    const old = new FakePhone(secret)
    await old.connect()
    old.send(hello)
    await old.until((f) => f.t === 'welcome')
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ ...hello, caps: ['bulk-delete'] })
    expect(await phone.until((f) => f.t === 'welcome')).toMatchObject({ machine: { conductor: 18 } })
    const event = async (type: string): Promise<Record<string, never>> => {
      const f = await phone.until((x) => x.t === 'bulkDelete' && x.event.type === type)
      return (f as unknown as { event: Record<string, never> }).event
    }
    const call = async (params: unknown): Promise<unknown> => {
      const id = `b-${Math.random()}`
      phone.send({ t: 'req', id, method: 'conductor.bulkDelete', params })
      const f = await phone.until((x) => x.t === 'res' && x.id === id)
      return (f as { result?: unknown }).result ?? (f as { error?: { code: string } }).error?.code
    }
    // Nothing is open: the phone is told so, and drops what it held from before.
    expect(await event('state')).toMatchObject({ asks: [], undo: [] })

    // The Conductor asks; the phone shows it, has the work saved, says yes, and undoes it.
    const first = flow.start('w1', { kind: 'closed' })
    const ask = (await event('ask')).ask as { requestId: string; items: unknown[] }
    expect(ask.items).toHaveLength(4)
    expect(await call({ answer: ask.requestId, ids: ['work'] })).toEqual({ answer: 'checking' })
    phone.send({
      t: 'req',
      id: 'tri',
      method: 'conductor.bulkDelete',
      params: { triage: ask.requestId }
    })
    expect((await event('sorted')).items).toHaveLength(2)
    phone.send({
      t: 'req',
      id: 'yes',
      method: 'conductor.bulkDelete',
      params: { answer: ask.requestId, ids: ['work', 'kept', 'busy', 'not-in-it'] }
    })
    expect(await event('settled')).toMatchObject({ how: 'confirmed' })
    const undo = (await event('pending')).undo as { batchId: string; ids: string[] }
    expect(undo.ids).toEqual(['safe', 'work'])
    expect(await call({ undo: undo.batchId })).toEqual({ ok: true })
    expect(await first).toMatch(/undid/)
    expect(applied).toEqual([])
    // The Mac's windows heard the same, so its dialog closed.
    expect(toWindows).toEqual(['ask', 'done', 'settled', 'pending', 'done'])

    // Cancelled on the Mac: the phone's copy closes and its late answer changes nothing.
    const second = flow.start('w1', { kind: 'closed' })
    const again = (await event('ask')).ask as { requestId: string }
    asks.answer(again.requestId, null)
    expect(await event('settled')).toMatchObject({ how: 'cancelled' })
    expect(await call({ answer: again.requestId, ids: [] })).toEqual({ answer: 'gone' })
    expect(await second).toMatch(/did not confirm/)
    expect(applied).toEqual([])

    // A phone that connects while it is open sees it, and Cancel there cancels it on the Mac.
    const third = flow.start('w1', { kind: 'closed' })
    const late = new FakePhone(secret)
    await late.connect()
    late.send({ ...hello, caps: ['bulk-delete'] })
    const state = await late.until((f) => f.t === 'bulkDelete')
    const open = (state as unknown as { event: { asks: { requestId: string }[] } }).event.asks
    expect(open).toHaveLength(1)
    late.send({
      t: 'req',
      id: 'no',
      method: 'conductor.bulkDelete',
      params: { answer: open[0].requestId, ids: null }
    })
    expect(await third).toMatch(/did not confirm/)
    expect(await call({ answer: 5 })).toBe('bad-params')

    old.send({ t: 'ping' })
    await old.until((f) => {
      expect(f.t).not.toBe('bulkDelete')
      return f.t === 'pong'
    })
    for (const p of [phone, old, late]) p.ws.close()
  })

  it('lists the skills the Mac can run, claude.ai ones included', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    phone.send({ t: 'req', id: 'k1', method: 'skills.list', params: {} })
    expect(await phone.until((f) => f.t === 'res')).toMatchObject({
      id: 'k1',
      ok: true,
      result: [{ name: 'pdf', scope: 'claude.ai' }, { name: 'mine-claude' }]
    })
    phone.send({ t: 'req', id: 'k2', method: 'skills.list', params: { provider: 'codex' } })
    expect(await phone.until((f) => f.t === 'res')).toMatchObject({
      result: [{ name: 'pdf' }, { name: 'mine-codex' }]
    })
    phone.ws.close()
  })

  it('a chat with changes that were not kept is deleted only with an answer', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const del = async (more: object): Promise<unknown> => {
      const id = `d-${Math.random()}`
      phone.send({ t: 'req', id, method: 'chat.delete', params: { chatId: 'c1', ...more } })
      return phone.until((f) => f.t === 'res' && f.id === id)
    }
    const copy = '/tmp/proj/.worktrees/fix-login'
    h.chatCwd.set('c1', copy)
    h.unkept = 'changes'
    h.removedCopies.length = 0
    h.merges = 0
    const stopped = [...h.stopped]
    try {
      // An older phone sends no answer: refused, in words it can show as they are.
      expect(await del({})).toMatchObject({
        ok: false,
        error: { code: 'unavailable', message: expect.stringContaining("haven't kept") }
      })
      expect(await del({ changes: 'later' })).toMatchObject({ error: { code: 'bad-params' } })
      expect(await del({ changes: 'ask' })).toMatchObject({
        ok: true,
        result: { deleted: false, unkept: { readable: true, repos: [] } }
      })
      // Asking is not an answer: its agent works on.
      expect(h.stopped).toEqual(stopped)
      h.mergeAnswer = { ok: false, reason: 'conflict' }
      expect(await del({ changes: 'keep' })).toMatchObject({
        result: { deleted: false, notKept: expect.stringContaining('clash') }
      })
      expect(h.removedCopies).toEqual([])
      h.mergeAnswer = { ok: true, committed: true }
      expect(await del({ changes: 'keep' })).toMatchObject({ result: { deleted: true } })
      expect(h.merges).toBe(2)
      expect(await del({ changes: 'throw' })).toMatchObject({ result: { deleted: true } })
      expect(h.merges).toBe(2)
      expect(h.removedCopies).toEqual([copy, copy])
    } finally {
      h.chatCwd.delete('c1')
      h.unkept = 'none'
      h.stopped.splice(0, h.stopped.length, ...stopped)
    }
    phone.ws.close()
  })

  it.each(['queued before', 'sent meanwhile'])(
    'a message %s starts nothing in the copy while Keep runs, and goes when the chat stays',
    async (how) => {
      const phone = new FakePhone(secret)
      await phone.connect()
      phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
      await phone.until((f) => f.t === 'welcome')
      h.chatCwd.set('c1', '/tmp/proj/.worktrees/fix-login')
      h.unkept = 'changes'
      h.mergeAnswer = { ok: false, reason: 'conflict' }
      let open = (): void => {}
      h.mergeGate = new Promise<void>((r) => (open = r))
      const merges = h.merges
      const stopped = [...h.stopped]
      const mine = (): boolean => [...h.sessions.values()].some((s) => s.chatId === 'c1')
      const keep = { chatId: 'c1', changes: 'keep' }
      try {
        phone.send({ t: 'req', id: 'hk', method: 'chat.delete', params: keep })
        await vi.waitFor(() => expect(h.merges).toBe(merges + 1))
        expect(mine()).toBe(false)
        const before = h.sent.length
        if (how === 'sent meanwhile')
          phone.send({ t: 'req', id: 'hs', method: 'chat.send', params: { chatId: 'c1', text: how } })
        else {
          // The stopped agent's exit ends its turn, which is when queued messages go out.
          h.queued.push({ id: 'q-held', text: how })
          const gone = { id: 's-gone', chatId: 'c1', workspaceId: 'w1', code: null, deliberate: true }
          h.agentBus.emit('user', { ...gone, text: 'x', images: [], from: 'ios' })
          h.agentBus.emit('exit', gone)
        }
        await new Promise((r) => setTimeout(r, 300))
        expect(h.sent.length).toBe(before)
        expect(mine()).toBe(false)
        open()
        expect(await phone.until((f) => f.t === 'res' && f.id === 'hk')).toMatchObject({
          result: { deleted: false, notKept: expect.any(String) }
        })
        await vi.waitFor(() => expect(h.sent.slice(before).map((s) => s.text)).toEqual([how]))
      } finally {
        open()
        h.mergeGate = null
        h.mergeAnswer = { ok: true, committed: true }
        h.chatCwd.delete('c1')
        h.unkept = 'none'
        h.stopped.splice(0, h.stopped.length, ...stopped)
      }
      phone.ws.close()
    }
  )

  it('a Stop leaves the queue for the turn after the next one, though an exit says "not busy" twice', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const s = { id: 's-stop', chatId: 'c1', workspaceId: 'w1', owned: false }
    const turn = (id: string): unknown => h.agentBus.emit('user', { ...s, id, text: 'x', images: [], from: 'ios' })
    // What the tests before sent is with its agent.
    for (const { id } of h.sent) h.agentBus.emit('event', { id, event: { type: 'system' } })
    await vi.waitFor(() => expect(h.queued).toHaveLength(0))
    for (const [id, x] of h.sessions) if (x.chatId === 'c1') h.sessions.delete(id)
    h.agentBus.emit('exit', { ...s, code: null, deliberate: true })
    h.sessions.set(s.id, s)
    try {
      turn(s.id)
      phone.send({ t: 'req', id: 'q1', method: 'chat.interrupt', params: { chatId: 'c1' } })
      await phone.until((f) => f.t === 'res' && f.id === 'q1')
      h.queued.push({ id: 'q-stop', text: 'after stop' })
      const before = h.sent.length
      h.sessions.delete(s.id)
      h.agentBus.emit('exit', { ...s, code: null, deliberate: true })
      logBus.emit('busy', { chatId: 'c1' }) // reaper.ts
      await new Promise((r) => setTimeout(r, 100))
      expect(h.sent.length).toBe(before)
      expect(h.queued).toHaveLength(1)
      turn('s-next')
      h.agentBus.emit('exit', { ...s, id: 's-next', code: null, deliberate: true })
      await vi.waitFor(() => expect(h.sent.slice(before).map((x) => x.text)).toEqual(['after stop']))
      // The agent says something: it has it, and only now the row goes.
      expect(h.queued).toHaveLength(1)
      h.agentBus.emit('event', { id: h.sent.at(-1)!.id, chatId: 'c1', event: { type: 'system' } })
      await vi.waitFor(() => expect(h.queued).toHaveLength(0))
    } finally {
      h.queued = []
      for (const [id, x] of h.sessions) if (x.chatId === 'c1') h.sessions.delete(id)
    }
    phone.ws.close()
  })

  it('the phone can duplicate a conversation', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    phone.send({ t: 'req', id: 'dup1', method: 'chat.duplicate', params: { chatId: 'c1' } })
    expect(await phone.until((f) => f.t === 'res' && f.id === 'dup1')).toMatchObject({
      ok: true,
      result: { workspaceId: 'w1', chatId: 'c-copy' }
    })
    phone.send({ t: 'req', id: 'dup2', method: 'chat.duplicate', params: { chatId: 'nope' } })
    expect(await phone.until((f) => f.t === 'res' && f.id === 'dup2')).toMatchObject({
      ok: false,
      error: { code: 'not-found' }
    })
    phone.ws.close()
  })

  it('the phone can see and pick which browser a conversation uses', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const ask = async (id: string, method: string, params: unknown): Promise<ServerFrame> => {
      phone.send({ t: 'req', id, method, params } as never)
      return phone.until((f) => f.t === 'res' && (f as { id?: string }).id === id)
    }
    const first = (await ask('b1', 'browser.choices', { chatId: 'c1' })) as {
      result: { current: string; browsers: { id: string; name: string }[] }
    }
    expect(first.result.current).toBe('builtin')
    expect(first.result.browsers[0]).toEqual({ id: 'builtin', name: 'Superagent' })

    // One the Mac does not have is refused, and nothing changes.
    const missing = first.result.browsers.some((b) => b.id === 'edge') ? null : 'edge'
    if (missing) {
      expect(await ask('b2', 'browser.set', { chatId: 'c1', id: missing })).toMatchObject({
        ok: false
      })
    }
    const other = first.result.browsers.find((b) => b.id !== 'builtin')
    if (other) {
      expect(await ask('b3', 'browser.set', { chatId: 'c1', id: other.id })).toMatchObject({
        ok: true
      })
      const now = (await ask('b4', 'browser.choices', { chatId: 'c1' })) as {
        result: { current: string }
      }
      expect(now.result.current).toBe(other.id)
      // Picking it did not start it: that waits for the agent's first step.
      expect(h.kv.get(`browser:w1::c1`)).toBe(other.id)
      await ask('b5', 'browser.set', { chatId: 'c1', id: 'builtin' })
    }
    expect(await ask('b6', 'browser.choices', { chatId: 'nope' })).toMatchObject({ ok: false })
    phone.ws.close()
  })

  it('a retried send (same localId) acks without appending or re-running', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    phone.send({ t: 'subscribe', chatId: 'c1', afterSeq: 0 })

    phone.send({
      t: 'req',
      id: 'r1',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'only once', localId: 'L-dup' }
    })
    await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'r1')
    const delivered = h.sent.length

    // The ack never reached the phone; it retries the identical message. The
    // Mac must say yes and NOT hand it to the agent again (the "spam").
    phone.send({
      t: 'req',
      id: 'r2',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'only once', localId: 'L-dup' }
    })
    const second = await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'r2')
    expect(second).toMatchObject({ id: 'r2', ok: true })
    expect(h.sent.length).toBe(delivered)
  })

  // The phone's link dropped mid-send and it sent again under the same id while the first copy
  // was still being taken: both reached the Conductor before. Exactly once now.
  it('two copies of one send at once reach the agent once', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const before = h.sent.length
    for (const id of ['x1', 'x2'])
      phone.send({
        t: 'req',
        id,
        method: 'chat.send',
        params: { chatId: 'c1', text: 'twice?', localId: 'L-race' }
      })
    await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'x1')
    await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'x2')
    expect(h.sent.filter((s) => s.localId === 'L-race')).toHaveLength(1)
    expect(h.sent.length).toBe(before + 1)
    phone.ws.close()
  })

  // The second copy used to hear "duplicate" at once. When the first then failed, the phone had
  // let go of the words and nobody had them.
  it('a second copy hears what became of the first, also when that one fails', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    h.refuse = 'L-refused'
    const send = (id: string): void =>
      phone.send({
        t: 'req',
        id,
        method: 'chat.send',
        params: { chatId: 'c1', text: 'refused', localId: 'L-refused' }
      })
    send('y1')
    send('y2')
    const both = [
      await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'y1'),
      await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'y2')
    ]
    expect(both.map((r) => (r as { ok?: boolean }).ok)).toEqual([false, false])
    // Try again: it goes, once.
    h.refuse = ''
    send('y3')
    const again = await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'y3')
    expect(again).toMatchObject({ ok: true })
    expect(h.sent.filter((s) => s.localId === 'L-refused')).toHaveLength(1)
    phone.ws.close()
  })

  it("another agent's model on a message does not restart the running session", async () => {
    // The phone sends the model it last picked, whichever agent that was. A Gemini model on a
    // Claude chat never took effect, so every message looked like "another model" and the
    // session was stopped and restarted each time, killing the agent's background monitors.
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    // A first message starts the session; the second names the other agent's model.
    phone.send({ t: 'req', id: 'm0', method: 'chat.send', params: { chatId: 'c1', text: 'start' } })
    await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'm0')
    const before = [...h.sessions.keys()]
    expect(before.length).toBe(1)
    phone.send({
      t: 'req',
      id: 'm1',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'monitor it', localId: 'L-model', model: 'gemini-4-neon-high' }
    })
    await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'm1')
    expect(h.stopped).toEqual([])
    expect([...h.sessions.keys()]).toEqual(before)
    phone.ws.close()
  })

  it('a reply quoting a long answer from the agent is sent, with the quote cut short', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    // A long answer is the one you most often answer point by point. Its quote
    // used to be over the limit, and the whole message was refused.
    const long = 'The plan, step by step. '.repeat(400)
    phone.send({
      t: 'req',
      id: 'q1',
      method: 'chat.send',
      params: {
        chatId: 'c1',
        text: 'do step two first',
        localId: 'L-quote',
        replyTo: { role: 'assistant', text: long }
      }
    })
    const res = await phone.until((f) => f.t === 'res' && (f as { id?: string }).id === 'q1')
    expect(res).toMatchObject({ ok: true })
    const sent = h.sent.find((s) => s.localId === 'L-quote')
    expect(sent?.text).toBe('do step two first')
    expect(sent?.replyTo?.role).toBe('assistant')
    expect(sent?.replyTo?.text).toBe(long.slice(0, 4_000))
    phone.ws.close()
  })

  it('the folder chat keeps the folder; a new conversation gets its own copy', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.next() // welcome
    h.branchCuts.length = 0

    // c1 is the conversation in the project folder — the one the project row
    // opens. Writing in it must not move it onto a branch: that took the
    // conversation out from under the project row and left an empty chat in its
    // place, which on the phone looked like sending a message had made a second
    // chat.
    phone.send({
      t: 'req',
      id: 'b1',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'in the folder' }
    })
    await phone.until((f) => f.t === 'res')
    expect(h.branchCuts).toEqual([])

    // A conversation opened with "+ New chat" is the other kind, and its first
    // message names its branch.
    phone.send({ t: 'req', id: 'b2', method: 'chat.create', params: { workspaceId: 'w1' } })
    await phone.until((f) => f.t === 'res' && (f as { id: string }).id === 'b2')
    phone.send({
      t: 'req',
      id: 'b3',
      method: 'chat.send',
      params: { chatId: 'c-new', text: 'add a settings screen' }
    })
    await phone.until((f) => f.t === 'res' && (f as { id: string }).id === 'b3')
    expect(h.branchCuts).toEqual(['add a settings screen'])
    phone.ws.close()
  })

  it('makes one chat for one request, however often a phone asks', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    h.created.length = 0
    const ask = async (id: string, requestId?: string): Promise<unknown> => {
      phone.send({ t: 'req', id, method: 'chat.create', params: { workspaceId: 'w1', requestId } })
      return phone.until((f) => f.t === 'res' && (f as { id: string }).id === id)
    }
    for (const id of ['q1', 'q2']) {
      expect(await ask(id, 'share-1')).toMatchObject({ ok: true, result: { chatId: 'c-new' } })
    }
    expect(h.created).toEqual(['w1'])
    await ask('q3', 'share-2')
    await ask('q4')
    await ask('q5')
    expect(h.created).toHaveLength(4)
    phone.ws.close()
  })

  // A share whose first new chat failed is aimed at another project: it landed in the first one, and the phone said the second.
  it('the same request for another project or workspace is another chat', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    h.created.length = 0
    const ask = async (id: string, workspaceId: string, spaceId?: string): Promise<unknown> => {
      const params = { workspaceId, spaceId, requestId: 'share-moved' }
      phone.send({ t: 'req', id, method: 'chat.create', params })
      return phone.until((f) => f.t === 'res' && (f as { id: string }).id === id)
    }
    await ask('m1', 'w1')
    await ask('m2', 'w2')
    await ask('m3', 'w1', 'hobby')
    await ask('m4', 'w1')
    expect(h.created).toEqual(['w1', 'w2', 'w1'])
    phone.ws.close()
  })

  // "I have that one" to a message for another chat made the phone say it was there.
  it('a message id taken in one chat is not taken in another', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const send = async (id: string, chatId: string): Promise<unknown> => {
      const params = { chatId, text: 'moved', localId: 'L-moved' }
      phone.send({ t: 'req', id, method: 'chat.send', params })
      return phone.until((f) => f.t === 'res' && (f as { id: string }).id === id)
    }
    expect(await send('v1', 'c1')).toMatchObject({ ok: true })
    const other = (await send('v2', 'c-new')) as { ok: boolean; result?: { duplicate?: boolean } }
    expect(other.ok).toBe(true)
    expect(other.result?.duplicate).toBeUndefined()
    expect(await send('v3', 'c-new')).toMatchObject({ result: { duplicate: true } })
    expect(h.sent.filter((s) => s.localId === 'L-moved')).toHaveLength(2)
    phone.ws.close()
  })

  it('a new conversation from the phone runs its agent in its own copy, not the project folder', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    for (const [id, s] of h.sessions) if (s.chatId === 'c-new') h.sessions.delete(id)
    h.cutTo = '/tmp/rowfill/.worktrees/wt-new'
    h.startedIn.length = 0
    try {
      phone.send({ t: 'req', id: 'n1', method: 'chat.create', params: { workspaceId: 'w1' } })
      await phone.until((f) => f.t === 'res' && (f as { id: string }).id === 'n1')
      phone.send({
        t: 'req',
        id: 'n2',
        method: 'chat.send',
        params: { chatId: 'c-new', text: 'add a settings screen' }
      })
      const res = await phone.until((f) => f.t === 'res' && (f as { id: string }).id === 'n2')
      expect(res).toMatchObject({ ok: true })
      // The copy was cut for this message, and the agent works in it. It used
      // to start in the project folder: the chat sat on its new branch on the
      // Mac while everything the agent did went into the main checkout.
      expect(h.startedIn).toEqual(['/tmp/rowfill/.worktrees/wt-new'])
    } finally {
      h.cutTo = null
      h.chatCwd.clear()
      phone.ws.close()
    }
  })

  it('repairs a stored split emoji and delivers the newest reply after it', async () => {
    h.events.set('c-unicode', [
      {
        seq: 1,
        kind: 'tool_result',
        ts: 1,
        data: JSON.stringify({
          kind: 'tool_result',
          toolId: 'tool',
          ok: true,
          summary: ('a'.repeat(399) + '😀').slice(0, 400)
        })
      },
      {
        seq: 2,
        kind: 'assistant',
        ts: 2,
        data: JSON.stringify({ kind: 'assistant', id: 'newest', text: 'Newest reply 😀' })
      }
    ])
    const phone = new FakePhone(secret)
    try {
      await phone.connect()
      phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
      await phone.until((frame) => frame.t === 'welcome')
      phone.send({ t: 'subscribe', chatId: 'c-unicode', afterSeq: 0 })
      const received: unknown[] = []
      await phone.until((frame) => {
        if (frame.t === 'event') received.push(frame.event)
        return frame.t === 'draft'
      })
      expect(received).toMatchObject([
        { seq: 1, data: { summary: 'a'.repeat(399) + '�' } },
        { seq: 2, data: { text: 'Newest reply 😀' } }
      ])
    } finally {
      phone.ws.close()
    }
  })

  it('the share sheet: a welcome without projects and chats, then answers only; its photo runs once', async () => {
    const sheet = new FakePhone(secret)
    const app = new FakePhone(secret)
    await app.connect()
    app.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/2.0', caps: ['chats-delta'] })
    const full = await app.until((f) => f.t === 'welcome')
    if (full.t !== 'welcome') throw new Error('unreachable')
    expect(full.chats.length).toBeGreaterThan(0)
    await sheet.connect()
    const before = h.sent.length
    const photo = (id: string): object => ({
      t: 'req',
      id,
      method: 'chat.send',
      params: { chatId: 'c1', text: 'look', localId: 'share-1', images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] }
    })
    // Said right behind the hello, before the welcome came back.
    sheet.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/2.0', caps: ['send-only'] })
    sheet.send(photo('s1'))
    const heard: string[] = []
    await sheet.until((f) => {
      heard.push(f.t)
      if (f.t === 'welcome') expect({ tree: f.tree, chats: f.chats }).toEqual({ tree: [], chats: [] })
      return f.t === 'res'
    })
    // The app, opened next, still holds it and sends it again under the same id.
    app.send(photo('a1'))
    expect(await app.until((f) => f.t === 'res')).toMatchObject({ id: 'a1', ok: true })
    // Whatever the Mac tells every phone does not go to the sheet.
    sheet.send({ t: 'ping' })
    await sheet.until((f) => (heard.push(f.t), f.t === 'pong'))
    expect(heard).toEqual(['welcome', 'res', 'pong'])
    expect(h.sent.length - before).toBe(1)
    // Keys and logins: the sheet's link may not answer, nor leave a key to sign with; the app's may.
    for (const [id, method, params] of [
      ['k1', 'approval.enroll', { key: 'AAAA' }],
      ['k2', 'approval.secure', { id: 'gate-x', approve: true, digest: 'd', sig: 's' }],
      ['k3', 'approval.again', { id: 'gate-x' }],
      ['k7', 'approval.card', { id: 'gate-x' }],
      ['k5', 'macAsk.open', { kind: 'close', workspaceId: 'w1', chatId: 'c1' }],
      ['k6', 'macAsk.answer', { id: 'mac-x', button: 'close' }]
    ] as const) {
      sheet.send({ t: 'req', id, method, params })
      expect(await sheet.until((f) => f.t === 'res')).toMatchObject({
        id,
        ok: false,
        error: { code: 'unavailable' }
      })
    }
    app.send({ t: 'req', id: 'k4', method: 'approval.secure', params: { id: 'gate-x', approve: true, digest: 'd', sig: 's' } })
    const gone = await app.until((f) => f.t === 'res' && f.id === 'k4')
    expect(gone).toMatchObject({ ok: false })
    expect(gone).not.toMatchObject({ error: { code: 'unavailable' } })
    app.send({ t: 'req', id: 'k8', method: 'approval.card', params: { id: 'gate-x' } })
    expect(await app.until((f) => f.t === 'res' && f.id === 'k8')).toMatchObject({ ok: false, error: { code: 'gone' } })
    sheet.ws.close()
    app.ws.close()
  })

  it('the Mac’s clean-up question is on the phones that can show it, answered once, and an older app hears nothing', async () => {
    const { linkMacAsks, macAsksChanged } = await import('./mac-asks-live')
    const { tellMacAsks } = await import('./index')
    let card: import('../../shared/cleanup-agent').CleanupCard | null = null
    const answers: unknown[] = []
    linkMacAsks(
      {
        cleanupCard: () => card,
        answerCleanup: async (a: unknown) => {
          answers.push(a)
          card = null
          return { text: 'Freed 6.0 GB.' }
        },
        oldAgents: () => null
      } as never,
      tellMacAsks
    )
    const old = new FakePhone(secret)
    await old.connect()
    old.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/2.0', caps: ['bulk-delete'] })
    await old.until((f) => f.t === 'welcome')
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/2.0', caps: ['mac-asks'] })
    type Asks = { asks: { id: string; items: unknown[] }[] }
    const heard = async (): Promise<Asks> => (await phone.until((f) => f.t === 'macAsks')) as unknown as Asks
    expect((await heard()).asks).toEqual([])
    card = { type: 'question', items: [{ id: 'cache:1', kind: 'cache', title: 'Gradle', what: 'Build files.', detail: 'old', bytes: 6e9 }] }
    macAsksChanged('clean-up')
    const [ask] = (await heard()).asks
    const say = async (id: string): Promise<unknown> => {
      phone.send({ t: 'req', id, method: 'macAsk.answer', params: { id: ask.id, button: 'go', ids: ['cache:1'] } })
      return phone.until((f) => f.t === 'res' && f.id === id)
    }
    expect(await say('m1')).toMatchObject({ ok: true, result: { text: 'Freed 6.0 GB.' } })
    expect(await say('m2')).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(answers).toEqual([{ type: 'question', ids: ['cache:1'] }])
    const seen: string[] = []
    old.send({ t: 'ping' })
    await old.until((f) => (seen.push(f.t), f.t === 'pong'))
    expect(seen).not.toContain('macAsks')
    old.ws.close()
    phone.ws.close()
  })

  // ---- the same Wi-Fi link (direct-server.ts) ----
  const hello = (extra: object = {}): object => ({
    t: 'hello',
    v: 1,
    device: 'iphone-1',
    token,
    app: 'ios/2.0',
    caps: ['chats-delta', 'direct'],
    ...extra
  })
  let at = { port: 0, hosts: [] as string[] }
  const direct = (): DirectPhone => new DirectPhone(secret, machineId(), at.port)

  it('same Wi-Fi: only a phone whose app can use it is told where, and only then is anything open', async () => {
    const old = new FakePhone(secret)
    await old.connect()
    old.send(hello({ caps: ['chats-delta'] }))
    await old.until((f) => f.t === 'welcome')
    old.send({ t: 'ping' })
    const got: string[] = []
    await old.until((f) => (got.push(f.t), f.t === 'pong'))
    expect(got).not.toContain('direct')
    expect(h.kv.get('companion.direct.port')).toBeUndefined()

    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send(hello())
    const f = await phone.until((x) => x.t === 'direct')
    if (f.t !== 'direct') throw new Error('unreachable')
    expect(f).toMatchObject({ v: 1, hosts: ['127.0.0.1'] })
    expect(f.port).toBeGreaterThan(0)
    // No name of the Mac or anything else in it.
    expect(Object.keys(f).sort()).toEqual(['hosts', 'port', 't', 'v'])
    at = f
    old.ws.close()
    phone.ws.close()
  })

  it('same Wi-Fi: welcomed, and a message cut off on one way and sent again on the other runs once', async () => {
    const relayed = new FakePhone(secret)
    await relayed.connect()
    relayed.send(hello())
    await relayed.until((f) => f.t === 'welcome')
    const before = h.sent.length
    const send = (id: string, localId: string, text: string): object => ({
      t: 'req',
      id,
      method: 'chat.send',
      params: { chatId: 'c1', text, localId }
    })
    // Sent through the relay; the phone moves before it hears the answer, and asks again.
    relayed.send(send('r1', 'M-switch-1', 'one'))
    const near = direct()
    expect(await near.connect()).toBe(true)
    near.send(hello())
    expect((await near.until((f) => f.t === 'welcome')).t).toBe('welcome')
    near.send(send('r1', 'M-switch-1', 'one'))
    expect(await near.until((f) => f.t === 'res')).toMatchObject({ id: 'r1', ok: true })
    relayed.ws.close()
    // And back: the direct socket dies right after the send.
    near.send(send('r2', 'M-switch-2', 'two'))
    await new Promise((r) => setTimeout(r, 30))
    near.socket.destroy()
    const back = new FakePhone(secret)
    await back.connect()
    back.send(hello())
    await back.until((f) => f.t === 'welcome')
    back.send(send('r2', 'M-switch-2', 'two'))
    expect(await back.until((f) => f.t === 'res')).toMatchObject({ id: 'r2', ok: true })
    expect(h.sent.slice(before).map((s) => s.text)).toEqual(['one', 'two'])
    // The chat's log has each once, in order, so the catch-up shows neither twice nor missing.
    back.send({ t: 'subscribe', chatId: 'c1', afterSeq: 0 })
    const seqs: number[] = []
    const texts: string[] = []
    await back.until((f) => {
      if (f.t === 'event') {
        seqs.push(f.event.seq)
        if (f.event.data.kind === 'user') texts.push(f.event.data.text)
      }
      return f.t === 'draft'
    })
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0] + i))
    expect(texts.filter((t) => t === 'one' || t === 'two')).toEqual(['one', 'two'])
    back.ws.close()
  })

  it('same Wi-Fi: streaming text and a long catch-up arrive, unpaced and whole', async () => {
    // Both wait on how much is queued for the relay (relay-pacer.ts); a direct link has no such queue.
    h.events.set(
      'c-near',
      Array.from({ length: 500 }, (_, i) => ({
        seq: i + 1,
        kind: 'user',
        data: JSON.stringify({ kind: 'user', text: `m${i}` }),
        ts: 1
      }))
    )
    const near = direct()
    expect(await near.connect()).toBe(true)
    near.send(hello())
    await near.until((f) => f.t === 'welcome')
    near.send({ t: 'subscribe', chatId: 'c-near', afterSeq: 0 })
    let events = 0
    const t = Date.now()
    await near.until((f) => (f.t === 'event' && events++, f.t === 'draft'))
    expect(events).toBe(500)
    // Through the relay's allowance this takes about 5 s.
    expect(Date.now() - t).toBeLessThan(3000)
    logBus.emit('delta', { chatId: 'c-near', text: 'Hel' })
    logBus.emit('delta', { chatId: 'c-near', text: 'lo' })
    let text = ''
    await near.until((f) => (f.t === 'delta' && (text += f.text), text === 'Hello'))
    near.socket.destroy()
  })

  it('same Wi-Fi: the relay going away does not touch it', async () => {
    const near = direct()
    expect(await near.connect()).toBe(true)
    near.send(hello())
    await near.until((f) => f.t === 'welcome')
    const other = new WebSocket(`ws://127.0.0.1:${port()}/m/${machineId()}`)
    other.on('message', (d) => {
      const f = JSON.parse(d.toString()) as { t: string; nonce?: string }
      if (f.t === 'challenge')
        other.send(JSON.stringify({ t: 'auth', sig: signNonce(Buffer.from(f.nonce!, 'base64')) }))
    })
    for (let i = 0; i < 100 && companionState().relay.state === 'connected'; i++)
      await new Promise((r) => setTimeout(r, 20))
    expect(companionState().relay.state).not.toBe('connected')
    near.send({ t: 'ping' })
    expect((await near.until((f) => f.t === 'pong')).t).toBe('pong')
    expect(companionState().connected).toEqual(['iphone-1'])
    other.close()
    near.socket.destroy()
    for (let i = 0; i < 200 && companionState().relay.state !== 'connected'; i++)
      await new Promise((r) => setTimeout(r, 20))
  }, 15_000)

  it('same Wi-Fi: nothing before a right hello, and a recording of a whole session does nothing', async () => {
    // Knows the pairing secret, not the token: refused, as on the relay.
    const bad = direct()
    await bad.connect()
    bad.send(hello({ token: 'nope' }))
    expect(await bad.next()).toEqual({ t: 'bye', reason: 'unauthorized' })
    await bad.closed
    // Anything before hello: hung up on, and not acted on.
    const before = h.sent.length
    const eager = direct()
    await eager.connect()
    eager.send({
      t: 'req',
      id: 'x',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'no hello', localId: 'M-eager' }
    })
    await eager.closed
    expect(eager.inbox).toEqual([])
    // Somebody records every byte the phone sent and plays it back.
    const near = direct()
    await near.connect()
    near.send(hello())
    await near.until((f) => f.t === 'welcome')
    near.send({
      t: 'req',
      id: 'y',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'recorded' }
    })
    await near.until((f) => f.t === 'res')
    near.socket.destroy()
    expect(h.sent.slice(before).map((s) => s.text)).toEqual(['recorded'])
    const heard = await DirectPhone.replay(at.port, near.wrote)
    // Its first message was good once: hung up on without a byte.
    expect(heard.length).toBe(0)
    expect(h.sent.slice(before).map((s) => s.text)).toEqual(['recorded'])
  })

  it('same Wi-Fi: a phone removed mid-session is cut off at once and cannot come back', async () => {
    const near = direct()
    await near.connect()
    near.send(hello())
    await near.until((f) => f.t === 'welcome')
    near.send({ t: 'subscribe', chatId: 'c1', afterSeq: 0 })
    await near.until((f) => f.t === 'draft')
    near.inbox.length = 0
    const kept = h.devices.get('iphone-1')!
    const start = { token: 'ef'.repeat(40), env: 'production', id: 'k1', key: Buffer.alloc(32, 9).toString('base64') }
    near.send({ t: 'req', id: 'wait', method: 'activity.standby', params: start })
    expect(await near.until((f) => f.t === 'res' && f.id === 'wait')).toMatchObject({ ok: true })
    expect(h.kv.get('companion.workActivityStart')).toBeTruthy()
    near.inbox.length = 0
    revokePhone('iphone-1')
    expect(h.kv.get('companion.workActivityStart')).toBe('') // the key of its next card, too
    // What happens on the Mac from now on is not told to it, and what it says is not heard.
    const before = h.sent.length
    h.agentBus.emit('user', {
      id: 's',
      chatId: 'c1',
      workspaceId: 'w1',
      text: 'secret',
      images: [],
      from: 'desktop'
    })
    near.send({
      t: 'req',
      id: 'z',
      method: 'chat.send',
      params: { chatId: 'c1', text: 'still me' }
    })
    await near.closed
    expect(near.inbox).toEqual([])
    expect(h.sent.length).toBe(before)
    // The last phone is gone: nothing listens.
    expect(await direct().connect()).toBe(false)
    // Another phone paired: it listens again, the removed one still gets not a byte.
    h.devices.set('iphone-2', { ...kept, id: 'iphone-2', secret: randomBytes(32), token: 'other' })
    h.kv.set('companion.direct.phones', '["iphone-2"]')
    pairingBus.emit('changed')
    await new Promise((r) => setTimeout(r, 100))
    const again = direct()
    expect(await again.connect()).toBe(false)
    expect(again.raw.length).toBe(0)
    const second = new DirectPhone(h.devices.get('iphone-2')!.secret, machineId(), at.port)
    expect(await second.connect()).toBe(true)
    second.socket.destroy()
    // Put back for the tests that follow.
    h.devices.delete('iphone-2')
    h.devices.set('iphone-1', kept)
    pairingBus.emit('changed')
  })

  it('same Wi-Fi: a caller that never makes a sealed frame leaves no trace, removal cuts it', async () => {
    mkdirSync('/tmp/superagent-e2e', { recursive: true })
    const opens = new FakePhone(secret)
    await opens.connect()
    opens.send(hello())
    await opens.until((f) => f.t === 'direct' && f.port > 0)
    opens.ws.close()
    await new Promise((r) => setTimeout(r, 100))
    const connected = vi.fn()
    companionBus.on('state', connected)
    const size = (): number => {
      const f = '/tmp/superagent-e2e/companion.log'
      return existsSync(f) ? statSync(f).size : 0
    }
    const before = size()
    const junk = direct()
    expect(await junk.connect()).toBe(true)
    junk.write(DirectPhone.framed('x'.repeat(200)))
    await junk.closed
    const half = direct()
    expect(await half.connect()).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(connected).not.toHaveBeenCalled()
    expect(size()).toBe(before)
    companionBus.off('state', connected)
    // Another phone keeps the listener up, so it is the removal that cuts this one.
    const kept = h.devices.get('iphone-1')!
    h.devices.set('iphone-2', { ...kept, id: 'iphone-2', secret: randomBytes(32), token: 'other' })
    h.kv.set('companion.direct.phones', '["iphone-1","iphone-2"]')
    const t = Date.now()
    revokePhone('iphone-1')
    await half.closed
    expect(Date.now() - t).toBeLessThan(1000)
    expect(half.inbox).toEqual([])
    h.devices.set('iphone-1', kept)
    h.devices.delete('iphone-2')
    pairingBus.emit('changed')
  })

  it('same Wi-Fi: the switch closes it for a phone in use, which is told, and opens it again', async () => {
    const relayed = new FakePhone(secret)
    await relayed.connect()
    relayed.send(hello())
    await relayed.until((f) => f.t === 'direct' && f.port > 0)
    const near = direct()
    expect(await near.connect()).toBe(true)
    near.send(hello())
    await near.until((f) => f.t === 'welcome')
    setDirectOn(false)
    await near.closed
    expect(companionState().directOn).toBe(false)
    expect(await relayed.until((f) => f.t === 'direct')).toMatchObject({ port: 0, hosts: [] })
    expect(await direct().connect()).toBe(false)
    // Said again to one that arrives with an address from before.
    const later = new FakePhone(secret)
    await later.connect()
    later.send(hello())
    expect(await later.until((f) => f.t === 'direct')).toMatchObject({ port: 0, hosts: [] })
    setDirectOn(true)
    expect(await later.until((f) => f.t === 'direct')).toMatchObject({ hosts: ['127.0.0.1'] })
    const again = direct()
    expect(await again.connect()).toBe(true)
    again.socket.destroy()
  })

  it('same Wi-Fi: an older app put back on the phone ends the listening', async () => {
    const old = new FakePhone(secret)
    await old.connect()
    old.send(hello({ caps: ['chats-delta'] }))
    await old.until((f) => f.t === 'welcome')
    old.send({ t: 'ping' })
    await old.until((f) => f.t === 'pong')
    expect(h.kv.get('companion.direct.phones')).toBe('[]')
    expect(await direct().connect()).toBe(false)
    const now = new FakePhone(secret)
    await now.connect()
    now.send(hello())
    await now.until((f) => f.t === 'direct' && f.port > 0)
    const near = direct()
    expect(await near.connect()).toBe(true)
    near.socket.destroy()
  })

  it('a phone that keeps asking for the same catch-up is not sent it every time', async () => {
    // A long conversation, read from the store (nothing of it in memory).
    h.events.set(
      'c-long',
      Array.from({ length: 1200 }, (_, i) => ({
        seq: i + 1,
        kind: 'assistant',
        data: JSON.stringify({ kind: 'assistant', id: `m${i}`, text: `line ${i}` }),
        ts: 1
      }))
    )
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')

    // One ask is answered whole, across pages, and ends on the draft.
    phone.send({ t: 'subscribe', chatId: 'c-long', afterSeq: 0 })
    const seqs: number[] = []
    await phone.until((f) => {
      if (f.t === 'event') seqs.push((f as { event: { seq: number } }).event.seq)
      return f.t === 'draft'
    })
    expect(seqs).toEqual(Array.from({ length: 1200 }, (_, i) => i + 1))

    // What took main down: every event that did not line up on the phone was
    // another ask, each answered in full. Three hundred of them used to be
    // 360,000 events queued at once.
    let events = 0
    phone.ws.on('message', () => events++)
    for (let i = 0; i < 300; i++) phone.send({ t: 'subscribe', chatId: 'c-long', afterSeq: 0 })
    await new Promise((r) => setTimeout(r, 1500))
    expect(events).toBeLessThan(5000)
    phone.ws.close()
    // The relay takes 100 messages a second, so 1,200 events need about 15 s.
  }, 30_000)

  it('the phone taps, scrolls and types into the conversation’s browser, and only there', async () => {
    // A phone that was never paired: its frames open with no device's key, so
    // the Mac drops it, answers nothing, and no page hears a thing.
    const stranger = new FakePhone(randomBytes(32))
    await stranger.connect()
    stranger.send({
      t: 'req',
      id: 'x0',
      method: 'browser.input',
      params: { chatId: 'c1', action: { type: 'click', x: 0.5, y: 0.5 } }
    })
    await new Promise((r) => setTimeout(r, 150))
    expect(stranger.inbox).toEqual([])
    expect(h.paneEvents).toEqual([])
    stranger.ws.close()

    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/0.1' })
    await phone.until((f) => f.t === 'welcome')
    const ask = async (id: string, params: unknown): Promise<ServerFrame> => {
      phone.send({ t: 'req', id, method: 'browser.input', params } as never)
      return phone.until((f) => f.t === 'res' && (f as { id?: string }).id === id)
    }
    expect(h.paneEvents).toEqual([])

    // No page open: refused, nothing sent.
    h.paneUrl = ''
    expect(
      await ask('i0', { chatId: 'c1', action: { type: 'click', x: 0.5, y: 0.5 } })
    ).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    h.paneUrl = 'http://localhost:5173/'
    const i1 = await ask('i1', { chatId: 'c1', action: { type: 'click', x: 0.25, y: 0.5 } })
    expect(i1).toMatchObject({ ok: true })
    expect(
      await ask('i2', {
        chatId: 'c1',
        action: { type: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: -0.25 }
      })
    ).toMatchObject({ ok: true })
    expect(await ask('i3', { chatId: 'c1', action: { type: 'text', text: 'hi' } })).toMatchObject({
      ok: true
    })
    expect(await ask('i4', { chatId: 'c1', action: { type: 'key', key: 'Enter' } })).toMatchObject({
      ok: true
    })
    expect(h.paneEvents.map((e) => e.type)).toEqual([
      'mouseMove',
      'mouseDown',
      'mouseUp',
      'mouseWheel',
      'keyDown',
      'char',
      'keyUp'
    ])
    expect(h.paneEvents[1]).toMatchObject({ x: 250, y: 400 })
    expect(h.paneEvents[3]).toMatchObject({ x: 500, y: 400, deltaY: -200 })
    expect(h.paneTyped).toEqual(['hi'])

    // Another chat, a chat that is not there, a bad point, a key it has no business pressing.
    const before = h.paneEvents.length
    expect(
      await ask('i5', { chatId: 'c-new', action: { type: 'click', x: 0.5, y: 0.5 } })
    ).toMatchObject({ ok: false })
    expect(
      await ask('i6', { chatId: 'nope', action: { type: 'click', x: 0.5, y: 0.5 } })
    ).toMatchObject({ ok: false, error: { code: 'not-found' } })
    expect(
      await ask('i7', { chatId: 'c1', action: { type: 'click', x: 4, y: 0.5 } })
    ).toMatchObject({ ok: false, error: { code: 'bad-params' } })
    expect(
      await ask('i8', { chatId: 'c1', action: { type: 'key', key: 'q', meta: true } })
    ).toMatchObject({ ok: false, error: { code: 'bad-params' } })
    expect(h.paneEvents.length).toBe(before)
    h.paneUrl = ''
    phone.ws.close()
  })

  it('thousands of long cards: Today and a Todo list fit, what cannot is refused, the link stays up', async () => {
    const lost: unknown[] = []
    const onLost = (s: { state: string }): void => void (s.state !== 'connected' && lost.push(s))
    companionBus.on('state', () => onLost(companionState().relay))
    const card = (i: number, body: string): Record<string, unknown> => ({
      id: `card-${i}`,
      workspaceId: `w${i % 9}`,
      title: `Card ${i}`,
      body,
      status: 'todo',
      chatId: null,
      branch: null,
      images: [],
      tags: [],
      position: i,
      createdAt: 1,
      updatedAt: 1
    })
    // What the App Store app says and asks; an older one says no caps at all.
    for (const caps of [['chats-delta', 'bulk-delete', 'prompts'], undefined]) {
      const phone = new FakePhone(secret)
      await phone.connect()
      phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/1.0.3', caps })
      await phone.until((f) => f.t === 'welcome')
      let n = 0
      const ask = async (method: string, params: unknown): Promise<unknown> => {
        const id = `big-${++n}`
        phone.send({ t: 'req', id, method, params })
        return phone.until((f) => f.t === 'res' && f.id === id)
      }
      h.cards = Array.from({ length: 5000 }, (_, i) => card(i, 'long '.repeat(800)))
      const today = await ask('today.get', { date: '2026-12-28' })
      expect(today).toMatchObject({ ok: true })
      const cards = (today as { result: { cards: { title: string }[] } }).result.cards
      expect(cards).toHaveLength(9 * 41)
      expect(cards[40].title).toMatch(/^516 more, 556 in all/)

      h.cards = Array.from({ length: 1000 }, (_, i) => card(i, 'long '.repeat(300)))
      const board = await ask('board.list', { workspaceId: 'w1' })
      expect((board as { result: unknown[] }).result).toHaveLength(1000)

      // A card opened from that list and saved with a new title: its text on the Mac stays whole.
      const got = (board as { result: { id: string; body: string }[] }).result[5]
      expect(got.body.length).toBeLessThan(1500)
      await ask('board.update', { id: got.id, title: 'Renamed', body: got.body })
      expect(h.cards[5]).toMatchObject({ title: 'Renamed', body: 'long '.repeat(300) })

      // The list grows and is sent again, cut shorter; the card opened before that is saved.
      const words = Array.from({ length: 800 }, (_, i) => `w${i} `).join('')
      h.cards = Array.from({ length: 300 }, (_, i) => card(i, words))
      const open = async (): Promise<string> =>
        ((await ask('board.list', { workspaceId: 'w1' })) as { result: { body: string }[] })
          .result[5].body
      const first = await open()
      h.cards.push(...Array.from({ length: 900 }, (_, i) => card(300 + i, words)))
      expect((await open()).length).toBeLessThan(first.length - 500)
      expect(
        await ask('board.update', { id: 'card-5', title: 'A', body: `Hi ${first}` })
      ).toMatchObject({ ok: true })
      expect(h.cards[5]).toMatchObject({ title: 'A', body: `Hi ${words}` })
      // Notes typed after the line, one that fits and one that would push the end out.
      const noted = await open()
      expect(
        await ask('board.update', { id: 'card-5', body: `${noted}\nCalled them.` })
      ).toMatchObject({ ok: true })
      expect(h.cards[5]).toMatchObject({ body: `Hi ${words}\nCalled them.` })
      expect(
        await ask('board.update', { id: 'card-5', body: `${'x'.repeat(600)}${await open()}` })
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/a card holds 4,000/) } })
      expect(h.cards[5]).toMatchObject({ body: `Hi ${words}\nCalled them.` })
      // Saved again from the old text: the card is another by now, so said, not written.
      expect(await ask('board.update', { id: 'card-5', title: 'B', body: first })).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/^Not saved/) }
      })
      expect(h.cards[5]).toMatchObject({ title: 'A', body: `Hi ${words}\nCalled them.` })

      // Too many for one message even without their texts: said, not sent.
      h.cards = Array.from({ length: 9000 }, (_, i) => card(i, ''))
      expect(await ask('board.list', { workspaceId: 'w1' })).toMatchObject({
        ok: false,
        error: { code: 'unavailable', message: expect.stringMatching(/too big to send/) }
      })
      // The same connection still answers.
      expect(await ask('chat.list', {})).toMatchObject({ ok: true })
      expect(phone.ws.readyState).toBe(WebSocket.OPEN)
      phone.ws.close()
    }
    h.cards = []
    expect(lost).toEqual([])
    expect(companionState().relay.state).toBe('connected')
  })

  it('two phones keep separate records of the cards each was sent cut', async () => {
    const kept = h.devices.get('iphone-1')!
    const other = randomBytes(32)
    h.devices.set('iphone-2', { ...kept, id: 'iphone-2', secret: other })
    h.kv.set('companion.boardCuts.iphone-1', '{}')
    const words = Array.from({ length: 800 }, (_, i) => `w${i} `).join('')
    const card = (i: number): Record<string, unknown> => ({
      id: `card-${i}`,
      workspaceId: 'w1',
      title: `Card ${i}`,
      body: words,
      status: 'todo',
      images: [],
      tags: []
    })
    const on = async (
      device: string,
      key: Buffer
    ): Promise<{ ask: (method: string, params: unknown) => Promise<unknown>; ws: WebSocket }> => {
      const phone = new FakePhone(key)
      await phone.connect()
      phone.send({ t: 'hello', v: 1, device, token, app: 'ios/1.0.16' })
      await phone.until((f) => f.t === 'welcome')
      let n = 0
      return {
        ws: phone.ws,
        ask: (method, params) => {
          const id = `${device}-${++n}`
          phone.send({ t: 'req', id, method, params })
          return phone.until((f) => f.t === 'res' && f.id === id)
        }
      }
    }
    const one = await on('iphone-1', secret)
    const two = await on('iphone-2', other)

    // The first phone is sent the card cut, the second one whole.
    h.cards = Array.from({ length: 1200 }, (_, i) => card(i))
    const cut = (await one.ask('board.list', { workspaceId: 'w1' })) as {
      result: { body: string }[]
    }
    expect(cut.result[5].body).toContain('more characters on the Mac')
    h.cards = [card(5)]
    const whole = (await two.ask('board.list', { workspaceId: 'w1' })) as {
      result: { body: string }[]
    }
    expect(whole.result[0].body).toBe(words)

    // The first may not replace what it never saw the end of; the second may.
    const save = { id: 'card-5', body: 'Rewritten' }
    expect(await one.ask('board.update', save)).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/^Not saved/) }
    })
    expect(h.cards[0]).toMatchObject({ body: words })
    // Nor once the other is sent the card by a project panel; its own answer from there does count.
    const answer = { id: 'card-5', path: '/not/one/of/its/pictures' }
    expect(await two.ask('panels.cardImageRemove', answer)).toMatchObject({ ok: true })
    expect(await one.ask('board.update', save)).toMatchObject({ ok: false })
    expect(await two.ask('board.update', save)).toMatchObject({ ok: true })
    expect(h.cards[0]).toMatchObject({ body: 'Rewritten' })
    h.cards = [card(5)]
    expect(await one.ask('panels.cardImageRemove', answer)).toMatchObject({ ok: true })
    expect(await one.ask('board.update', save)).toMatchObject({ ok: true })

    one.ws.close()
    two.ws.close()
    h.cards = []
    h.devices.delete('iphone-2')
    pairingBus.emit('changed')
  })

  it('phones kept by the relay when our link is replaced are asked to reconnect, then welcomed', async () => {
    // Sleep, a network change, or `kick` on wake / unlock: the Mac dials again
    // while the relay still holds the old link. The relay keeps the phones and
    // announces them to the new link, which cannot speak to them (their keys
    // are pinned to the old link's salt). They used to sit on "Live", every
    // reply dropped, until their ping gave up a minute later.
    const hello = { t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/1.0.3' }
    const silent = new FakePhone(secret)
    const chatty = new FakePhone(secret)
    for (const p of [silent, chatty]) {
      p.strict = false
      await p.connect()
      p.send(hello)
      expect((await p.until((f) => f.t === 'welcome')).t).toBe('welcome')
    }
    const closed = (p: FakePhone): Promise<{ code: number; at: number }> =>
      new Promise((r) => p.ws.once('close', (code) => r({ code, at: Date.now() })))
    const silentClosed = closed(silent)
    const chattyClosed = closed(chatty)

    // Another link with this Mac's identity takes the room: the relay keeps the phones.
    const other = new WebSocket(`ws://127.0.0.1:${port()}/m/${machineId()}`)
    other.on('message', (d) => {
      const f = JSON.parse(d.toString()) as { t: string; nonce?: string }
      if (f.t === 'challenge')
        other.send(JSON.stringify({ t: 'auth', sig: signNonce(Buffer.from(f.nonce!, 'base64')) }))
    })
    for (let i = 0; i < 100 && companionState().relay.state === 'connected'; i++)
      await new Promise((r) => setTimeout(r, 20))
    // Ours redials (backoff ~1 s) and takes it back: the phones are announced to it.
    for (let i = 0; i < 200 && companionState().relay.state !== 'connected'; i++)
      await new Promise((r) => setTimeout(r, 20))
    expect(companionState().relay.state).toBe('connected')
    const back = Date.now()
    other.close()

    // One phone's ping goes out before it hears anything: closed at once, the
    // ping not answered with a frame it could not open.
    chatty.send({ t: 'ping' })
    const c = await chattyClosed
    expect(c.code).toBe(1000)
    expect(c.at - back).toBeLessThan(2000)
    expect(chatty.unreadable).toBe(0)
    // The other says nothing: asked to reconnect within a few seconds, not a minute.
    const s = await silentClosed
    expect(s.code).toBe(1000)
    expect(s.at - back).toBeLessThan(5000)

    // Reconnecting, as the app does on that close: welcomed straight away.
    const again = new FakePhone(secret)
    await again.connect()
    again.send(hello)
    expect((await again.until((f) => f.t === 'welcome')).t).toBe('welcome')
    again.send({ t: 'ping' })
    expect((await again.until((f) => f.t === 'pong')).t).toBe('pong')
    again.ws.close()
  }, 20_000)

  it('a fresh phone may send its presence before hello and is still welcomed', async () => {
    // The app reports presence as it comes to the front, and that frame can leave a new socket
    // just ahead of hello. Only a phone kept from our previous link is asked to reconnect.
    const phone = new FakePhone(secret)
    await phone.connect()
    let closed = false
    phone.ws.once('close', () => (closed = true))
    phone.send({ t: 'req', id: 'p1', method: 'device.presence', params: { active: true } })
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token, app: 'ios/1.0.4' })
    expect((await phone.until((f) => f.t === 'welcome')).t).toBe('welcome')
    expect(closed).toBe(false)
    phone.ws.close()
  })

  it('refuses a bad token and an old protocol', async () => {
    const phone = new FakePhone(secret)
    await phone.connect()
    phone.send({ t: 'hello', v: 1, device: 'iphone-1', token: 'nope', app: 'ios/0.1' })
    expect(await phone.next()).toEqual({ t: 'bye', reason: 'unauthorized' })
    const old = new FakePhone(secret)
    await old.connect()
    old.send({ t: 'hello', v: 0, device: 'iphone-1', token, app: 'ios/0.0' })
    expect(await old.next()).toEqual({ t: 'bye', reason: 'version' })
  })
})

// Keep TS happy about unused imports pulled in for the mock factory above.
void EventEmitter
void generateKeyPairSync
void createPrivateKey
void createPublicKey
void sign
