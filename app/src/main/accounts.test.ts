import { usageFromCodex } from './usage'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  lstatSync,
  readFileSync,
  existsSync
} from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const h = vi.hoisted(() => ({ broadcasts: [] as { ch: string; p: unknown }[] }))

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
vi.mock('./util', () => ({
  broadcastToWindows: (ch: string, p: unknown) => h.broadcasts.push({ ch, p })
}))
vi.mock('./claude-cli', () => ({
  findClaude: () => 'claude',
  findCodex: () => 'codex',
  agentEnv: (_b: string, env = process.env) => env
}))
vi.mock('./agent-signin', () => ({ signInAgent: vi.fn() }))

import {
  accessRefusalFrom,
  _resetAccountsForTests,
  _setKeychainForTests,
  accessTokenFrom,
  accountEnv,
  accountForChat,
  addClaudeLogin,
  addClaudeToken,
  claudeConfigToken,
  claudeCredentialService,
  CLAUDE_NOT_SHARED,
  linkClaudeConfigDir,
  setDefaultAccount,
  accountOrder,
  setAccountOrder,
  syncClaudeGlobalConfig,
  withAccountEnv,
  authFailureFrom,
  authFailureFromEvent,
  DEFAULT_LIMIT_MS,
  epochMs,
  limitFromCodexRateLimits,
  LimitGate,
  limitFromEvent,
  CURRENT_MODEL,
  limitMode,
  linkCodexHome,
  listAccounts,
  LOGIN_ID,
  markAuth,
  markLimited,
  markModelLimited,
  modelLimitedUntil,
  agyPoolLimitedUntil,
  isContextOverflowError,
  pinChatAccount,
  pickChatAccount,
  accountSets,
  removeAccount,
  reorderAccounts,
  recordUsage,
  reportLimit,
  setLimitMode,
  setPriority,
  priorityList,
  clearLimit,
  switchBackFor,
  setFollowProbe,
  _setLoginForTests
} from './accounts'

let dir: string
const TOKEN = 'sk-ant-oat01-' + 'a'.repeat(40)
const realHome = process.env.HOME
/** The Keychain as the tests see it: service → stored text, and what was removed. */
const kc = { items: new Map<string, string>(), removed: [] as string[] }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cove-accounts-'))
  process.env.COVE_USER_DATA = dir
  // Never the user's own ~/.claude or ~/.claude.json: os.homedir() reads HOME.
  process.env.HOME = join(dir, 'home')
  mkdirSync(process.env.HOME, { recursive: true })
  h.broadcasts.length = 0
  kc.items.clear()
  kc.removed.length = 0
  _setKeychainForTests({
    read: async (service) => kc.items.get(service) ?? '',
    remove: async (service) => {
      kc.removed.push(service)
      kc.items.delete(service)
    }
  })
  _resetAccountsForTests()
})
afterEach(() => {
  process.env.HOME = realHome
  _setKeychainForTests(null)
  rmSync(dir, { recursive: true, force: true })
})

