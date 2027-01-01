import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, sign, type KeyObject } from 'crypto'
import type { AutoAllowAsk, SecureAsk, WireAutoAllowRule } from '../../shared/companion-protocol'
import type { AgentDetails } from '../../shared/agent-card'

const MAC = 'ab'.repeat(32)
const h = vi.hoisted(() => ({
  keys: new Map<string, string>(),
  rules: [] as WireAutoAllowRule[],
  folder: '/p/',
  did: [] as unknown[][],
  details: null as AgentDetails | null,
  pull: { ok: true } as { ok: boolean; error?: string },
  moved: { moved: [] as { chatId: string; account: string }[] } as { moved: { chatId: string; account: string }[]; error?: string }
}))
vi.mock('./rpc', () => ({}))
vi.mock('./devices', () => ({ approvalKeyOf: (id: string) => h.keys.get(id) ?? null }))
vi.mock('./identity', () => ({ machineId: () => 'ab'.repeat(32) }))
vi.mock('./conn-log', () => ({ connLog: () => {} }))
vi.mock('../accounts', () => ({ listAccounts: (p: string) => (p === 'claude' ? [{ id: 'a1' }, { id: 'a2' }] : []) }))
vi.mock('../conductor-tools', () => ({
  detailsOf: async () => h.details,
  unmergedOf: () => 12,
  conductorChatOf: (ws: string) => (ws === 'w1' ? 'main1' : null),
  inConductor: (ws: string, c: string) => ws === 'w1' && c === 'c1',
  moveAgentAccount: async (c: string, to: string) => {
    h.did.push(['move', c, to])
    return { ok: true, account: { id: to, name: 'Work' } }
  },
  moveLimitedAgents: async (ws: string, to: string) => {
    h.did.push(['moveAll', ws, to])
    return h.moved
  },
  conductorPullMain: async () => h.pull,
  connectableChats: () => [{ chatId: 'c9', title: 'Old chat' }],
  projectFolder: (ws: string) => h.folder + ws,
  autoAllowRules: () => h.rules.map((r) => ({ ...r })),
  setAutoAllow: async (ws: string, on: boolean, keep: boolean) => {
    h.did.push(['set', ws, on, keep])
    h.rules = h.rules.map((r) => (r.workspaceId === ws ? { ...r, on, keep: on && keep } : r))
  }
}))
import { agentsRpc, forFullPhone, REPORT_BYTES, wireDetails } from './agents-rpc'
import { AUTO_ALLOW_CARD_MS, forgetAutoAllowCards } from './auto-allow-phone'
import { DIRECT_FRAME_MAX, RELAY_FRAME_MAX, sealedLength } from './fit-frame'
import { answerBytes, askDigest } from '../secure-answer'

class Phone {
  priv: KeyObject
  constructor(
    readonly id: string,
    keep = true
  ) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.priv = privateKey
    if (keep)
      h.keys.set(id, (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-65).toString('base64'))
  }
  rule = (params: unknown): ReturnType<typeof agentsRpc> => agentsRpc('agents.autoAllowRule', params, this.id)
  sign(a: AutoAllowAsk | SecureAsk, o: { approve?: boolean; mac?: string } = {}) {
    const digest = askDigest(a)
    const bytes = answerBytes({ machineId: o.mac ?? MAC, deviceId: this.id, id: a.id, digest, approve: o.approve ?? true })
    return { id: a.id, digest, sig: sign('sha256', bytes, this.priv).toString('base64') }
  }
  async ask(keep = false, workspaceId = 'w1'): Promise<AutoAllowAsk> {
    const r = await this.rule({ workspaceId, on: true, keep })
    if (!r?.ok) throw new Error(JSON.stringify(r))
    return (r.result as { ask: AutoAllowAsk }).ask
  }
}
const sets = (): unknown[][] => h.did.filter((d) => d[0] === 'set')

beforeEach(() => {
  vi.useRealTimers()
  h.keys.clear()
  h.did = []
  h.folder = '/p/'
  h.details = null
  h.pull = { ok: true }
  h.moved = { moved: [] }
  h.rules = [
    { workspaceId: 'w1', project: 'storefront', on: false, keep: false },
    { workspaceId: 'w2', project: 'api', on: true, keep: true }
  ]
  forgetAutoAllowCards()
})

