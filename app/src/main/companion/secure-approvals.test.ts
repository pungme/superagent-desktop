import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, sign, type KeyObject } from 'crypto'
import type { SecureAsk } from '../../shared/companion-protocol'

/** The real gate, the real questions and the real checks; only the store, the windows and the sealing are stand-ins. */
const h = vi.hoisted(() => ({ rows: new Map<string, { approvalKey: Buffer | null }>(), windows: [] as unknown[][] }))
vi.mock('../store', () => ({
  getChatIdBySession: () => undefined,
  getChat: () => ({ title: 'Check the prod keys' }),
  getChatProvider: () => 'claude',
  getWorkspaceName: () => 'ingenia',
  getDb: () => ({
    prepare: (sql: string) => ({
      get: (id: string) => h.rows.get(id),
      run: (key: Buffer, id: string) => {
        if (!sql.startsWith('UPDATE devices SET approvalKey')) throw new Error(sql)
        const r = h.rows.get(id)
        if (r && !r.approvalKey) r.approvalKey = key
      }
    })
  })
}))
vi.mock('../util', () => ({ broadcastToWindows: (...a: unknown[]) => h.windows.push(a) }))
vi.mock('./identity', () => ({
  machineId: () => 'ab'.repeat(32),
  protect: (b: Buffer) => Buffer.from(`sealed:${b.toString('base64')}`),
  unprotect: (b: Buffer) => {
    if (!b.toString().startsWith('sealed:')) throw new Error('not ours')
    return Buffer.from(b.toString().slice(7), 'base64')
  }
}))
vi.mock('./conn-log', () => ({ connLog: () => {} }))
import { hookBus, requestKeyUseApproval, requestLoginApproval, resolveGate, resolveSecureGate } from '../hooks'
import { askSecure, dropSecureAsks, GRANT_MS, QUESTION_MS, setSecureAskMessenger, type Question } from '../secure-ask'
import { answerBytes, askDigest } from '../secure-answer'
import { handleSecureRpc, PHONE_COMMAND_MAX, secureCard, secureCardEnded, setSecureNotices } from './secure-approvals'

const MAC = 'ab'.repeat(32)
class Phone {
  priv: KeyObject
  key: string
  constructor(readonly id: string, enroll = true) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.priv = privateKey
    this.key = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-65).toString('base64')
    if (!h.rows.has(id)) h.rows.set(id, { approvalKey: null })
    if (enroll) expect(this.call('approval.enroll', { key: this.key })).toEqual({ ok: true })
  }
  call(method: string, params: unknown, as = this.id): ReturnType<typeof handleSecureRpc> {
    return handleSecureRpc(as, method, params)
  }
  signed(a: SecureAsk, approve = true): { id: string; approve: boolean; digest: string; sig: string } {
    const digest = askDigest(a)
    const bytes = answerBytes({ machineId: MAC, deviceId: this.id, id: a.id, digest, approve })
    return { id: a.id, approve, digest, sig: sign('sha256', bytes, this.priv).toString('base64') }
  }
  answer = (a: SecureAsk, approve = true): ReturnType<typeof handleSecureRpc> => this.call('approval.secure', this.signed(a, approve))
}

const cards: SecureAsk[] = []
const ends: { requestId: string; outcome: string; by: string }[] = []
const told: string[] = []
const allowed: string[] = []
const enrolled: string[] = []
const onAsk = (a: object): void => {
  const c = secureCard({ ...a, chatId: 'c1' } as never)
  if (c) cards.push(c)
}
const onEnd = (e: { requestId: string; outcome: string; by: string }): void => {
  secureCardEnded(e.requestId)
  ends.push(e)
}
const COMMAND = 'Use the key “made-up prod” in:\n/usr/local/bin/kubectl auth can-i --list\n\nRuns in an empty folder'
let same = true
const question = (mark = 'key h1', command = COMMAND): Question => ({
  chatId: 'c1', workspaceId: 'w1', mark, signed: true,
  open: (signal, life) => requestKeyUseApproval('w1', 'c1', command, { note: 'n', says: 's' }, signal, life),
  about: 'the use of “made-up prod”', thenCall: 'Call run_with_key again.', still: () => same
})
const never = new AbortController().signal
const ask = (q = question(), wait = 150_000, signal = never): ReturnType<typeof askSecure> => askSecure(q, signal, wait)
const last = (): SecureAsk => cards.at(-1)!