describe('what the CLIs say when an account runs dry', () => {
  it('"switch to another model" is the running model out, not the account', () => {
    const synthetic = {
      type: 'assistant',
      message: {
        model: '<synthetic>',
        content: [{ text: "You're out of usage credits. Switch to another model to continue." }]
      }
    }
    expect(limitFromEvent(synthetic)).toEqual({ until: null, model: CURRENT_MODEL })
    // Without that sentence it is still the account.
    expect(
      limitFromEvent({ type: 'result', is_error: true, result: "You've hit your usage limit" })
    ).toEqual({ until: null })
  })

  it.each(['5-hour', 'weekly', '7-day'])('switches accounts after a %s limit', (window) => {
    const spare = addClaudeToken('Spare', TOKEN)
    const text = `You've hit your ${window} limit · resets 12:40pm (Europe/Berlin)`
    const gate = new LimitGate()
    const synthetic = {
      type: 'assistant',
      message: { model: '<synthetic>', content: [{ text }] }
    }
    const result = { type: 'result', is_error: true, result: text }
    // The reset time and the window are read off the words.
    const said = limitFromEvent(synthetic)!
    expect(said.window).toBe(`${window} limit`)
    expect(
      new Date(said.until!).toLocaleTimeString('en-GB', {
        timeZone: 'Europe/Berlin',
        hour: '2-digit',
        minute: '2-digit'
      })
    ).toBe('12:40')
    expect(said.until!).toBeGreaterThan(Date.now())
    expect(limitFromEvent(result)).toEqual(said)
    gate.hold(limitFromEvent(synthetic)!)
    gate.hold(limitFromEvent(result)!)
    const limit = gate.result(result)!
    const notice = reportLimit('c1', 'claude', LOGIN_ID.claude, limit.until)
    expect(notice.switchedTo?.id).toBe(spare.id)
    expect(accountForChat('claude', 'c1').id).toBe(spare.id)
    // Ordinary assistant prose must never trigger an account switch.
    expect(
      limitFromEvent({
        ...synthetic,
        message: { ...synthetic.message, model: 'claude-opus-5-5' }
      })
    ).toBeNull()
  })

  describe('a limit said as an ordinary reply', () => {
    const text = "You've hit your 5-hour limit · resets 7:10pm (Europe/Berlin)"
    const synthetic = {
      type: 'assistant',
      message: { model: '<synthetic>', content: [{ text }] }
    }
    const ok = { type: 'result', is_error: false, result: text }

    it('acts when the turn ends on it as a success', () => {
      const gate = new LimitGate()
      gate.hold(limitFromEvent(synthetic)!)
      gate.limitSaid()
      expect(gate.result(ok)).toEqual(limitFromEvent(synthetic))
    })

    it('does not act when the agent went on after it', () => {
      const gate = new LimitGate()
      gate.hold(limitFromEvent(synthetic)!)
      gate.limitSaid()
      gate.said()
      expect(gate.result(ok)).toBeNull()
    })

    it('does not count what was said before it', () => {
      const gate = new LimitGate()
      gate.said() // "I'm deploying to prod now", a tool call
      gate.hold(limitFromEvent(synthetic)!)
      gate.limitSaid()
      expect(gate.result(ok)).toMatchObject({ window: '5-hour limit' })
    })

    it('a model that fell back is not an account out', () => {
      const gate = new LimitGate()
      gate.hold(limitFromEvent(synthetic)!)
      gate.limitSaid()
      gate.fellBack()
      expect(gate.result(ok)).toBeNull()
    })

    it('a success with no limit text is still nothing', () => {
      const gate = new LimitGate()
      gate.said()
      expect(gate.result(ok)).toBeNull()
    })

    it('the old way still works: a failed result acts', () => {
      const gate = new LimitGate()
      gate.hold({ until: 5 })
      expect(gate.result({ type: 'result', is_error: true })).toEqual({ until: 5 })
    })

    it('is spent by the result: the next turn starts clean', () => {
      const gate = new LimitGate()
      gate.hold(limitFromEvent(synthetic)!)
      gate.limitSaid()
      expect(gate.result(ok)).not.toBeNull()
      expect(gate.result(ok)).toBeNull()
    })
  })

  it("reads Antigravity's quota message, with the reset it names", () => {
    const now = Date.now()
    const out = limitFromEvent({
      type: 'result',
      is_error: true,
      result:
        'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 141h17m16s.'
    })!
    expect(out).not.toBeNull()
    const expected = now + (141 * 3600 + 17 * 60 + 16) * 1000
    expect(Math.abs(out.until! - expected)).toBeLessThan(5000)
    // The same, as the Gemini API words it.
    expect(
      limitFromEvent({
        type: 'result',
        is_error: true,
        result: 'RESOURCE_EXHAUSTED (code 429): quota exceeded'
      })
    ).toEqual({ until: null })
    // A rate limit that clears in seconds is not the account running out.
    expect(
      limitFromEvent({
        type: 'result',
        is_error: true,
        result: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 45s.'
      })
    ).toBeNull()
  })

  it("reads Claude's rate_limit_event, reset time in epoch seconds", () => {
    expect(
      limitFromEvent({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_000, rateLimitType: 'five_hour' }
      })
    ).toEqual({ until: 1_800_000_000_000, window: '5-hour limit' })
    expect(
      limitFromEvent({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' } })
    ).toBeNull()
  })

  it('reads the reason off a failed result, from either CLI', () => {
    expect(
      limitFromEvent({
        type: 'result',
        is_error: true,
        result: "You've hit your limit · resets 3pm"
      })?.until
    ).toBeGreaterThan(Date.now())
    expect(
      limitFromEvent({
        type: 'result',
        is_error: true,
        result: 'usage limit reached for this plan'
      })
    ).toEqual({ until: null })
    expect(
      limitFromEvent({ type: 'result', is_error: true, result: 'stream disconnected' })
    ).toBeNull()
    expect(limitFromEvent({ type: 'result', is_error: false })).toBeNull()
  })

  it("reads Codex's account/rateLimits/updated", () => {
    expect(
      limitFromCodexRateLimits({
        rateLimits: {
          primary: { usedPercent: 100, resetsAt: 1_800_000_000 },
          secondary: { usedPercent: 40 }
        }
      })
    ).toEqual({ until: 1_800_000_000_000 })
    expect(limitFromCodexRateLimits({ rateLimits: { primary: { usedPercent: 99 } } })).toBeNull()
    expect(limitFromCodexRateLimits({})).toBeNull()
  })

  it('tells refused credentials apart from an exhausted account', () => {
    expect(authFailureFrom('Invalid API key · Please run /login')).toMatch(/Invalid API key/)
    expect(authFailureFrom('OAuth token expired. Sign in again.')).toMatch(/OAuth token expired/)
    expect(authFailureFrom("You've hit your limit")).toBeNull()
    expect(
      authFailureFromEvent({
        type: 'result',
        is_error: true,
        result: 'authentication_error: bad token'
      })
    ).toMatch(/authentication_error/)
    expect(authFailureFromEvent({ type: 'assistant' })).toBeNull()
  })

  it('takes seconds or milliseconds since the epoch', () => {
    expect(epochMs(1_800_000_000)).toBe(1_800_000_000_000)
    expect(epochMs(1_800_000_000_000)).toBe(1_800_000_000_000)
    expect(epochMs('soon')).toBeNull()
  })
})

describe('accounts', () => {
  it("starts with the CLI's own login and nothing else", () => {
    expect(listAccounts('claude').map((a) => a.id)).toEqual([LOGIN_ID.claude])
    expect(accountForChat('claude', 'c1').id).toBe(LOGIN_ID.claude)
    expect(accountEnv(LOGIN_ID.claude)).toEqual({})
  })

  it('keeps a Claude token encrypted and hands it to the CLI as its env', () => {
    const acct = addClaudeToken('Work', ` ${TOKEN} `)
    expect(acct.kind).toBe('token')
    expect(acct.detail).toMatch(/^Token · added/)
    const onDisk = readFileSync(join(dir, 'accounts.json'), 'utf8')
    expect(onDisk).not.toContain(TOKEN)
    expect(accountEnv(acct.id)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN })
    expect(() => addClaudeToken('Bad', 'sk-ant-api03-nope')).toThrow(/setup-token/)
  })

  // 2026-12-18 "ive already added api key but its not there": a key added in Settings
  // never reached the Account menu of a chat already open, which keeps its own list.
  it('tells every open chat when a key is added or removed', () => {
    h.broadcasts.length = 0
    const key = addClaudeToken('claude api (songpush)', 'sk-ant-api03-' + 'k'.repeat(40))
    expect(key.kind).toBe('apikey')
    expect(h.broadcasts.map((b) => b.ch)).toEqual(['accounts:changed'])
    expect(listAccounts('claude').map((a) => a.id)).toContain(key.id)
    h.broadcasts.length = 0
    removeAccount(key.id)
    expect(h.broadcasts.map((b) => b.ch)).toEqual(['accounts:changed'])
  })

  it('a chat runs on its own pick until that one is out, then the next with allowance', () => {
    const work = addClaudeToken('Work', TOKEN)
    pickChatAccount('c1', work.id)
    expect(accountForChat('claude', 'c1').id).toBe(work.id)
    markLimited(work.id, Date.now() + 60_000)
    expect(accountForChat('claude', 'c1').id).toBe(LOGIN_ID.claude)
    // Every account out: stay put rather than pretend.
    markLimited(LOGIN_ID.claude, Date.now() + 60_000)
    expect(accountForChat('claude', 'c1').id).toBe(work.id)
    // A limit that has passed is forgotten.
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 61_000)
    expect(listAccounts('claude').find((a) => a.id === work.id)?.limitedUntil).toBeNull()
    vi.useRealTimers()
  })

  describe('the order', () => {
    // 2026-11-25: chats moved down the list by limits stayed on the last account
    // (campaigns@) long after the ones above had allowance again.
    it('a chat a limit moved goes back up the order once the account above is free', () => {
      const admin = addClaudeToken('admin', TOKEN)
      const campaigns = addClaudeToken('campaigns', TOKEN)
      // Moved to the bottom of the list, and nothing recorded why (an older file).
      pinChatAccount('c1', campaigns.id)
      expect(accountForChat('claude', 'c1').id).toBe(LOGIN_ID.claude)
      // The top one out: the next in the order, not wherever it was pinned.
      markLimited(LOGIN_ID.claude, Date.now() + 60_000)
      expect(accountForChat('claude', 'c1').id).toBe(admin.id)
    })

    it('follows the order the user set, not the order accounts were added', () => {
      const a = addClaudeToken('A', TOKEN)
      const b = addClaudeToken('B', TOKEN)
      setPriority([b.id, LOGIN_ID.claude, a.id])
      expect(accountForChat('claude', 'new-chat').id).toBe(b.id)
      markLimited(b.id, Date.now() + 60_000)
      expect(accountForChat('claude', 'new-chat').id).toBe(LOGIN_ID.claude)
    })

    it('keeps a pick made by hand, even below a free account', () => {
      const work = addClaudeToken('Work', TOKEN)
      pickChatAccount('c1', work.id)
      expect(accountForChat('claude', 'c1').id).toBe(work.id)
      // An automatic move ends the pick: the order rules again.
      pinChatAccount('c1', work.id)
      expect(accountForChat('claude', 'c1').id).toBe(LOGIN_ID.claude)
    })

    it('skips an account whose sign-in was refused', () => {
      const work = addClaudeToken('Work', TOKEN)
      markAuth(LOGIN_ID.claude, 'Invalid API key')
      expect(accountForChat('claude', 'c1').id).toBe(work.id)
    })

    it('counts every pick, away and back too, also over a restart', () => {
      const work = addClaudeToken('Work', TOKEN)
      pickChatAccount('c1', work.id)
      const before = accountSets('c1')
      pickChatAccount('c1', LOGIN_ID.claude)
      pickChatAccount('c1', work.id)
      pickChatAccount('c1', work.id)
      _resetAccountsForTests()
      expect(accountSets('c1')).toBe(before + 3)
      expect(accountSets('c2')).toBe(0)
    })

    it('a pick survives a restart', () => {
      const work = addClaudeToken('Work', TOKEN)
      pickChatAccount('c1', work.id)
      _resetAccountsForTests()
      expect(accountForChat('claude', 'c1').id).toBe(work.id)
    })
  })

  it('assumes the usual window when the CLI gave no reset time', () => {
    const before = Date.now()
    const at = markLimited(LOGIN_ID.claude, null)
    expect(at).toBeGreaterThanOrEqual(before + DEFAULT_LIMIT_MS)
  })

  it('never asks: even a user who once chose Ask is moved, and a chat pinned by hand too (2026-11-30)', () => {
    const work = addClaudeToken('Work', TOKEN)
    setLimitMode('ask')
    expect(limitMode()).toBe('auto')
    pickChatAccount('c1', LOGIN_ID.claude)
    const notice = reportLimit('c1', 'claude', LOGIN_ID.claude, null, '5-hour limit', 'brief', {
      again: { text: 'brief', images: [] },
      resumable: true
    })
    expect(notice.switchedTo).toEqual({ id: work.id, name: 'Work' })
    expect(notice.pinned).toBe(true)
    // The same conversation resumes: a short carry-on, not the brief again.
    expect(notice.carryOn?.quiet).toBe(true)
    expect(notice.carryOn?.text).not.toContain('brief')
    expect(accountForChat('claude', 'c1').id).toBe(work.id)
    // The other one runs out too: no way back to the first (it is out), so no loop.
    const second = reportLimit('c1', 'claude', work.id, null)
    expect(second.switchedTo).toBeNull()
    expect(second.resumeAt).toBeTruthy()
  })

  it('Conductor workers follow the same rule: default, then not-limited, pinned across a restart', () => {
    const work = addClaudeToken('Work', TOKEN)
    setDefaultAccount('claude', work.id)
    // Fresh worker chats (never started) take the default.
    expect(accountForChat('claude', 'w1').id).toBe(work.id)
    expect(accountForChat('claude', 'w2').id).toBe(work.id)
    // w1 runs dry: it moves, w2's account is out too so a worker spawned now avoids it.
    const notice = reportLimit('w1', 'claude', work.id, Date.now() + 3_600_000)
    expect(notice.switchedTo?.id).toBe(LOGIN_ID.claude)
    expect(accountForChat('claude', 'w1').id).toBe(LOGIN_ID.claude)
    expect(accountForChat('claude', 'w3').id).toBe(LOGIN_ID.claude)
    // A restart keeps where the worker was moved to.
    _resetAccountsForTests()
    expect(accountForChat('claude', 'w1').id).toBe(LOGIN_ID.claude)
    expect(accountEnv(accountForChat('claude', 'w1').id)).toEqual({})
  })

  it('is always automatic, whatever a file or an old window says', () => {
    expect(limitMode()).toBe('auto')
    writeFileSync(
      join(dir, 'accounts.json'),
      JSON.stringify({ accounts: [], mode: 'ask', modeChosen: true })
    )
    _resetAccountsForTests()
    expect(limitMode()).toBe('auto')
    setLimitMode('ask')
    _resetAccountsForTests()
    expect(limitMode()).toBe('auto')
  })

  it('in auto mode it moves the chat and says which account it is on now', () => {
    const work = addClaudeToken('Work', TOKEN)
    setLimitMode('auto')
    const notice = reportLimit('c1', 'claude', LOGIN_ID.claude, 1_800_000_000_000)
    expect(notice.switchedTo).toEqual({ id: work.id, name: 'Work' })
    expect(notice.until).toBe(1_800_000_000_000)
    // Nothing to move to: the notice says so.
    const alone = reportLimit('c2', 'codex', LOGIN_ID.codex, null)
    expect(alone.switchedTo).toBeNull()
    expect(alone.alternatives).toEqual([])
  })

  it('with an order across agents, it moves to the next in it, whichever agent', () => {
    const work = addClaudeToken('Work', TOKEN)
    setLimitMode('auto')
    _setLoginForTests('codex', { detail: 'ChatGPT', signedIn: true })
    // Claude's own login, then Codex, then Claude Work.
    setPriority([LOGIN_ID.claude, LOGIN_ID.codex, work.id])
    expect(
      priorityList()
        .map((a) => a.id)
        .slice(0, 3)
    ).toEqual([LOGIN_ID.claude, LOGIN_ID.codex, work.id])
    const n = reportLimit('c1', 'claude', LOGIN_ID.claude, null)
    expect(n.switchedTo).toBeNull()
    expect(n.switchedToAgent).toBe('codex')
    expect(n.switchedToAccount?.id).toBe(LOGIN_ID.codex)
    expect(accountForChat('codex', 'c1').id).toBe(LOGIN_ID.codex)
    // Codex out too: back to the next Claude account in the order.
    const n2 = reportLimit('c1', 'codex', LOGIN_ID.codex, null)
    expect(n2.switchedToAgent).toBe('claude')
    expect(n2.switchedToAccount?.id).toBe(work.id)
  })

  it('goes back to the account it ran out on once that one has allowance again', () => {
    const work = addClaudeToken('Work', TOKEN)
    setLimitMode('auto')
    _setLoginForTests('claude', { detail: 'Max', signedIn: true })
    const n = reportLimit('c1', 'claude', LOGIN_ID.claude, Date.now() + 3_600_000)
    expect(n.switchedTo?.id).toBe(work.id)
    // Still out: it stays on Work.
    expect(switchBackFor('c1')).toBeNull()
    expect(accountForChat('claude', 'c1', { switchBack: true }).id).toBe(work.id)
    // The reset passes: the next start is on the login again.
    clearLimit(LOGIN_ID.claude)
    expect(switchBackFor('c1')?.id).toBe(LOGIN_ID.claude)
    expect(accountForChat('claude', 'c1', { switchBack: true }).id).toBe(LOGIN_ID.claude)
    // Back on top: nothing more to do.
    expect(switchBackFor('c1')).toBeNull()
  })

  it('leaves a chat the user moved by hand where they put it', () => {
    const work = addClaudeToken('Work', TOKEN)
    const other = addClaudeToken('Other', TOKEN)
    setLimitMode('auto')
    _setLoginForTests('claude', { detail: 'Max', signedIn: true })
    reportLimit('c1', 'claude', LOGIN_ID.claude, Date.now() + 3_600_000)
    pickChatAccount('c1', other.id)
    clearLimit(LOGIN_ID.claude)
    expect(switchBackFor('c1')).toBeNull()
    expect(accountForChat('claude', 'c1', { switchBack: true }).id).toBe(other.id)
    expect(work.id).toBeTruthy()
  })

  it('a chat moved to another agent goes back to the first once it is free', () => {
    const work = addClaudeToken('Work', TOKEN)
    setLimitMode('auto')
    _setLoginForTests('claude', { detail: 'Max', signedIn: true })
    _setLoginForTests('codex', { detail: 'ChatGPT', signedIn: true })
    setPriority([LOGIN_ID.claude, LOGIN_ID.codex, work.id])
    const n = reportLimit('c1', 'claude', LOGIN_ID.claude, Date.now() + 3_600_000)
    expect(n.switchedToAgent).toBe('codex')
    expect(switchBackFor('c1')).toBeNull()
    clearLimit(LOGIN_ID.claude)
    const back = switchBackFor('c1')
    expect(back?.id).toBe(LOGIN_ID.claude)
    expect(back?.provider).toBe('claude')
    // A Codex start does not take a Claude account; the window moves the agent.
    expect(accountForChat('codex', 'c1', { switchBack: true }).id).toBe(LOGIN_ID.codex)
  })

  it('reordering one agent keeps its places in the order across agents', () => {
    const work = addClaudeToken('Work', TOKEN)
    setPriority([LOGIN_ID.claude, LOGIN_ID.codex, work.id])
    reorderAccounts('claude', [work.id, LOGIN_ID.claude])
    expect(
      priorityList()
        .map((a) => a.id)
        .slice(0, 3)
    ).toEqual([work.id, LOGIN_ID.codex, LOGIN_ID.claude])
    // Cleared: each agent in turn again, Claude's accounts first.
    setPriority([])
    expect(priorityList()[0].provider).toBe('claude')
  })

  it('remembers refused credentials until a session starts on the account again', () => {
    markAuth(LOGIN_ID.claude, 'OAuth token expired')
    expect(listAccounts('claude')[0].needsAuth).toBe('OAuth token expired')
    expect(h.broadcasts.map((b) => b.ch)).toEqual(['accounts:changed'])
    markAuth(LOGIN_ID.claude, null)
    expect(listAccounts('claude')[0].needsAuth).toBeNull()
  })

  it('a Codex home shares everything with ~/.codex but the login', () => {
    const source = join(dir, 'dot-codex')
    mkdirSync(join(source, 'sessions'), { recursive: true })
    writeFileSync(join(source, 'config.toml'), 'model = "x"\n')
    writeFileSync(join(source, 'auth.json'), '{"secret":true}')
    const home = join(dir, 'home-b')
    linkCodexHome(home, source)
    expect(lstatSync(join(home, 'config.toml')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(home, 'sessions')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(home, 'auth.json'))).toBe(false)
    // Repeatable, and picks up what ~/.codex gained since.
    writeFileSync(join(source, 'skills'), '')
    linkCodexHome(home, source)
    expect(lstatSync(join(home, 'skills')).isSymbolicLink()).toBe(true)
  })

  it('removing an account forgets its pins and limits too', () => {
    const work = addClaudeToken('Work', TOKEN)
    pinChatAccount('c1', work.id)
    markLimited(work.id, Date.now() + 60_000)
    removeAccount(work.id)
    _resetAccountsForTests()
    expect(listAccounts('claude').map((a) => a.id)).toEqual([LOGIN_ID.claude])
    expect(accountForChat('claude', 'c1').id).toBe(LOGIN_ID.claude)
  })
})