describe('Auto-allow from a phone', () => {
  it('turning it on changes nothing until this phone signs the card, then once', async () => {
    const p = new Phone('iphone')
    const ask = await p.ask()
    expect(ask).toMatchObject({ what: 'auto-allow', project: 'storefront' })
    expect(sets()).toEqual([])
    const yes = p.sign(ask)
    expect(await p.rule(yes)).toMatchObject({ ok: true, result: { rules: [{ workspaceId: 'w1', on: true, keep: false }, {}] } })
    expect(sets()).toEqual([['set', 'w1', true, false]])
    // The same signature again: nothing.
    h.rules[0].on = false
    expect(await p.rule(yes)).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(sets()).toHaveLength(1)
  })
  it('keeping it on after a restart is more, so it is signed too', async () => {
    const p = new Phone('iphone')
    h.rules[0].on = true
    const ask = await p.ask(true)
    expect(ask.command).toContain('also after Superagent restarts')
    expect(sets()).toEqual([])
    await p.rule(p.sign(ask))
    expect(sets()).toEqual([['set', 'w1', true, true]])
  })
  it('turning it off, or letting it end with a restart, is free', async () => {
    const p = new Phone('iphone', false)
    expect(await p.rule({ workspaceId: 'w2', on: true, keep: false })).toMatchObject({ ok: true })
    expect(await p.rule({ workspaceId: 'w2', on: false, keep: true })).toMatchObject({ ok: true })
    expect(sets()).toEqual([['set', 'w2', true, false], ['set', 'w2', false, false]])
  })
  it('refuses a phone without a key, another phone, a bad signature, another Mac, and a "no" used as a yes', async () => {
    const none = new Phone('old', false)
    expect(await none.rule({ workspaceId: 'w1', on: true, keep: false })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    const p = new Phone('iphone')
    const thief = new Phone('ipad')
    const ask = await p.ask()
    expect(await thief.rule(thief.sign(ask))).toMatchObject({ ok: false, error: { code: 'gone' } })
    for (const bad of [
      { ...p.sign(ask), sig: thief.sign(ask).sig },
      p.sign(ask, { mac: 'cd'.repeat(32) }),
      p.sign(ask, { approve: false }),
      { ...p.sign(ask), digest: '0'.repeat(64) }
    ]) {
      const again = await p.ask()
      expect(await p.rule({ ...bad, id: again.id })).toMatchObject({ ok: false })
    }
    expect(sets()).toEqual([])
  })
  it('a card whose words were changed does not match, and a wrong answer uses it up', async () => {
    const p = new Phone('iphone')
    const ask = await p.ask()
    const shown = { ...ask, project: 'api' }
    expect(await p.rule(p.sign(shown))).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(await p.rule(p.sign(ask))).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(sets()).toEqual([])
  })
  it('says which folder, signed with the rest, and a folder that changed meanwhile ends it', async () => {
    const p = new Phone('iphone')
    const ask = await p.ask()
    expect(ask.command.startsWith('Folder: /p/w1\n\n')).toBe(true)
    expect(await p.rule(p.sign({ ...ask, command: ask.command.replace('/p/w1', '/p/w2') }))).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    const again = await p.ask()
    h.folder = '/moved/'
    expect(await p.rule(p.sign(again))).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(sets()).toEqual([])
  })
  it('runs out, and an older card goes when a newer one, or an off, takes its place', async () => {
    vi.useFakeTimers()
    const p = new Phone('iphone')
    const late = await p.ask()
    vi.advanceTimersByTime(AUTO_ALLOW_CARD_MS)
    expect(await p.rule(p.sign(late))).toMatchObject({ ok: false, error: { code: 'gone' } })
    const first = await p.ask(true)
    await p.ask(false)
    expect(await p.rule(p.sign(first))).toMatchObject({ ok: false, error: { code: 'gone' } })
    const open = await p.ask()
    await p.rule({ workspaceId: 'w1', on: false, keep: false })
    expect(await p.rule(p.sign(open))).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(sets()).toEqual([['set', 'w1', false, false]])
  })
  it('no phone, no project, a removed Conductor, and extra fields', async () => {
    const p = new Phone('iphone')
    expect(await agentsRpc('agents.autoAllowRule', { workspaceId: 'w1', on: true, keep: false })).toMatchObject({ ok: false })
    expect(await p.rule({ workspaceId: 'nope', on: true, keep: false })).toMatchObject({ ok: false, error: { code: 'not-found' } })
    expect(await p.rule({ workspaceId: 'w1', on: true, keep: false, signed: true })).toMatchObject({ ok: false, error: { code: 'bad-params' } })
    const ask = await p.ask()
    h.rules = []
    expect(await p.rule(p.sign(ask))).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(sets()).toEqual([])
  })
  it('is for the whole app only, never the share sheet', () => {
    for (const m of ['agents.autoAllowRule', 'agents.moveAccount', 'conductor.autoAllow', 'apps.list', 'apps.open', 'apps.state', 'apps.piece', 'apps.save'])
      expect(forFullPhone(m)).toBe(true)
    for (const m of ['activity.facts', 'activity.register']) expect(forFullPhone(m)).toBe(true)
    for (const m of ['chat.send', 'chat.upload', 'device.presence', 'conductor.get']) expect(forFullPhone(m)).toBe(false)
  })
})

describe('what an agent did', () => {
  const base: AgentDetails = { steps: [], background: 0, commits: [] }
  it('gives the report whole, and the count of commits beyond the newest eight', async () => {
    h.details = { ...base, report: { text: 'Done.\n\n- one\n- two', at: 5 }, commits: [{ sha: 'abc', subject: 'Fix', at: 1 }] }
    expect(await agentsRpc('agents.details', { chatId: 'c1' })).toEqual({
      ok: true,
      result: { report: { text: 'Done.\n\n- one\n- two', at: 5 }, steps: [], background: 0, commits: [{ sha: 'abc', subject: 'Fix', at: 1 }], unmerged: 12 }
    })
    h.details = null
    expect(await agentsRpc('agents.details', { chatId: 'x' })).toMatchObject({ ok: false, error: { code: 'not-found' } })
  })
  it('stays under what a frame takes with the worst text there is', () => {
    for (const unit of ['a', '日', '👩‍💻', '\u0001', '"\\\n']) {
      const d = wireDetails(
        {
          ...base,
          report: { text: unit.repeat(1_500_000), at: 1 },
          instruction: { text: unit.repeat(500_000), at: 1 },
          steps: Array.from({ length: 5 }, () => ({ at: 1, tool: 'Bash', text: unit.repeat(100_000) })),
          commits: Array.from({ length: 8 }, () => ({ sha: 'a', subject: unit.repeat(9_000), at: 1 }))
        },
        8
      )
      expect(d.reportCut).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(d.report!.text))).toBeLessThanOrEqual(REPORT_BYTES)
      expect(d.report!.text.isWellFormed?.() ?? true).toBe(true)
      expect(sealedLength(JSON.stringify({ t: 'res', id: 'x'.repeat(40), ok: true, result: d }))).toBeLessThan(RELAY_FRAME_MAX)
      expect(RELAY_FRAME_MAX).toBeLessThan(DIRECT_FRAME_MAX)
    }
  })
})

