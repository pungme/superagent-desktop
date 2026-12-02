import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const h = vi.hoisted(() => ({ bin: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../util', () => ({ broadcastToWindows: vi.fn() }))
vi.mock('../agent-signin', () => ({ signInAgent: vi.fn() }))
vi.mock('../hooks', () => ({ getHookUrl: () => 'http://127.0.0.1:1' }))
vi.mock('../claude-cli', () => ({
  findClaude: () => h.bin,
  findCodex: () => 'codex',
  findAgy: () => 'agy',
  agentEnv: (_b: string, env = process.env) => env
}))

import { runClaudeRoutine } from './routine'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'routine-limit-'))
  // A stand-in claude: prints what it was started with (resume id, config dir) and a
  // weekly-limit failure, exactly the CLI's words, unless told to succeed.
  h.bin = join(dir, 'claude')
  writeFileSync(
    h.bin,
    `#!/bin/sh
cat >/dev/null
if [ "$FAKE_MODE" = ok ]; then
  echo '{"type":"result","is_error":false,"result":"Checked it","session_id":"s1","usage":{"input_tokens":3,"output_tokens":4}}'
else
  echo '{"type":"system","subtype":"init","session_id":"s1"}'
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]},"session_id":"s1"}'
  echo '{"type":"result","is_error":true,"result":"You\\u0027ve hit your weekly limit · resets 12pm (Europe/Berlin)","session_id":"s1"}'
fi
`
  )
  chmodSync(h.bin, 0o755)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const opts = (over: Record<string, unknown> = {}) => ({
  prompt: 'check prod',
  systemPrompt: 's',
  cwd: tmpdir(),
  paneId: 'p',
  mcpConfigPath: join(tmpdir(), 'none.json'),
  mcpUrl: '',
  maxTurns: 5,
  timeoutMs: 20_000,
  onSteps: () => {},
  ...over
})

describe('Claude routine reports a usage limit', () => {
  it('a failed result with the CLI limit words is a limit (with its session), not a plain failure', async () => {
    const r = await runClaudeRoutine(opts())
    expect(r.ok).toBe(false)
    expect(r.limit).toMatchObject({ window: 'weekly limit' })
    expect(r.sessionId).toBe('s1')
  })

  it('a run that succeeds reports no limit', async () => {
    process.env.FAKE_MODE = 'ok'
    const r = await runClaudeRoutine(opts({ accountEnv: { CLAUDE_CONFIG_DIR: '/x' } }))
    delete process.env.FAKE_MODE
    expect(r.ok).toBe(true)
    expect(r.limit ?? null).toBeNull()
    expect(r.tokens).toBe(7)
  })
})