describe('a reported limit waits for the turn to say whether it mattered', () => {
  it('a failed turn means the account is out', () => {
    const gate = new LimitGate()
    gate.hold({ until: 1_800_000_000_000 })
    gate.hold({ until: null }) // the result's own text, with no time
    expect(gate.result({ type: 'result', is_error: true })).toEqual({ until: 1_800_000_000_000 })
    // Spent: the next turn starts clean.
    expect(gate.result({ type: 'result', is_error: true })).toBeNull()
  })

  it('a fallback model carrying the turn on means it is not', () => {
    const gate = new LimitGate()
    gate.hold({ until: 1_800_000_000_000 })
    gate.fellBack()
    expect(gate.result({ type: 'result', is_error: false })).toBeNull()
  })

  it('nor is a turn that simply finished', () => {
    const gate = new LimitGate()
    gate.hold({ until: null })
    expect(gate.result({ type: 'result', is_error: false })).toBeNull()
    expect(gate.result({ type: 'result', is_error: true })).toBeNull()
  })
})

describe('one model out, not the account', () => {
  it("reads which model from the CLI's words and its limit type", () => {
    const words =
      "You've reached your Fable limit. Switch to another model, or manage usage credits at claude.ai/settings/usage to continue."
    expect(limitFromEvent({ type: 'result', is_error: true, result: words })).toEqual({
      until: null,
      model: 'fable'
    })
    expect(
      limitFromEvent({
        type: 'assistant',
        message: { model: '<synthetic>', content: [{ type: 'text', text: words }] }
      })
    ).toEqual({ until: null, model: 'fable' })
    // A real reply that happens to say the words is not a limit.
    expect(
      limitFromEvent({
        type: 'assistant',
        message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: words }] }
      })
    ).toBeNull()
    expect(
      limitFromEvent({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'rejected',
          resetsAt: 1_800_000_000,
          rateLimitType: 'seven_day_opus'
        }
      })
    ).toEqual({ until: 1_800_000_000_000, model: 'opus' })
  })

  it('keeps the reset time and the model, whichever arrives first', () => {
    const gate = new LimitGate()
    gate.hold({ until: 1_800_000_000_000 })
    gate.hold({ until: null, model: 'fable' })
    expect(gate.result({ type: 'result', is_error: true })).toEqual({
      until: 1_800_000_000_000,
      model: 'fable'
    })
  })

  it('is remembered per account until the reset', () => {
    addClaudeToken('Work', TOKEN)
    const [login, work] = listAccounts('claude')
    expect(modelLimitedUntil('fable', work.id)).toBeNull()
    markModelLimited('fable', Date.now() + 60_000, work.id)
    expect(modelLimitedUntil('fable', work.id)).toBeGreaterThan(Date.now())
    // Another account's Fable is its own (2026-12-21: one account's limit put every chat on Opus).
    expect(modelLimitedUntil('fable', login.id)).toBeNull()
    expect(modelLimitedUntil('opus', work.id)).toBeNull()
    expect(modelLimitedUntil(null, work.id)).toBeNull()
    expect(modelLimitedUntil('fable')).toBeNull()
  })

  it('gives way to usage numbers read after it that show room left', () => {
    addClaudeToken('Work', TOKEN)
    const work = listAccounts('claude')[1]
    markModelLimited('fable', Date.now() + 60_000, work.id)
    const week = Date.now() + 86_400_000
    // Read before the mark: still out.
    recordUsage(work.id, {
      windows: [{ label: 'Weekly Fable', percent: 0, resetsAt: week, model: 'fable' }],
      at: Date.now() - 60_000
    })
    expect(modelLimitedUntil('fable', work.id)).toBeGreaterThan(Date.now())
    // Read after it, Fable at 0%: the mark is over.
    recordUsage(work.id, {
      windows: [{ label: 'Weekly Fable', percent: 0, resetsAt: week, model: 'fable' }],
      at: Date.now() + 1
    })
    expect(modelLimitedUntil('fable', work.id)).toBeNull()
    // Its own window at 100%: out until that window starts over, mark or not.
    recordUsage(work.id, {
      windows: [{ label: 'Weekly Fable', percent: 100, resetsAt: week, model: 'fable' }],
      at: Date.now() + 2
    })
    expect(modelLimitedUntil('fable', work.id)).toBe(week)
  })

  it('drops the old Mac-wide mark', () => {
    markModelLimited('fable', Date.now() + 60_000)
    expect(modelLimitedUntil('fable', listAccounts('claude')[0].id)).toBeNull()
    expect(modelLimitedUntil('fable')).toBeNull()
  })
})