describe('accounts, main and chats', () => {
  it('moves one agent of this project, or all that are stuck, and only to an account by its id', async () => {
    expect(await agentsRpc('agents.moveAccount', { workspaceId: 'w1', chatId: 'c1', to: 'a2' })).toEqual({ ok: true, result: { moved: [{ chatId: 'c1', account: 'Work' }] } })
    expect(await agentsRpc('agents.moveAccount', { workspaceId: 'w1', chatId: 'other', to: 'a2' })).toMatchObject({ ok: false })
    expect(await agentsRpc('agents.moveAccount', { workspaceId: 'w1', to: 'Work' })).toMatchObject({ ok: false, error: { code: 'not-found' } })
    expect(await agentsRpc('agents.moveAccount', { workspaceId: 'w9', to: 'best' })).toMatchObject({ ok: false })
    expect(await agentsRpc('agents.moveAccount', { workspaceId: 'w1', to: 'best' })).toEqual({ ok: true, result: { moved: [], why: 'No agent here is on a used-up account.' } })
    h.moved = { moved: [], error: 'Every account is out of allowance.' }
    expect(await agentsRpc('agents.moveAccount', { workspaceId: 'w1', to: 'best' })).toEqual({ ok: true, result: { moved: [], why: 'Every account is out of allowance.' } })
    expect(h.did.map((d) => d[0])).toEqual(['move', 'moveAll', 'moveAll'])
  })
  it('says in words why main could not be pulled', async () => {
    expect(await agentsRpc('agents.pullMain', { workspaceId: 'w1' })).toEqual({ ok: true, result: {} })
    h.pull = { ok: false, error: 'main has commits of its own' }
    expect(await agentsRpc('agents.pullMain', { workspaceId: 'w1' })).toEqual({ ok: false, error: { code: 'unavailable', message: 'main has commits of its own' } })
  })
  it('lists the chats a Conductor could take over', async () => {
    expect(await agentsRpc('agents.chats', { workspaceId: 'w1' })).toEqual({ ok: true, result: { chats: [{ chatId: 'c9', title: 'Old chat' }] } })
  })
})
