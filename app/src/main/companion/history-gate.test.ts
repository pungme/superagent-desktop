import { describe, expect, it, vi } from 'vitest'

/** history.* reads and changes whole chats, apps.* the person's own agents and what they keep: only the app itself may ask, past its hello. Its own file and its
 *  own gate in session.ts, whatever other packages' gates cover. */
const h = vi.hoisted(() => ({ keys: null as unknown, reached: [] as string[] }))
vi.mock('electron', () => ({
  app: { getVersion: () => '9', getPath: () => '/nowhere' },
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
vi.mock('../store', () => ({
  lastChatEventSeq: () => 0,
  getChat: () => ({}),
  isIncognitoChat: () => false
}))
vi.mock('../drafts', () => ({ draftOf: () => '', saveDraft: () => undefined }))
vi.mock('./pairing', () => ({ pendingPairing: () => null, prettyHostname: () => 'Mac' }))
vi.mock('./phone-diagnostics', () => ({ savePhoneDiagnostic: () => ({ ok: true }) }))
vi.mock('./rpc', () => ({
  handleRpc: async (m: string) => (h.reached.push(m), { ok: true, result: 'RAN' }),
  listTree: () => [],
  listChats: () => [],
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
import { ClientConn } from './session'

const M = 'ab'.repeat(32)
const keys = deriveKeys(Buffer.alloc(32, 7), M)
h.keys = keys
const METHODS = ['before', 'untilDone', 'files', 'pins', 'pin', 'editResend'].map(
  (m) => `history.${m}`
).concat(['list', 'open', 'state', 'piece', 'save'].map((m) => `apps.${m}`))
/** The calls that got past this link, and what it was told. */
async function run(
  hello: string[] | null
): Promise<{ reached: string[]; answers: Record<string, unknown>[] }> {
  h.reached.length = 0
  const answers: Record<string, unknown>[] = []
  const open = new Opener(keys.m2p, aadFor(M, 'm2p'))
  const take = (_: string, payload: Buffer | string): boolean => {
    const f = JSON.parse(open.open(payload.toString())!) as Record<string, unknown>
    if (f.t === 'res') answers.push(f)
    return true
  }
  const relay = {
    send: take,
    closeConn: () => undefined,
    trust: () => undefined,
    queued: 0,
    bufferedAmount: 0
  }
  const conn = new ClientConn(
    'c1',
    relay as never,
    () => undefined,
    () => undefined
  )
  const s = new Sealer(keys.p2m, aadFor(M, 'p2m'))
  const say = (f: unknown): Promise<void> => conn.receive(s.seal(JSON.stringify(f)))
  await say(
    hello
      ? { t: 'hello', v: 1, device: 'iphone', token: 't', app: 'x', caps: hello }
      : { t: 'ping' }
  )
  for (const m of METHODS) await say({ t: 'req', id: m, method: m, params: { chatId: 'c' } })
  return { reached: [...h.reached], answers }
}

describe('who may ask for history.* and apps.*', () => {
  it.each([
    ['the share sheet’s link', ['send-only']],
    ['a phone before its hello', null]
  ])('not %s: every one is refused in words', async (_, hello) => {
    const { reached, answers } = await run(hello)
    expect(reached).toEqual([])
    expect(answers.map((a) => a.id)).toEqual(METHODS)
    for (const a of answers)
      expect(a).toMatchObject({
        ok: false,
        error: { code: 'unavailable', message: 'Open Superagent to do this.' }
      })
  })
  it('the app itself, all of them', async () => {
    expect((await run([])).reached).toEqual(METHODS)
  })
})