describe('usage', () => {
  it('is remembered per account, kept across a restart, and only announced when it moves', () => {
    addClaudeToken('Work', TOKEN)
    const work = listAccounts('claude')[1]
    expect(work.usage).toBeNull()
    const usage = { windows: [{ label: '5-hour', percent: 40, resetsAt: null }], at: 1 }
    h.broadcasts.length = 0
    recordUsage(work.id, usage)
    expect(h.broadcasts.map((b) => b.ch)).toEqual(['accounts:changed'])
    // The same numbers read again a minute later: nothing for the window to redraw.
    recordUsage(work.id, { ...usage, at: 2 })
    expect(h.broadcasts).toHaveLength(1)
    _resetAccountsForTests()
    expect(listAccounts('claude')[1].usage).toEqual({ ...usage, at: 2 })
    expect(listAccounts('claude')[0].usage).toBeNull()
  })
})

describe('a mark that outlived its reason', () => {
  it.each([20, 100, null])(
    'replaces removed Codex windows after upgrade, preserving a real weekly limit (%s)',
    (weekly) => {
      const login = LOGIN_ID.codex
      const reset = Date.now() + 3600_000
      recordUsage(login, {
        windows: [{ label: '5-hour', percent: 100, resetsAt: reset }],
        at: Date.now()
      })
      markLimited(login, reset)
      recordUsage(
        login,
        usageFromCodex({
          primary: null,
          secondary:
            weekly === null
              ? null
              : {
                  usedPercent: weekly,
                  windowDurationMins: 10080,
                  resetsAt: reset / 1000
                }
        })!
      )
      const account = listAccounts('codex')[0]
      expect(account.usage?.windows.some((w) => w.label === '5-hour')).toBe(false)
      if (weekly === 100) expect(account.limitedUntil).not.toBeNull()
      else expect(account.limitedUntil).toBeNull()
    }
  )

  it('does not erase Codex exhaustion on a partial update', () => {
    const login = LOGIN_ID.codex
    const reset = Date.now() + 3600_000
    recordUsage(login, {
      windows: [{ label: '5-hour', percent: 100, resetsAt: reset }],
      at: Date.now()
    })
    markLimited(login, reset)
    recordUsage(
      login,
      usageFromCodex({ secondary: { usedPercent: 20, windowDurationMins: 10080 } })!
    )
    expect(listAccounts('codex')[0].limitedUntil).not.toBeNull()
    expect(listAccounts('codex')[0].usage?.windows.some((w) => w.label === '5-hour')).toBe(true)
  })

  it('goes when fresh usage shows every allowance below its limit', () => {
    const login = LOGIN_ID.claude
    markLimited(login, Date.now() + 3 * 24 * 3600_000)
    expect(listAccounts('claude')[0].limitedUntil).not.toBeNull()
    // 0% of the 5-hour window and 85% of the week: not out at all.
    recordUsage(login, {
      windows: [
        { label: '5-hour', percent: 0, resetsAt: Date.now() + 3600_000 },
        { label: 'Weekly', percent: 85, resetsAt: Date.now() + 3 * 24 * 3600_000 }
      ],
      at: Date.now()
    })
    expect(listAccounts('claude')[0].limitedUntil).toBeNull()
  })

  it('stays while one allowance really is used up', () => {
    const login = LOGIN_ID.claude
    markLimited(login, Date.now() + 3600_000)
    recordUsage(login, {
      windows: [{ label: '5-hour', percent: 100, resetsAt: Date.now() + 3600_000 }],
      at: Date.now()
    })
    expect(listAccounts('claude')[0].limitedUntil).not.toBeNull()
  })

  it('goes even with Fable’s own week used up, which only moves a chat to the next model', () => {
    const login = LOGIN_ID.claude
    markLimited(login, Date.now() + 3600_000)
    recordUsage(login, {
      windows: [
        { label: '5-hour', percent: 20, resetsAt: Date.now() + 3600_000 },
        { label: 'Weekly', percent: 89, resetsAt: Date.now() + 24 * 3600_000 },
        {
          label: 'Weekly Fable',
          percent: 100,
          resetsAt: Date.now() + 24 * 3600_000,
          model: 'fable'
        }
      ],
      at: Date.now()
    })
    expect(listAccounts('claude')[0].limitedUntil).toBeNull()
  })
})

describe('a model’s own week', () => {
  it('outlasts a turn on another model, which does not report it', () => {
    const login = LOGIN_ID.claude
    const week = Date.now() + 24 * 3600_000
    recordUsage(login, {
      windows: [
        { label: 'Weekly', percent: 80, resetsAt: week },
        { label: 'Weekly Fable', percent: 60, resetsAt: week, model: 'fable' }
      ],
      at: Date.now()
    })
    recordUsage(login, {
      windows: [{ label: 'Weekly', percent: 81, resetsAt: week }],
      at: Date.now()
    })
    expect(listAccounts('claude')[0].usage?.windows).toEqual([
      { label: 'Weekly', percent: 81, resetsAt: week },
      { label: 'Weekly Fable', percent: 60, resetsAt: week, model: 'fable' }
    ])
  })
})

/** A full Claude login, signed in through fakes: nothing real is run. */
async function signedIn(
  email = 'campaigns@songpush.com',
  name = '',
  replaces?: string
): Promise<{ id: string; env: Record<string, string>; partition: string }> {
  let env: Record<string, string> = {}
  let partition = ''
  const a = await addClaudeLogin(
    name,
    async (e, p) => {
      env = e
      partition = p
      return { ok: true }
    },
    async () => ({ detail: `${email} · Max plan`, signedIn: true }),
    replaces
  )
  return { id: a.id, env, partition }
}