beforeEach(() => {
  vi.useFakeTimers()
  h.rows.clear(); h.windows.length = 0; same = true
  for (const l of [cards, ends, told, allowed, enrolled]) l.length = 0
  hookBus.on('approval', onAsk)
  hookBus.on('approval-end', onEnd)
  setSecureAskMessenger(async (_c, t) => told.push(t))
  setSecureNotices({ allowed: (w) => allowed.push(w), enrolled: (d) => enrolled.push(d) })
})
afterEach(async () => {
  dropSecureAsks('c1')
  await vi.advanceTimersByTimeAsync(0)
  hookBus.off('approval', onAsk)
  hookBus.off('approval-end', onEnd)
  vi.useRealTimers()
})

describe('a paired phone answers', () => {
  it('sees the whole command and the key by name, says yes once, and the Mac says so', async () => {
    const phone = new Phone('iphone-1')
    const r = ask()
    expect(last()).toMatchObject({ what: 'key', command: COMMAND, project: 'ingenia', chat: 'Check the prod keys', agent: 'Claude', says: 's' })
    expect(phone.answer(last())).toEqual({ ok: true })
    expect(await r).toBe('once')
    expect(ends).toEqual([{ requestId: last().id, outcome: 'approved', by: 'ios' }])
    expect(allowed).toEqual(['key'])
    expect(h.windows.at(-1)).toEqual(['guardrail:resolved', { requestId: last().id, outcome: 'approved', by: 'ios' }])
  })
  it('no is no, without Face ID', async () => {
    const phone = new Phone('iphone-1')
    const r = ask()
    const plain = { ...phone.signed(last(), false), sig: undefined }
    expect(phone.call('approval.secure', plain)).toEqual({ ok: true })
    expect(await r).toBe('deny')
    expect(allowed).toEqual([])
  })
  it('a saved login: once, never "always", whatever is sent along', async () => {
    const phone = new Phone('iphone-1')
    const r = requestLoginApproval('w1', 'c1', 'Sign in to acme.test (on /login) with “Acme”')
    expect(last()).toMatchObject({ what: 'login', title: 'Wants to sign in to acme.test (on /login) with “Acme”' })
    expect(phone.call('approval.secure', { ...phone.signed(last()), trustRest: true, always: true })).toEqual({ ok: true })
    expect(await r).toBe('once')
  })
})

describe('what is refused, with the question still waiting and nothing allowed', () => {
  const refused = async (tryIt: (a: SecureAsk) => ReturnType<typeof handleSecureRpc>, code = 'unavailable'): Promise<void> => {
    let settled = false
    void ask().then(() => (settled = true))
    expect(tryIt(last())).toMatchObject({ ok: false, error: { code } })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    expect(ends).toEqual([])
    expect(allowed).toEqual([])
  }
  it('a yes with no signature, as an app without Face ID would send it', async () => {
    const p = new Phone('iphone-1')
    await refused((a) => p.call('approval.secure', { id: a.id, approve: true, digest: askDigest(a), faceId: true }))
  })
  it('a phone that never kept a key here', async () => {
    const p = new Phone('iphone-1', false)
    await refused((a) => p.answer(a))
  })
  it('another phone: its own signature on this one’s link, and this one’s on another link', async () => {
    const a1 = new Phone('iphone-1')
    const a2 = new Phone('iphone-2')
    await refused((a) => a1.call('approval.secure', a1.signed(a), 'iphone-2'))
    dropSecureAsks('c1')
    await vi.advanceTimersByTimeAsync(0)
    ends.length = 0
    await refused((a) => a2.call('approval.secure', a2.signed(a), 'iphone-1'))
  })
  it('a phone removed a moment ago', async () => {
    const p = new Phone('iphone-1')
    await refused((a) => (h.rows.delete('iphone-1'), p.answer(a)))
  })
  it('a changed command: signed over what the phone showed, not what waits', async () => {
    const p = new Phone('iphone-1')
    await refused((a) => p.answer({ ...a, command: a.command.replace('can-i', 'delete') }))
  })
  it('the right digest with a signature over a harmless one', async () => {
    const p = new Phone('iphone-1')
    await refused((a) => p.call('approval.secure', { ...p.signed({ ...a, command: 'ls' }), digest: askDigest(a) }))
  })
  it('a signed no turned into a yes', async () => {
    const p = new Phone('iphone-1')
    await refused((a) => p.call('approval.secure', { ...p.signed(a, false), approve: true }))
  })
  it('the old way of answering (an older iPhone app), Face ID said or not', async () => {
    await refused((a) => {
      expect(resolveGate(a.id, true, true, 'ios', true)).toBe(false)
      expect(resolveGate(a.id, false, false, 'ios')).toBe(false)
      return { ok: false, error: { code: 'unavailable', message: '' } }
    })
  })
  it('the gate itself, asked about another command or about something that is no key or login', async () => {
    await refused((a) => {
      expect(resolveSecureGate(a.id, 'another command', true)).toBe(false)
      return { ok: false, error: { code: 'unavailable', message: '' } }
    })
  })
})

