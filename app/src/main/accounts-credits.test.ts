/**
 * Extra usage (credits) and API-key accounts (2026-12-18, the person: "the app should be able to
 * use the model when in using credit and also should support api key"). A chat on admin@ at 100%
 * of its week, with extra usage on, was held ("Every account is out of allowance…") without being
 * tried.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.COVE_USER_DATA },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^enc:/, '')
  }
}))
vi.mock('./util', () => ({ broadcastToWindows: () => {} }))
vi.mock('./claude-cli', () => ({
  findClaude: () => 'claude',
  findCodex: () => 'codex',
  agentEnv: (_b: string, env = process.env) => env
}))
vi.mock('./agent-signin', () => ({ signInAgent: vi.fn() }))

import {
  _resetAccountsForTests,
  accountEnv,
  accountForChat,
  keyAuthFor,
  pickChatAccount,
  addClaudeToken,
  limitFromEvent,
  listAccounts,
  markLimited,
  recordUsage,
  withAccountEnv
} from './accounts'
import { usageFromClaudeApi, usageFromClaudeEvent, usageFromClaudeHeaders } from './usage'
import { exhaustedUntil } from '../shared/account-limits'

const TOKEN = 'sk-ant-oat01-' + 'a'.repeat(40)
const KEY = 'sk-ant-api03-' + 'b'.repeat(60)
const realHome = process.env.HOME
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cove-credits-'))
  process.env.COVE_USER_DATA = dir
  process.env.HOME = join(dir, 'home')
  mkdirSync(process.env.HOME, { recursive: true })
  _resetAccountsForTests()
})
afterEach(() => {
  process.env.HOME = realHome
  rmSync(dir, { recursive: true, force: true })
})

const weekEnd = Date.now() + 86_400_000
const full = { label: 'Weekly', percent: 100, resetsAt: weekEnd }

describe('extra usage (credits)', () => {
  it('reads it from a rate_limit_event, the headers and /api/oauth/usage', () => {
    const ev = (info: Record<string, unknown>): ReturnType<typeof usageFromClaudeEvent> =>
      usageFromClaudeEvent({ type: 'rate_limit_event', rate_limit_info: info })
    // The real line when credits ran out.
    expect(
      ev({
        status: 'rejected',
        rateLimitType: 'seven_day',
        overageStatus: 'rejected',
        overageDisabledReason: 'out_of_credits',
        isUsingOverage: false
      })?.credits
    ).toBe(false)
    expect(ev({ status: 'allowed', isUsingOverage: true })?.credits).toBe(true)
    expect(ev({ status: 'allowed', overageStatus: 'allowed_warning' })?.credits).toBe(true)
    expect(ev({ status: 'allowed' })).toBeNull()
    const h = (o: Record<string, string>) => (n: string) => o[n] ?? null
    expect(
      usageFromClaudeHeaders(h({ 'anthropic-ratelimit-unified-overage-status': 'allowed' }))?.credits
    ).toBe(true)
    expect(usageFromClaudeApi({ extra_usage: { is_enabled: true, utilization: 12 } })?.credits).toBe(
      true
    )
    expect(
      usageFromClaudeApi({ extra_usage: { is_enabled: true, utilization: 100 } })?.credits
    ).toBe(false)
    expect(usageFromClaudeApi({ extra_usage: { is_enabled: false } })?.credits).toBe(false)
  })

  it('a rejection that extra usage carries on is not a limit', () => {
    expect(
      limitFromEvent({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', isUsingOverage: true }
      })
    ).toBeNull()
    expect(
      limitFromEvent({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'rejected',
          rateLimitType: 'seven_day',
          overageStatus: 'rejected',
          overageDisabledReason: 'out_of_credits',
          isUsingOverage: false
        }
      })
    ).not.toBeNull()
  })

  it('a full window with credits on does not make the account out', () => {
    expect(exhaustedUntil({ windows: [full], at: Date.now() })).toBe(weekEnd)
    expect(exhaustedUntil({ windows: [full], at: Date.now(), credits: true })).toBeNull()
    const a = addClaudeToken('admin@', TOKEN)
    recordUsage(a.id, { windows: [full], at: Date.now() })
    expect(listAccounts('claude').find((x) => x.id === a.id)?.limitedUntil).toBe(weekEnd)
    // Credits turned on: a mark set while they were off goes too.
    markLimited(a.id, weekEnd)
    recordUsage(a.id, { windows: [], at: Date.now(), credits: true })
    const now = listAccounts('claude').find((x) => x.id === a.id)!
    expect(now.limitedUntil).toBeNull()
    // Kept by a later report that says nothing about credits.
    recordUsage(a.id, { windows: [full], at: Date.now() })
    expect(listAccounts('claude').find((x) => x.id === a.id)?.usage?.credits).toBe(true)
    expect(listAccounts('claude').find((x) => x.id === a.id)?.limitedUntil).toBeNull()
    // Used up: out again.
    recordUsage(a.id, { windows: [full], at: Date.now(), credits: false })
    expect(listAccounts('claude').find((x) => x.id === a.id)?.limitedUntil).toBe(weekEnd)
  })
})

describe('API-key accounts', () => {
  it('an Anthropic API key is added as its own kind and runs on ANTHROPIC_API_KEY', () => {
    const a = addClaudeToken('', KEY)
    expect(a.kind).toBe('apikey')
    expect(a.name).toBe('API key')
    expect(a.detail).toMatch(/^API key/)
    expect(accountEnv(a.id)).toEqual({ ANTHROPIC_API_KEY: KEY })
    const env = withAccountEnv(
      { CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_AUTH_TOKEN: 'y', PATH: '/bin' },
      accountEnv(a.id)
    )
    expect(env.ANTHROPIC_API_KEY).toBe(KEY)
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.PATH).toBe('/bin')
  })

  it('a setup-token stays a token; anything else is refused', () => {
    expect(addClaudeToken('t', TOKEN).kind).toBe('token')
    expect(() => addClaudeToken('x', 'sk-ant-nope')).toThrow(/API key/)
  })
  it('takes newer key kinds (sk-ant-usr-…) and runs a bearer key on ANTHROPIC_AUTH_TOKEN', async () => {
    const usr = 'sk-ant-usr-' + 'c'.repeat(60)
    const answers = (x: number, b: number) => async (h: Record<string, string>) => ({
      status: h['x-api-key'] ? x : b,
      text: '{"error":{"message":"invalid x-api-key"}}'
    })
    expect(await keyAuthFor(usr, answers(200, 401))).toBe('x-api-key')
    expect(await keyAuthFor(usr, answers(401, 200))).toBe('bearer')
    await expect(keyAuthFor(usr, answers(401, 401))).rejects.toThrow(/invalid x-api-key/)
    const a = addClaudeToken('songpush', usr, 'bearer')
    expect(a.kind).toBe('apikey')
    expect(accountEnv(a.id)).toEqual({ ANTHROPIC_AUTH_TOKEN: usr })
    const env = withAccountEnv({ ANTHROPIC_API_KEY: 'old', CLAUDE_CODE_OAUTH_TOKEN: 'x' }, accountEnv(a.id))
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })
})

describe('a pick by hand', () => {
  it('stays on a full account even when another has room on credits', () => {
    const admin = addClaudeToken('admin@', TOKEN)
    const spare = addClaudeToken('spare', TOKEN)
    recordUsage(admin.id, { windows: [full], at: Date.now() })
    recordUsage(spare.id, { windows: [full], at: Date.now(), credits: true })
    expect(accountForChat('claude', 'chat-1').id).not.toBe(admin.id)
    pickChatAccount('chat-1', admin.id)
    expect(accountForChat('claude', 'chat-1').id).toBe(admin.id)
  })
})