describe('the env each kind of account runs with', () => {
  it('login: nothing; token: the token; Codex home: CODEX_HOME; full login: CLAUDE_CONFIG_DIR only', async () => {
    expect(accountEnv(LOGIN_ID.claude)).toEqual({})
    const token = addClaudeToken('Work', TOKEN)
    expect(accountEnv(token.id)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN })
    const full = await signedIn()
    const env = accountEnv(full.id)
    expect(Object.keys(env)).toEqual(['CLAUDE_CONFIG_DIR'])
    expect(env.CLAUDE_CONFIG_DIR).toBe(full.env.CLAUDE_CONFIG_DIR)
    expect(env.CLAUDE_CONFIG_DIR.startsWith(join(dir, 'claude-accounts'))).toBe(true)
  })

  it('never hands a token on beside a config folder, even one in our own environment', () => {
    const base = { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: TOKEN }
    const full = withAccountEnv(base, { CLAUDE_CONFIG_DIR: '/x' })
    expect(full.CLAUDE_CONFIG_DIR).toBe('/x')
    expect('CLAUDE_CODE_OAUTH_TOKEN' in full).toBe(false)
    expect(full.PATH).toBe('/bin')
    // A token account and the login are left as they were.
    expect(withAccountEnv(base, { CLAUDE_CODE_OAUTH_TOKEN: 'other' }).CLAUDE_CODE_OAUTH_TOKEN).toBe(
      'other'
    )
    expect(withAccountEnv(base, {}).CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
  })
})

describe('a full login’s config folder', () => {
  const source = (): string => join(dir, 'dot-claude')

  it('links what is shared and nothing that belongs to an account', () => {
    const src = source()
    for (const d of [
      'skills',
      'agents',
      'commands',
      'plugins',
      'hooks',
      'backups',
      'statsig',
      'cache'
    ])
      mkdirSync(join(src, d), { recursive: true })
    for (const f of [
      'settings.json',
      'settings.local.json',
      'CLAUDE.md',
      'history.jsonl',
      '.credentials.json',
      '.claude.json',
      '.config.json',
      '.claude-staging-oauth.json',
      'policy-limits.json',
      'policy-limits.json.signature.json',
      'remote-settings.json',
      'mcp-needs-auth-cache.json',
      'server.lock'
    ])
      writeFileSync(join(src, f), '{}')
    const acct = join(dir, 'acct')
    linkClaudeConfigDir(acct, src, join(dir, 'none.json'))
    const linked = (n: string): boolean =>
      existsSync(join(acct, n)) && lstatSync(join(acct, n)).isSymbolicLink()
    for (const n of [
      'settings.json',
      'settings.local.json',
      'CLAUDE.md',
      'history.jsonl',
      'skills',
      'agents',
      'commands',
      'plugins',
      'hooks',
      // made in ~/.claude when it is missing, so every transcript lands there
      'projects'
    ])
      expect(linked(n), n).toBe(true)
    expect(existsSync(join(src, 'projects'))).toBe(true)
    for (const n of [
      '.credentials.json',
      '.claude.json',
      '.config.json',
      '.claude-staging-oauth.json',
      'policy-limits.json',
      'policy-limits.json.signature.json',
      'remote-settings.json',
      'mcp-needs-auth-cache.json',
      'server.lock',
      'backups',
      'statsig',
      'cache'
    ])
      expect(existsSync(join(acct, n)), n).toBe(false)
    expect(CLAUDE_NOT_SHARED.has('.credentials.json')).toBe(true)
    // Repeatable, and picks up what ~/.claude gained since; never replaces
    // what the account wrote of its own.
    writeFileSync(join(acct, 'keybindings.json'), 'mine')
    writeFileSync(join(src, 'keybindings.json'), 'theirs')
    mkdirSync(join(src, 'output-styles'))
    linkClaudeConfigDir(acct, src, join(dir, 'none.json'))
    expect(linked('output-styles')).toBe(true)
    expect(readFileSync(join(acct, 'keybindings.json'), 'utf8')).toBe('mine')
  })

  it('copies the user’s MCP servers into its own global config and keeps who it is', () => {
    const acct = join(dir, 'acct')
    mkdirSync(acct)
    writeFileSync(
      join(acct, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@x.com' }, userID: 'b' })
    )
    const main = join(dir, 'main.json')
    writeFileSync(
      main,
      JSON.stringify({
        oauthAccount: { emailAddress: 'a@x.com' },
        userID: 'a',
        mcpServers: { linear: { type: 'http', url: 'https://mcp.linear.app' } },
        projects: {
          '/p': { mcpServers: { db: { command: 'db' } }, allowedTools: ['x'], lastCost: 3 },
          '/q': { lastCost: 1 }
        }
      })
    )
    syncClaudeGlobalConfig(acct, main)
    const own = JSON.parse(readFileSync(join(acct, '.claude.json'), 'utf8'))
    expect(own.oauthAccount).toEqual({ emailAddress: 'b@x.com' })
    expect(own.userID).toBe('b')
    expect(own.mcpServers).toEqual({ linear: { type: 'http', url: 'https://mcp.linear.app' } })
    expect(own.projects).toEqual({ '/p': { mcpServers: { db: { command: 'db' } } } })
    // A server taken out of ~/.claude.json goes from the account too.
    writeFileSync(main, JSON.stringify({ projects: {} }))
    syncClaudeGlobalConfig(acct, main)
    expect(JSON.parse(readFileSync(join(acct, '.claude.json'), 'utf8')).mcpServers).toBeUndefined()
    // A half-written file of the account's is never overwritten.
    writeFileSync(join(acct, '.claude.json'), '{"oauthAcc')
    syncClaudeGlobalConfig(acct, main)
    expect(readFileSync(join(acct, '.claude.json'), 'utf8')).toBe('{"oauthAcc')
  })
})

describe('a full login’s credentials', () => {
  const cred = (expiresAt: number, accessToken = 'at-1'): string =>
    JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: 'rt', expiresAt } })

  it('are in the Keychain item Claude Code names after the folder', () => {
    // sha256("/tmp/cove-claude-acct") starts 85cef479 (shasum -a 256).
    expect(claudeCredentialService('/tmp/cove-claude-acct')).toBe(
      'Claude Code-credentials-85cef479'
    )
    expect(claudeCredentialService('/tmp/other')).not.toBe(
      claudeCredentialService('/tmp/cove-claude-acct')
    )
  })

  it('are read from the Keychain, as text or hex, and only while good', async () => {
    const folder = join(dir, 'acct')
    const service = claudeCredentialService(folder)
    kc.items.set(service, cred(Date.now() + 3_600_000))
    expect(await claudeConfigToken(folder)).toBe('at-1')
    kc.items.set(service, Buffer.from(cred(Date.now() + 3_600_000, 'at-hex')).toString('hex'))
    expect(await claudeConfigToken(folder)).toBe('at-hex')
    // About to expire: not used (and never refreshed from here).
    kc.items.set(service, cred(Date.now() + 30_000))
    expect(await claudeConfigToken(folder)).toBeNull()
    expect(accessTokenFrom('not json')).toBeNull()
  })

  it('fall back to the folder’s .credentials.json', async () => {
    const folder = join(dir, 'acct')
    mkdirSync(folder)
    writeFileSync(join(folder, '.credentials.json'), cred(Date.now() + 3_600_000, 'at-file'))
    expect(await claudeConfigToken(folder)).toBe('at-file')
    // The main login's item is never what an account folder reads.
    kc.items.set('Claude Code-credentials', cred(Date.now() + 3_600_000, 'main'))
    rmSync(join(folder, '.credentials.json'))
    expect(await claudeConfigToken(folder)).toBeNull()
  })
})