describe('once, and in time', () => {
  it('a replayed yes finds nothing, not for the same question asked again either', async () => {
    const p = new Phone('iphone-1')
    const r = ask()
    const first = last()
    const recorded = p.signed(first)
    expect(p.call('approval.secure', recorded)).toEqual({ ok: true })
    expect(await r).toBe('once')
    expect(p.call('approval.secure', recorded)).toMatchObject({ ok: false, error: { code: 'gone' } })
    void ask()
    expect(last().id).not.toBe(first.id)
    expect(p.call('approval.secure', { ...recorded, id: last().id })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(ends).toHaveLength(1)
  })
  it('after the Mac answered', async () => {
    const p = new Phone('iphone-1')
    const r = ask()
    const a = last()
    expect(resolveGate(a.id, false, false, 'desktop')).toBe(true)
    expect(p.answer(a)).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(await r).toBe('deny')
  })
  it('after its time, also when a sleeping Mac’s timer has not fired', async () => {
    const p = new Phone('iphone-1')
    const r = ask()
    const a = last()
    vi.setSystemTime(a.expiresAt)
    expect(p.answer(a)).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(resolveSecureGate(a.id, a.command, true)).toBe(false)
    await vi.advanceTimersByTimeAsync(150_000)
    expect(await r).toBe('waiting')
  })
})

describe('the longer wait', () => {
  it('the call returns, the card stays; a late yes is for that very question, once', async () => {
    const p = new Phone('iphone-1')
    const r = ask()
    await vi.advanceTimersByTimeAsync(150_000)
    expect(await r).toBe('waiting')
    expect(last().expiresAt - Date.now()).toBe(QUESTION_MS - 150_000)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(p.answer(last())).toEqual({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(told.at(-1)).toContain('Call run_with_key again.')
    // Another command does not get it, and asks.
    void ask(question('key h2', 'Use the key “made-up prod” in:\n/bin/other'))
    expect(cards).toHaveLength(2)
    expect(await ask()).toBe('once')
    // Used up.
    void ask()
    expect(cards).toHaveLength(3)
  })
  it('a late yes not used in ten minutes is gone', async () => {
    const p = new Phone('iphone-1')
    void ask()
    await vi.advanceTimersByTimeAsync(150_000)
    p.answer(last())
    await vi.advanceTimersByTimeAsync(GRANT_MS)
    void ask()
    expect(cards).toHaveLength(2)
  })
  it('asking again while it is open joins it; the agent being stopped takes it down', async () => {
    void ask()
    await vi.advanceTimersByTimeAsync(150_000)
    const stop = new AbortController()
    const r = ask(question(), 150_000, stop.signal)
    expect(cards).toHaveLength(1)
    stop.abort()
    expect(await r).toBe('cancelled')
    expect(ends.at(-1)).toMatchObject({ outcome: 'expired' })
  })
  it('expired: shown again from the phone, answered, and the old card stays dead', async () => {
    const p = new Phone('iphone-1')
    void ask()
    const old = last()
    await vi.advanceTimersByTimeAsync(QUESTION_MS)
    expect(ends.at(-1)).toEqual({ requestId: old.id, outcome: 'expired', by: 'desktop', again: true })
    expect(p.answer(old)).toMatchObject({ ok: false, error: { code: 'gone' } })
    // Not for a phone that could not answer it.
    expect(new Phone('iphone-2', false).call('approval.again', { id: old.id })).toMatchObject({ ok: false })
    expect(p.call('approval.again', { id: old.id })).toEqual({ ok: true })
    expect(last().id).not.toBe(old.id)
    expect(p.call('approval.again', { id: old.id })).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(p.answer(last())).toEqual({ ok: true })
    expect(await ask()).toBe('once')
  })
  it('expired and something changed since: not shown again', async () => {
    const p = new Phone('iphone-1')
    void ask()
    await vi.advanceTimersByTimeAsync(QUESTION_MS)
    same = false
    expect(p.call('approval.again', { id: last().id })).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(cards).toHaveLength(1)
  })
  it('one agent cannot bury the person in cards', async () => {
    for (const n of [1, 2, 3]) void ask(question(`key ${n}`))
    expect(await ask(question('key 4'))).toBe('full')
    expect(cards).toHaveLength(3)
  })
})

describe('the phone’s key', () => {
  it('the first after pairing is kept and announced once; another one needs pairing again', () => {
    const p = new Phone('iphone-1')
    expect(p.call('approval.enroll', { key: p.key })).toEqual({ ok: true })
    expect(enrolled).toEqual(['iphone-1'])
    expect(new Phone('iphone-1', false).call('approval.enroll', { key: new Phone('x', false).key })).toMatchObject({ ok: false })
    expect(p.call('approval.enroll', { key: 'AAAA' })).toMatchObject({ ok: false, error: { code: 'bad-params' } })
  })
  it('a key written into the database by hand, or copied from another phone’s row, is no key', async () => {
    const p = new Phone('iphone-1', false)
    const other = new Phone('iphone-2')
    h.rows.get('iphone-1')!.approvalKey = Buffer.from(`approval|iphone-1|${p.key}`)
    void ask()
    expect(p.answer(last())).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    h.rows.get('iphone-1')!.approvalKey = h.rows.get('iphone-2')!.approvalKey
    expect(other.call('approval.secure', other.signed(last()), 'iphone-1')).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(allowed).toEqual([])
  })
  it('a command too long for a phone is the Mac’s alone', () => {
    expect(secureCard({ requestId: 'g', workspaceId: 'w1', toolName: 'mcp__cove-browser__run_with_key', preview: 'x'.repeat(PHONE_COMMAND_MAX + 1), expiresAt: 1, chatId: 'c1' })).toBeNull()
  })
})

describe('a phone that comes later, or never got the card with its chat', () => {
  it('is given the card that waits, to the letter, and can answer it', async () => {
    const r = ask()
    const phone = new Phone('iphone-1')
    const got = phone.call('approval.card', { id: last().id })
    expect(got).toEqual({ ok: true, result: { ask: last() } })
    expect(phone.answer((got as { result: { ask: SecureAsk } }).result.ask)).toEqual({ ok: true })
    expect(await r).toBe('once')
  })
  it('gets it after the call that asked is over, and nothing is answered by asking for it', async () => {
    void ask()
    await vi.advanceTimersByTimeAsync(150_000)
    expect(new Phone('iphone-1').call('approval.card', { id: last().id })).toMatchObject({ ok: true })
    expect(ends).toEqual([])
    expect(allowed).toEqual([])
  })
  it('is told when it was answered, ran out, or never was', async () => {
    const p = new Phone('iphone-1')
    void ask()
    const a = last()
    vi.setSystemTime(a.expiresAt)
    expect(p.call('approval.card', { id: a.id })).toMatchObject({ ok: false, error: { code: 'gone' } })
    resolveGate(a.id, false, false, 'desktop')
    expect(p.call('approval.card', { id: a.id })).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(p.call('approval.card', { id: 'gate-made-up' })).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(p.call('approval.card', {})).toMatchObject({ ok: false, error: { code: 'bad-params' } })
  })
  it('is told that a command too long for a phone waits on the Mac', () => {
    const p = new Phone('iphone-1')
    const ids: string[] = []
    const note = (a: { requestId: string }): void => void ids.push(a.requestId)
    hookBus.on('approval', note)
    void ask(question('key long', `${COMMAND}\n${'x'.repeat(PHONE_COMMAND_MAX)}`))
    hookBus.off('approval', note)
    expect(cards).toEqual([])
    expect(p.call('approval.card', { id: ids[0] })).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('too long') } })
    expect(p.call('approval.secure', { id: ids[0], approve: true, digest: 'a'.repeat(64) })).toMatchObject({ ok: false, error: { code: 'gone' } })
  })
})
