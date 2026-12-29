import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'child_process'
import { createServer, type Server } from 'http'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * How long a question waits when a phone can answer it, and that running out is never a yes: the
 * hook that asks says nothing when it gives up, and Claude Code reads nothing as "allowed".
 */
const h = vi.hoisted(() => ({ cards: [] as { requestId: string; expiresAt: number; preview: string }[] }))
vi.mock('./store', () => ({ getChatIdBySession: () => undefined }))
vi.mock('./util', () => ({
  broadcastToWindows: (_c: string, p: { requestId?: string; preview?: string }) => {
    if (p?.requestId && p.preview) h.cards.push(p as never)
  }
}))
import {
  hookBus,
  hookScriptFor,
  hookWait,
  HOOK_WAIT_S,
  requestApproval,
  resolveGate,
  setPhonePairedProbe
} from './hooks'
import { clearTurn, gateDecision, markTainted } from './guardrail'

describe('how long', () => {
  it('29 minutes with a phone paired, always well inside what the hook says it can wait', () => {
    const w = hookWait(String(HOOK_WAIT_S), true)!
    expect(w.waitMs).toBe(29 * 60_000)
    expect(w.waitMs).toBeLessThanOrEqual(HOOK_WAIT_S * 1000 - 50_000)
    expect(hookWait('900', true)!.waitMs).toBe(850_000)
  })
  it('the old time without a phone, and for a hook that does not say (an older script, Windows)', () => {
    expect(hookWait(String(HOOK_WAIT_S), false)).toBeUndefined()
    for (const says of [undefined, '', '590', '-1', '1e9', '999999', 'x', ['1790']]) expect(hookWait(says, true)).toBeUndefined()
  })
})