describe('signing another Claude account in fully', () => {
  it('names it after who signed in, in a fresh cookie jar of its own', async () => {
    const a = await signedIn()
    const acct = listAccounts('claude').find((x) => x.id === a.id)!
    expect(acct.kind).toBe('config')
    expect(acct.name).toBe('campaigns@songpush.com')
    expect(acct.detail).toBe('campaigns@songpush.com · Max plan')
    expect(a.partition).toMatch(/^persist:claude-/)
    expect(a.partition).not.toBe('persist:agent-signin')
    const second = await signedIn('other@songpush.com')
    expect(second.partition).not.toBe(a.partition)
  })

  it('leaves nothing behind when the sign-in does not finish', async () => {
    let folder = ''
    await expect(
      addClaudeLogin(
        'Work',
        async (env) => {
          folder = env.CLAUDE_CONFIG_DIR
          kc.items.set(claudeCredentialService(folder), '{}')
          return { ok: false, cancelled: true, error: 'Cancelled.' }
        },
        async () => null
      )
    ).rejects.toThrow('Cancelled.')
    expect(existsSync(folder)).toBe(false)
    expect(kc.removed).toEqual([claudeCredentialService(folder)])
    expect(listAccounts('claude').map((a) => a.id)).toEqual([LOGIN_ID.claude])
    // Signed in, but the CLI does not say so: also nothing.
    await expect(
      addClaudeLogin(
        '',
        async () => ({ ok: true }),
        async () => ({ detail: '', signedIn: false })
      )
    ).rejects.toThrow(/did not finish/)
    expect(listAccounts('claude')).toHaveLength(1)
  })

  it('will not add the same person twice', async () => {
    await signedIn()
    await expect(signedIn()).rejects.toThrow('campaigns@songpush.com is already added.')
    expect(listAccounts('claude')).toHaveLength(2)
  })

  it('takes a token account’s place: its chats and its default move to the new one', async () => {
    const token = addClaudeToken('Campaigns', TOKEN)
    pickChatAccount('c1', token.id)
    pickChatAccount('c2', LOGIN_ID.claude)
    setDefaultAccount('claude', token.id)
    const full = await signedIn('campaigns@songpush.com', '', token.id)
    _resetAccountsForTests()
    const all = listAccounts('claude')
    expect(all.map((a) => a.id)).toEqual([LOGIN_ID.claude, full.id])
    // The name the user gave it is kept.
    expect(all[1].name).toBe('Campaigns')
    expect(accountForChat('claude', 'c1').id).toBe(full.id)
    expect(accountForChat('claude', 'c2').id).toBe(LOGIN_ID.claude)
    expect(all[1].isDefault).toBe(true)
    expect(readFileSync(join(dir, 'accounts.json'), 'utf8')).not.toContain(token.id)
  })

  it('removing it takes its folder, its Keychain item and its default with it', async () => {
    const full = await signedIn()
    setDefaultAccount('claude', full.id)
    removeAccount(full.id)
    expect(existsSync(full.env.CLAUDE_CONFIG_DIR)).toBe(false)
    expect(kc.removed).toContain(claudeCredentialService(full.env.CLAUDE_CONFIG_DIR))
    expect(listAccounts('claude')[0].isDefault).toBe(true)
  })
})

describe('the default account for new chats', () => {
  it('is the login until another is chosen', () => {
    const work = addClaudeToken('Work', TOKEN)
    expect(listAccounts('claude').map((a) => a.isDefault)).toEqual([true, false])
    expect(accountForChat('claude', undefined).id).toBe(LOGIN_ID.claude)
    setDefaultAccount('claude', work.id)
    expect(listAccounts('claude').map((a) => a.isDefault)).toEqual([false, true])
    // What the phone's accounts.list reports for a new chat (rpc.ts).
    expect(accountForChat('claude', undefined).id).toBe(work.id)
    expect(accountForChat('claude', 'never-pinned').id).toBe(work.id)
    expect(JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8')).defaults).toEqual({
      claude: work.id
    })
    // Back to the login.
    setDefaultAccount('claude', LOGIN_ID.claude)
    expect(accountForChat('claude', undefined).id).toBe(LOGIN_ID.claude)
  })

  it('a chat’s own pick still wins', () => {
    const work = addClaudeToken('Work', TOKEN)
    setDefaultAccount('claude', work.id)
    pickChatAccount('c1', LOGIN_ID.claude)
    expect(accountForChat('claude', 'c1').id).toBe(LOGIN_ID.claude)
  })

  it('out of allowance, the first with some is used; with all out, the default', () => {
    const work = addClaudeToken('Work', TOKEN)
    const spare = addClaudeToken('Spare', TOKEN.slice(0, -1) + 'b')
    setDefaultAccount('claude', spare.id)
    expect(accountForChat('claude', undefined).id).toBe(spare.id)
    markLimited(spare.id, Date.now() + 60_000)
    expect(accountForChat('claude', undefined).id).toBe(LOGIN_ID.claude)
    markLimited(LOGIN_ID.claude, Date.now() + 60_000)
    expect(accountForChat('claude', undefined).id).toBe(work.id)
    markLimited(work.id, Date.now() + 60_000)
    expect(accountForChat('claude', undefined).id).toBe(spare.id)
    // A pinned chat with everything out stays on its pick.
    pinChatAccount('c1', work.id)
    expect(accountForChat('claude', 'c1').id).toBe(work.id)
  })

  it('goes back to the login when the default is removed, and is kept per agent', () => {
    const work = addClaudeToken('Work', TOKEN)
    setDefaultAccount('claude', work.id)
    expect(() => setDefaultAccount('codex', work.id)).toThrow()
    expect(() => setDefaultAccount('claude', 'claude:nope')).toThrow()
    expect(accountForChat('codex', undefined).id).toBe(LOGIN_ID.codex)
    removeAccount(work.id)
    _resetAccountsForTests()
    expect(JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8')).defaults).toEqual({})
    expect(accountForChat('claude', undefined).id).toBe(LOGIN_ID.claude)
    expect(listAccounts('claude')[0].isDefault).toBe(true)
  })
})

describe('account priority order', () => {
  it('reordering accounts persists order in accounts.json and syncs default', () => {
    const work = addClaudeToken('Work', TOKEN)
    const spare = addClaudeToken('Spare', TOKEN.slice(0, -1) + 'b')
    // Initially: [login, work, spare]
    expect(listAccounts('claude').map((a) => a.id)).toEqual([LOGIN_ID.claude, work.id, spare.id])
    expect(listAccounts('claude')[0].isDefault).toBe(true)

    // Reorder: spare first, then work, then login
    reorderAccounts('claude', [spare.id, work.id, LOGIN_ID.claude])
    _resetAccountsForTests()

    const onDisk = JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'))
    expect(onDisk.order.claude).toEqual([spare.id, work.id, LOGIN_ID.claude])
    expect(onDisk.defaults.claude).toBe(spare.id)

    const reordered = listAccounts('claude')
    expect(reordered.map((a) => a.id)).toEqual([spare.id, work.id, LOGIN_ID.claude])
    expect(reordered[0].isDefault).toBe(true)
    expect(reordered[1].isDefault).toBe(false)
    expect(reordered[2].isDefault).toBe(false)
  })

  it('accountForChat picks #1 priority account, and fails over down the priority list when limited', () => {
    const work = addClaudeToken('Work', TOKEN)
    const spare = addClaudeToken('Spare', TOKEN.slice(0, -1) + 'b')
    reorderAccounts('claude', [work.id, spare.id, LOGIN_ID.claude])

    // Starts on #1 (work)
    expect(accountForChat('claude', undefined).id).toBe(work.id)

    // When work is limited, fails over to #2 (spare)
    markLimited(work.id, Date.now() + 60_000)
    expect(accountForChat('claude', undefined).id).toBe(spare.id)

    // When spare is also limited, fails over to #3 (login)
    markLimited(spare.id, Date.now() + 60_000)
    expect(accountForChat('claude', undefined).id).toBe(LOGIN_ID.claude)

    // When all are limited, falls back to default (#1 work)
    markLimited(LOGIN_ID.claude, Date.now() + 60_000)
    expect(accountForChat('claude', undefined).id).toBe(work.id)
  })

  it('reportLimit in auto mode switches to next available account in priority order', () => {
    const work = addClaudeToken('Work', TOKEN)
    const spare = addClaudeToken('Spare', TOKEN.slice(0, -1) + 'b')
    reorderAccounts('claude', [work.id, spare.id, LOGIN_ID.claude])

    const notice = reportLimit('chat-1', 'claude', work.id, Date.now() + 60_000)
    // Mode is auto by default; switchedTo should be the next priority account (#2 spare)
    expect(notice.switchedTo?.id).toBe(spare.id)
    // Alternatives are in priority order: spare, then login
    expect(notice.alternatives.map((a) => a.id)).toEqual([spare.id, LOGIN_ID.claude])
  })

  it('removing the #1 priority account promotes the next account in priority order', () => {
    const work = addClaudeToken('Work', TOKEN)
    const spare = addClaudeToken('Spare', TOKEN.slice(0, -1) + 'b')
    reorderAccounts('claude', [work.id, spare.id, LOGIN_ID.claude])

    removeAccount(work.id)
    _resetAccountsForTests()

    const onDisk = JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'))
    expect(onDisk.order.claude).toEqual([spare.id, LOGIN_ID.claude])
    expect(onDisk.defaults.claude).toBe(spare.id)

    const remaining = listAccounts('claude')
    expect(remaining.map((a) => a.id)).toEqual([spare.id, LOGIN_ID.claude])
    expect(remaining[0].isDefault).toBe(true)
    expect(accountForChat('claude', undefined).id).toBe(spare.id)
  })

  it('setDefaultAccount moves account to top of priority order when order is set', () => {
    const work = addClaudeToken('Work', TOKEN)
    const spare = addClaudeToken('Spare', TOKEN.slice(0, -1) + 'b')
    reorderAccounts('claude', [spare.id, work.id, LOGIN_ID.claude])

    setDefaultAccount('claude', LOGIN_ID.claude)
    _resetAccountsForTests()

    const list = listAccounts('claude')
    expect(list.map((a) => a.id)).toEqual([LOGIN_ID.claude, spare.id, work.id])
    expect(list[0].isDefault).toBe(true)
  })
})

describe('limits across accounts (2026-11-29: agents stuck on "You\'ve hit your limit")', () => {
  const H = 3_600_000
  const usage = (
    windows: { label: string; percent: number; resetsAt: number | null }[]
  ): { windows: typeof windows; at: number } => ({
    windows,
    at: Date.now()
  })
  const setup = (): { admin: string; pung: string; team: string; campaigns: string } => {
    _setLoginForTests('claude', { detail: 'Max', signedIn: true })
    const admin = addClaudeToken('admin@', TOKEN).id
    const pung = addClaudeToken('pung@', TOKEN).id
    const team = addClaudeToken('wepush-team', TOKEN).id
    const campaigns = addClaudeToken('campaigns@', TOKEN).id
    reorderAccounts('claude', [admin, pung, team, campaigns, LOGIN_ID.claude])
    return { admin, pung, team, campaigns }
  }

  it('moves to the account with the most room, not the next one in the order', () => {
    const a = setup()
    recordUsage(a.pung, usage([{ label: 'Weekly', percent: 92, resetsAt: Date.now() + 5 * H }]))
    recordUsage(a.team, usage([{ label: 'Weekly', percent: 76, resetsAt: Date.now() + 50 * H }]))
    recordUsage(
      a.campaigns,
      usage([{ label: 'Weekly', percent: 4, resetsAt: Date.now() + 100 * H }])
    )
    recordUsage(
      LOGIN_ID.claude,
      usage([{ label: 'Weekly', percent: 60, resetsAt: Date.now() + 5 * H }])
    )
    const n = reportLimit('w1', 'claude', a.admin, Date.now() + 26 * H, 'weekly limit')
    expect(n.switchedTo?.name).toBe('campaigns@')
    expect(n.window).toBe('weekly limit')
    expect(n.resumeAt).toBeNull()
  })

  it('the chat starts on the account it was moved to, not the first free one in the order', () => {
    const a = setup()
    recordUsage(
      a.campaigns,
      usage([{ label: 'Weekly', percent: 4, resetsAt: Date.now() + 100 * H }])
    )
    recordUsage(a.pung, usage([{ label: 'Weekly', percent: 50, resetsAt: Date.now() + 100 * H }]))
    reportLimit('w1', 'claude', a.admin, Date.now() + 26 * H)
    // The run that resends: it used to walk the order again and land on pung@ / wepush-team.
    expect(accountForChat('claude', 'w1', { switchBack: true }).name).toBe('campaigns@')
  })

  it('an account its numbers show full is skipped before any chat fails on it', () => {
    const a = setup()
    recordUsage(a.admin, usage([{ label: 'Weekly', percent: 100, resetsAt: Date.now() + 26 * H }]))
    recordUsage(a.pung, usage([{ label: 'Weekly', percent: 100, resetsAt: Date.now() + 2 * H }]))
    recordUsage(a.team, usage([{ label: '5-hour', percent: 100, resetsAt: Date.now() + 2 * H }]))
    const list = listAccounts('claude')
    expect(list.find((x) => x.id === a.pung)?.limitedUntil).toBeGreaterThan(Date.now())
    // A new chat (admin is the default) starts where there is room.
    expect(accountForChat('claude', 'fresh').name).toBe('campaigns@')
  })

  it('a report naming only one window does not erase a mark or the other window', () => {
    const a = setup()
    recordUsage(
      a.team,
      usage([
        { label: '5-hour', percent: 100, resetsAt: Date.now() + 2 * H },
        { label: 'Weekly', percent: 76, resetsAt: Date.now() + 50 * H }
      ])
    )
    markLimited(a.team, Date.now() + 2 * H)
    // An older CLI's warning about the weekly window only.
    recordUsage(a.team, usage([{ label: 'Weekly', percent: 77, resetsAt: Date.now() + 50 * H }]))
    const team = listAccounts('claude').find((x) => x.id === a.team)!
    expect(team.limitedUntil).toBeGreaterThan(Date.now())
    expect(team.usage?.windows.map((w) => w.label).sort()).toEqual(['5-hour', 'Weekly'])
    // Fresh numbers for every window, all below 100: free again.
    recordUsage(
      a.team,
      usage([
        { label: '5-hour', percent: 3, resetsAt: Date.now() + 5 * H },
        { label: 'Weekly', percent: 77, resetsAt: Date.now() + 50 * H }
      ])
    )
    expect(listAccounts('claude').find((x) => x.id === a.team)!.limitedUntil).toBeNull()
  })

  it('every account out: no move, and the time the first one is free', () => {
    const a = setup()
    const soon = Date.now() + 2 * H
    markLimited(a.pung, soon)
    markLimited(a.team, Date.now() + 3 * H)
    markLimited(a.campaigns, Date.now() + 4 * H)
    markLimited(LOGIN_ID.claude, Date.now() + 5 * H)
    const n = reportLimit('w1', 'claude', a.admin, Date.now() + 26 * H, 'weekly limit', 'continue')
    expect(n.switchedTo).toBeNull()
    expect(n.resumeAt).toBe(soon)
    expect(n.again).toBe('continue')
  })

  it('the preferred account wins while it has room (manual order)', () => {
    const a = setup()
    setAccountOrder('manual')
    setDefaultAccount('claude', a.team)
    recordUsage(a.team, usage([{ label: 'Weekly', percent: 70, resetsAt: Date.now() + 50 * H }]))
    recordUsage(
      a.campaigns,
      usage([{ label: 'Weekly', percent: 4, resetsAt: Date.now() + 100 * H }])
    )
    expect(reportLimit('w1', 'claude', a.admin, null).switchedTo?.name).toBe('wepush-team')
  })

  it('smart order (the default) moves to the account about to reset that has plenty left', () => {
    const a = setup()
    expect(accountOrder()).toBe('smart')
    setDefaultAccount('claude', a.team)
    recordUsage(a.team, usage([{ label: '5-hour', percent: 20, resetsAt: Date.now() + 4 * H }]))
    recordUsage(
      a.campaigns,
      usage([{ label: '5-hour', percent: 50, resetsAt: Date.now() + 0.5 * H }])
    )
    expect(reportLimit('w1', 'claude', a.admin, null).switchedTo?.name).toBe('campaigns@')
    // The choice is kept across a restart.
    setAccountOrder('manual')
    _resetAccountsForTests()
    expect(accountOrder()).toBe('manual')
  })
})

describe("a Conductor agent follows its Main chat's account (2026-11-29)", () => {
  const setup = (): { admin: string; campaigns: string; moved: string[][] } => {
    _setLoginForTests('claude', { detail: 'Max', signedIn: true })
    const admin = addClaudeToken('admin@', TOKEN).id
    const campaigns = addClaudeToken('campaigns@', TOKEN).id
    reorderAccounts('claude', [admin, campaigns, LOGIN_ID.claude])
    const moved: string[][] = []
    setFollowProbe({
      mainOf: (id) => (id.startsWith('worker') ? 'main' : null),
      workersOf: (id) => (id === 'main' ? ['worker1', 'worker2'] : []),
      providerOf: () => 'claude',
      mainMoved: (mainId, accountId) => moved.push([mainId, accountId])
    })
    return { admin, campaigns, moved }
  }
  afterEach(() => setFollowProbe(null))

  it('a new agent starts on the account Main runs on, not the default', () => {
    const a = setup()
    pickChatAccount('main', a.campaigns)
    expect(accountForChat('claude', 'fresh').name).toBe('admin@')
    expect(accountForChat('claude', 'worker1', { switchBack: true }).name).toBe('campaigns@')
  })

  it('stays in step when Main moves, and the move is announced once', () => {
    const a = setup()
    pickChatAccount('main', a.campaigns)
    pinChatAccount('main', a.admin)
    expect(accountForChat('claude', 'worker2').name).toBe('admin@')
    expect(a.moved).toEqual([
      ['main', a.campaigns],
      ['main', a.admin]
    ])
    // The same account again: nothing to tell.
    pinChatAccount('main', a.admin)
    expect(a.moved).toHaveLength(2)
  })

  it('an old pick of its own no longer holds once Main moves', () => {
    const a = setup()
    pickChatAccount('worker1', a.admin)
    pickChatAccount('main', a.campaigns)
    expect(accountForChat('claude', 'worker1').name).toBe('campaigns@')
  })

  it("the Conductor's own move of an agent holds while Main stays put (conductor_set_account)", () => {
    const a = setup()
    pickChatAccount('main', a.campaigns)
    pickChatAccount('worker1', a.admin)
    expect(accountForChat('claude', 'worker1').name).toBe('admin@')
    expect(accountForChat('claude', 'worker2').name).toBe('campaigns@')
    // That account runs out: it moves on by itself, no pick left in the way.
    const n = reportLimit('worker1', 'claude', a.admin, Date.now() + 3_600_000)
    expect(n.switchedTo).not.toBeNull()
    expect(accountForChat('claude', 'worker1').name).toBe('campaigns@')
  })

  it('a limit moves it to the next account with room, and it rejoins Main when Main moves there', () => {
    const a = setup()
    pickChatAccount('main', a.campaigns)
    const n = reportLimit('worker1', 'claude', a.campaigns, Date.now() + 3_600_000, 'weekly limit')
    expect(n.switchedTo?.name).toBe('admin@')
    // Main is still on the full account: the agent goes its own way.
    expect(accountForChat('claude', 'worker1', { switchBack: true }).name).toBe('admin@')
    // Main hits it too and moves: they are together again.
    reportLimit('main', 'claude', a.campaigns, Date.now() + 3_600_000)
    expect(accountForChat('claude', 'main').name).toBe('admin@')
    expect(accountForChat('claude', 'worker1').name).toBe('admin@')
  })

  it('a chat that is not a Conductor agent is not affected', () => {
    const a = setup()
    pickChatAccount('main', a.campaigns)
    expect(accountForChat('claude', 'other').name).toBe('admin@')
  })
})