describe('a phone’s answer', () => {
  beforeEach(() => {
    h.cards.length = 0
    setPhonePairedProbe(() => true)
  })
  const ask = (kind: 'guardrail' | 'permission', tool = 'Bash'): Promise<boolean> =>
    requestApproval('w', 's1', tool, 'git push', kind, undefined, true)

  it('“for this turn” counts on the injection check, and nowhere else', async () => {
    markTainted('s1')
    const a = ask('permission')
    expect(resolveGate(h.cards.at(-1)!.requestId, true, true, 'ios')).toBe(true)
    expect(await a).toBe(true)
    expect(gateDecision('s1', 'Bash')).not.toBe('allow')
    const b = ask('guardrail')
    expect(resolveGate(h.cards.at(-1)!.requestId, true, true, 'ios')).toBe(true)
    expect(await b).toBe(true)
    expect(gateDecision('s1', 'Bash')).toBe('allow')
    clearTurn('s1')
  })

  it('runs out as a no, and a yes after that is refused', async () => {
    vi.useFakeTimers()
    try {
      const ends: { outcome: string }[] = []
      const onEnd = (e: { outcome: string }): void => void ends.push(e)
      hookBus.on('approval-end', onEnd)
      const a = ask('permission')
      const { requestId } = h.cards.at(-1)!
      await vi.advanceTimersByTimeAsync(31 * 60_000)
      expect(await a).toBe(false)
      expect(resolveGate(requestId, true, false, 'ios')).toBe(false)
      expect(ends.at(-1)).toMatchObject({ outcome: 'expired' })
      hookBus.off('approval-end', onEnd)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a yes that arrives when the clock is past, before the timer ran (the Mac slept), is refused', async () => {
    const a = ask('permission')
    const { requestId } = h.cards.at(-1)!
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60_000)
    expect(resolveGate(requestId, true, false, 'ios')).toBe(false)
    clock.mockRestore()
    resolveGate(requestId, false, false, 'desktop')
    expect(await a).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('the installed hook script', () => {
  let dir: string, url: string, server: Server
  let seen: { wait?: string; late?: string; body: string }[] = []
  let first: 'answer' | 'hang' | 'quit' | 'empty' | 'error' = 'answer'
  let late: 'answer' | 'hang' | 'quit' = 'answer'
  const DENY = '{"deny":true}'
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sa-hook-'))
    writeFileSync(join(dir, 'hook.sh'), hookScriptFor('darwin').body)
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d)).on('end', () => {
        const isLate = req.headers['x-cove-late'] as string | undefined
        seen.push({ wait: req.headers['x-cove-wait'] as string, late: isLate, body })
        const how = isLate ? late : first
        if (how === 'answer') res.end(DENY)
        else if (how === 'empty') res.end('')
        else if (how === 'error') res.writeHead(500).end()
        else if (how === 'quit') req.socket.destroy()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(() => {
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true })
  })
  const run = (args: string[], to = url): Promise<string> =>
    new Promise((done) => {
      const p = spawn('sh', [join(dir, 'hook.sh'), ...args], { env: { PATH: process.env.PATH, COVE_HOOK_URL: to } })
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      p.on('close', () => done(out))
      p.stdin.end('{"tool_use_id":"t1"}')
    })

  it('says how long it waits', async () => {
    seen = []
    first = 'answer'
    expect(await run(['PreToolUse', '1790'])).toBe(DENY)
    expect(seen).toEqual([{ wait: '1790', late: undefined, body: '{"tool_use_id":"t1"}' }])
  })
  it('out of time, it asks what became of the question instead of saying nothing', async () => {
    seen = []
    first = 'hang'
    expect(await run(['PreToolUse', '1'])).toBe(DENY)
    expect(seen.map((s) => s.late)).toEqual([undefined, '1'])
    expect(seen[1].body).toBe('{"tool_use_id":"t1"}')
  })
  // Review 2026-12-27: the hook ended quietly here, and quietly reads as "allowed".
  const refusedPre = (out: string): void =>
    expect(JSON.parse(out).hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      // Not "try again": with the app gone a second try would run, unasked (re-review, 2026-12-27).
      permissionDecisionReason: expect.stringMatching(/^(?!.*[Tt]ry again).*Do not run it again: tell the person/)
    })
  it('the app quits or breaks while the card waits: a no, for both questions', async () => {
    for (const how of ['quit', 'error'] as const) {
      first = how
      refusedPre(await run(['PreToolUse', '1790']))
      expect(JSON.parse(await run(['PermissionRequest', '1790'])).hookSpecificOutput).toMatchObject({
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny' }
      })
    }
  })
  it('out of time, and the question about it fails too: a no', async () => {
    first = 'hang'
    late = 'quit'
    refusedPre(await run(['PreToolUse', '1']))
    late = 'hang'
    refusedPre(await run(['PreToolUse', '1']))
    late = 'answer'
  }, 20_000)
  it('an empty answer is still a yes, and an app that is not running still stops nobody', async () => {
    first = 'empty'
    expect(await run(['PreToolUse', '1790'])).toBe('')
    expect(await run(['PreToolUse', '1790'], 'http://127.0.0.1:1')).toBe('')
  })
})

describe('the Windows script', () => {
  // No PowerShell here to run it: only that the rule is in it.
  const ps = hookScriptFor('win32').body
  it('tells the agent not to run it again, in the sh script’s words', () => {
    const words = /Superagent stopped before[^'"]*/
    expect(words.exec(ps)![0]).toBe(words.exec(hookScriptFor('darwin').body)![0])
    expect(ps).not.toMatch(/try again/i)
  })
  it('refuses on anything but "not running" once the question went out', () => {
    expect(ps.indexOf('$sent = $true')).toBeLessThan(ps.indexOf('SendAsync'))
    expect(ps).toContain('ConnectionRefused')
    expect(ps).toContain('$decision -and $sent -and -not $closed')
  })
})

describe('the injection check without a word from its hook (Antigravity, Windows)', () => {
  it('ends after two minutes with a phone paired too, long before the hook gives up', async () => {
    vi.useFakeTimers()
    try {
      setPhonePairedProbe(() => true)
      let ends = 0
      hookBus.on('approval', (c: { expiresAt: number }) => (ends = c.expiresAt))
      const a = requestApproval('w', 's9', 'Bash', 'rm -rf x')
      expect(ends - Date.now()).toBe(120_000)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(await a).toBe(false)
      const b = requestApproval('w', 's9', 'Bash', 'rm -rf x', 'guardrail', undefined, false, hookWait(String(HOOK_WAIT_S), true))
      expect(ends - Date.now()).toBe(29 * 60_000)
      resolveGate(h.cards.at(-1)!.requestId, false, false, 'desktop')
      expect(await b).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