describe('an account the CLI refuses as a whole (2026-12-13)', () => {
  const ORG =
    'Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access'

  it('reads the real error off a failed result, the synthetic reply and stderr', () => {
    const blocked = { until: null, blocked: ORG }
    expect(limitFromEvent({ type: 'result', is_error: true, result: ORG })).toEqual(blocked)
    expect(
      limitFromEvent({
        type: 'assistant',
        message: { model: '<synthetic>', content: [{ type: 'text', text: ORG }] }
      })
    ).toEqual(blocked)
    expect(accessRefusalFrom(`(node:1) Warning: x\n${ORG}\n`)).toBe(ORG)
    expect(accessRefusalFrom('API Error: This organization has been disabled.')).toMatch(/disabled/)
    expect(accessRefusalFrom('Your account does not have access to Claude Code.')).toBeTruthy()
    expect(accessRefusalFrom('stream disconnected')).toBeNull()
    // an agent's own prose is never read
    expect(
      limitFromEvent({
        type: 'assistant',
        message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: ORG }] }
      })
    ).toBeNull()
  })

  it('the gate hands the refusal on at the failed result', () => {
    const gate = new LimitGate()
    gate.hold(limitFromEvent({ type: 'result', is_error: true, result: ORG })!)
    expect(gate.result({ type: 'result', is_error: true })?.blocked).toBe(ORG)
  })

  it('moves the chat to the other account at once and holds the dead one for 30 minutes, not 5 hours', () => {
    const work = addClaudeToken('Work', TOKEN)
    const notice = reportLimit('c1', 'claude', LOGIN_ID.claude, null, null, 'hi', undefined, ORG)
    expect(notice.switchedTo).toEqual({ id: work.id, name: 'Work' })
    expect(notice.blocked).toBe(ORG)
    expect(accountForChat('claude', 'c1').id).toBe(work.id)
    const dead = listAccounts('claude').find((a) => a.id === LOGIN_ID.claude)!
    expect(dead.blockedReason).toBe(ORG)
    expect(dead.limitedUntil! - Date.now()).toBeLessThanOrEqual(30 * 60_000)
  })

  it('says it once and waits when every account is refused, no loop on the dead ones', () => {
    const work = addClaudeToken('Work', TOKEN)
    reportLimit('c1', 'claude', LOGIN_ID.claude, null, null, 'hi', undefined, ORG)
    const second = reportLimit('c1', 'claude', work.id, null, null, 'hi', undefined, ORG)
    expect(second.switchedTo).toBeNull()
    expect(second.resumeAt).toBeTruthy()
    expect(second.resumeAt! - Date.now()).toBeLessThanOrEqual(30 * 60_000)
  })

  it('tries the account again once the hold ends', () => {
    reportLimit('c1', 'claude', LOGIN_ID.claude, null, null, 'hi', undefined, ORG)
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 31 * 60_000)
    const login = listAccounts('claude')[0]
    expect(login.blockedReason).toBeNull()
    expect(login.limitedUntil).toBeNull()
    vi.useRealTimers()
  })

  it('marks the Antigravity login usable once a turn succeeds even if startup probe never settled', () => {
    const before = listAccounts('antigravity')[0]
    expect(before.detail).toBe('Checking…')
    markAuth(LOGIN_ID.antigravity, null)
    const after = listAccounts('antigravity')[0]
    expect(after.needsAuth).toBeNull()
    expect(after.detail).not.toBe('Checking…')
    // Now carry-on from an exhausted Claude account can switch to Antigravity.
    const notice = reportLimit('c-agy', 'claude', LOGIN_ID.claude, null)
    expect(notice.switchedToAgent).toBe('antigravity')
  })

  it('distinguishes model quota exhaustion from context-window overflow and unrelated errors', () => {
    // Real Antigravity quota exhaustion shapes.
    expect(
      limitFromEvent({
        type: 'result',
        is_error: true,
        result: 'You have exhausted your capacity on this model. Your quota will reset after 4h35m.'
      })
    ).toMatchObject({ until: expect.any(Number) })
    expect(
      limitFromEvent({
        type: 'result',
        is_error: true,
        result: 'MODEL_CAPACITY_EXHAUSTED: resets in 4 hours, 35 minutes'
      })
    ).toMatchObject({ until: expect.any(Number) })

    // Context-window / prompt-length overflow must NEVER trigger quota fallback.
    for (const msg of [
      'Context window limit reached. Start a new chat or compact.',
      'RESOURCE_EXHAUSTED: input token count exceeds the maximum number of tokens allowed.',
      'Request failed: prompt is too long (1050000 tokens > 1000000 maximum context length).',
      'Error: too many input tokens — maximum context limit exceeded.'
    ]) {
      expect(isContextOverflowError(msg)).toBe(true)
      expect(limitFromEvent({ type: 'result', is_error: true, result: msg })).toBeNull()
    }

    // Unrelated runtime/network errors must NEVER trigger quota fallback.
    for (const msg of [
      '500 Internal Server Error',
      'ECONNRESET: socket hang up',
      'Tool Bash failed with exit code 1'
    ]) {
      expect(limitFromEvent({ type: 'result', is_error: true, result: msg })).toBeNull()
    }
  })

  it('tracks Antigravity shared quota pools from /usage without evicting the whole account while another pool has quota', () => {
    markAuth(LOGIN_ID.antigravity, null)
    const now = Date.now()
    const geminiReset = now + 3_600_000
    const threePReset = now + 7_200_000
    recordUsage(LOGIN_ID.antigravity, {
      windows: [
        { label: 'Gemini 5h', pool: 'gemini', percent: 100, resetsAt: geminiReset },
        { label: 'Claude/GPT 5h', pool: '3p', percent: 0, resetsAt: null }
      ],
      at: now
    })
    expect(agyPoolLimitedUntil('gemini')).toBe(geminiReset)
    expect(agyPoolLimitedUntil('3p')).toBeNull()
    // Account stays usable because the 3p pool still has 100% quota left.
    expect(listAccounts('antigravity')[0].limitedUntil).toBeNull()

    // Once /usage shows Gemini back below 100%, a stale runtime pool mark is cleared too.
    markModelLimited('agy:gemini', geminiReset)
    recordUsage(LOGIN_ID.antigravity, {
      windows: [
        { label: 'Gemini 5h', pool: 'gemini', percent: 10, resetsAt: geminiReset },
        { label: 'Claude/GPT 5h', pool: '3p', percent: 0, resetsAt: null }
      ],
      at: now + 1000
    })
    expect(agyPoolLimitedUntil('gemini')).toBeNull()

    // When BOTH pools hit 100%, the whole Antigravity account is marked exhausted until the soonest reset.
    recordUsage(LOGIN_ID.antigravity, {
      windows: [
        { label: 'Gemini 5h', pool: 'gemini', percent: 100, resetsAt: geminiReset },
        { label: 'Claude/GPT 5h', pool: '3p', percent: 100, resetsAt: threePReset }
      ],
      at: now + 2000
    })
    expect(listAccounts('antigravity')[0].limitedUntil).toBe(geminiReset)
  })
})
