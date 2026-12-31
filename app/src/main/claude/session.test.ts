import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const { fakeClaude } = vi.hoisted(() => {
  const { chmodSync, mkdtempSync, writeFileSync } = require('fs') as typeof import('fs')
  const { tmpdir } = require('os') as typeof import('os')
  const { join } = require('path') as typeof import('path')
  const dir = mkdtempSync(join(tmpdir(), 'claude-session-'))
  const bin = join(dir, 'claude')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs')
fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(process.argv.slice(2)) + '\\n')
if (process.env.FAKE_CLAUDE_INPUT) {
  process.stdin.on('data', (data) => fs.appendFileSync(process.env.FAKE_CLAUDE_INPUT, data))
}
if (process.env.FAKE_CLAUDE_CAPS) console.log(JSON.stringify({ type: 'system', subtype: 'init', capabilities: [process.env.FAKE_CLAUDE_CAPS] }))
if (process.env.FAKE_CLAUDE_MOVES) process.stdin.on('data', (data) => {
  for (const l of String(data).split('\\n').filter(Boolean)) {
    const m = JSON.parse(l)
    if (m.request.subtype !== 'background_tasks') {
      const refused = m.request.subtype === process.env.FAKE_CLAUDE_REFUSES
      console.log(JSON.stringify({ type: 'control_response', response: { subtype: refused ? 'error' : 'success', request_id: m.request_id } }))
      continue
    }
    const response = { a: { subtype: 'success', response: {} }, b: { subtype: 'success', response: { backgrounded: false } }, c: { subtype: 'error', error: 'x' } }[m.request.tool_use_id]
    if (response) console.log(JSON.stringify({ type: 'control_response', response: { ...response, request_id: m.request_id } }))
  }
})
if (process.env.FAKE_CLAUDE_MODEL_ERROR) {
  process.stderr.write(process.env.FAKE_CLAUDE_MODEL_ERROR === 'network' ? 'ECONNRESET' : 'invalid model selection')
  process.exit(1)
}
process.on('SIGTERM', () => process.exit(143))
setInterval(() => {}, 1000)
`
  )
  chmodSync(bin, 0o755)
  return { fakeClaude: bin }
})

const root = mkdtempSync(join(tmpdir(), 'claude-session-work-'))
const spawnLog = join(root, 'spawns.log')

vi.mock('electron', () => ({ app: { getPath: () => root, getVersion: () => '0.0.0-test' } }))
vi.mock('../claude-cli', () => ({ findClaude: () => fakeClaude }))
vi.mock('../hooks', () => ({ getHookUrl: () => '', finishHookPath: () => null }))
vi.mock('../mcp', () => ({ getMcpUrl: () => '' }))
vi.mock('../prompts', () => ({ buildAppendedPrompt: () => '' }))
vi.mock('../external-browser', () => ({
  browserFor: () => 'builtin',
  browserScope: () => 'scope',
  browserName: () => 'Superagent'
}))
vi.mock('../chat-browser-tabs', () => ({ paneOpenPage: () => undefined }))
vi.mock('../repo-set', () => ({ describeRepoSet: () => undefined, projectMemoryDir: () => undefined }))
vi.mock('../accounts', () => ({
  limitFromEvent: () => null,
  modelLimitedUntil: () => null,
  withAccountEnv: (base: NodeJS.ProcessEnv, extra: Record<string, string>) => ({ ...base, ...extra })
}))
vi.mock('../transcript-carry', () => ({ carryTranscript: () => undefined }))
vi.mock('./models', () => ({ cachedClaudeModels: () => null }))

import { startClaudeSession, runModelFor } from './session'
import type { AgentBackend } from '../agent-backend'

describe('startClaudeSession deliberate stop before init', () => {
  beforeEach(() => {
    writeFileSync(spawnLog, '')
  })

  it('does not respawn a fresh zombie process or fire resumeLost when killed before system/init', async () => {
    const backends: AgentBackend[] = []
    let resumeLost = 0
    let exited: { code: number; reason?: string } | null = null

    startClaudeSession(
      { cwd: root, workspaceId: 'w1', chatId: 'c1', resumeSessionId: 'prev-session-id' },
      { env: { FAKE_CLAUDE_LOG: spawnLog } },
      {
        ready: (b) => backends.push(b),
        event: () => undefined,
        stderr: () => undefined,
        exit: (code, reason) => (exited = { code, reason }),
        resumeLost: () => resumeLost++,
        limit: () => undefined
      }
    )

    expect(backends).toHaveLength(1)
    // Wait until the resumed Claude process has started and is idling on stdin before killing it.
    const bootDeadline = Date.now() + 4000
    while (!readFileSync(spawnLog, 'utf8').trim() && Date.now() < bootDeadline)
      await new Promise((r) => setTimeout(r, 15))
    expect(readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean)).toHaveLength(1)

    // Kill the idle resumed Claude session (as happens when switching to Antigravity).
    backends[0].kill()

    const deadline = Date.now() + 4000
    while (!exited && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
    // Give any buggy respawn a moment to run if it were going to.
    await new Promise((r) => setTimeout(r, 150))

    expect(exited).not.toBeNull()
    expect(resumeLost).toBe(0)
    expect(backends).toHaveLength(1)
    const spawns = readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean)
    expect(spawns).toHaveLength(1)
  })

  // The dot's Stop 30 ms after an account switch: the new run read the carry-on while it was asked to end (2026-12-31).
  it('a run stopped while it starts never reads what it was given', async () => {
    const inputs = join(root, 'stopped-input.log')
    writeFileSync(inputs, '')
    let backend!: AgentBackend
    let exited = false
    startClaudeSession(
      { cwd: root, resumeSessionId: 'original-claude' },
      { env: { FAKE_CLAUDE_LOG: spawnLog, FAKE_CLAUDE_INPUT: inputs } },
      { ready: (b) => { backend = b }, event: () => {}, stderr: () => {}, exit: () => { exited = true }, resumeLost: () => {}, limit: () => {} }
    )
    backend.send('CARRY ON', [], [])
    expect(await backend.hardInterrupt()).toBe(true)
    await new Promise((r) => setTimeout(r, 300))
    expect(readFileSync(inputs, 'utf8')).toBe('')
    expect(exited).toBe(true)
  })
})


describe('Claude provider-safe model selection', () => {
  it.each(['gpt-6-astra', 'gemini-3.8-flash-high', 'unlisted-model'])(
    'replaces %s before resume or compaction', (model) => {
      expect(runModelFor(model)).toBe('default')
    }
  )
})


describe('Claude resume and compact boundary', () => {
  it('pins its own default for resume and rejects a foreign runtime change before compact', async () => {
    writeFileSync(spawnLog, '')
    const inputs = join(root, 'compact-input.log')
    writeFileSync(inputs, '')
    let backend!: AgentBackend
    let exited = false
    startClaudeSession(
      { cwd: root, resumeSessionId: 'original-claude', model: 'gpt-6-astra' },
      { env: { FAKE_CLAUDE_LOG: spawnLog, FAKE_CLAUDE_INPUT: inputs } },
      { ready: (b) => { backend = b }, event: () => {}, stderr: () => {},
        exit: () => { exited = true }, resumeLost: () => {}, limit: () => {} }
    )
    try {
      backend.setModel?.('gemini-3.8-flash-high')
      backend.send('/compact', [], [])
      const deadline = Date.now() + 4000
      while (!readFileSync(inputs, 'utf8').includes('/compact') && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 15))
      const args = JSON.parse(readFileSync(spawnLog, 'utf8').trim().split('\n')[0])
      expect(args[args.indexOf('--model') + 1]).toBe('default')
      expect(args[args.indexOf('--resume') + 1]).toBe('original-claude')
      const [declared, ...sent] = readFileSync(inputs, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      expect(declared.request.subtype).toBe('initialize')
      expect(sent[0].request).toEqual({ subtype: 'set_model' })
      expect(sent[1].message.content).toContainEqual({ type: 'text', text: '/compact' })
    } finally {
      backend.kill()
      const deadline = Date.now() + 4000
      while (!exited && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15))
    }
  })
  it.each(['1', 'network'])('does not replace resumed history after failure %s', async (failure) => {
    writeFileSync(spawnLog, '')
    let exited = false
    const lost = vi.fn()
    startClaudeSession(
      { cwd: root, resumeSessionId: 'original-claude', model: 'default' },
      { env: { FAKE_CLAUDE_LOG: spawnLog, FAKE_CLAUDE_MODEL_ERROR: failure } },
      { ready: () => {}, event: () => {}, stderr: () => {},
        exit: () => { exited = true }, resumeLost: lost, limit: () => {} }
    )
    const deadline = Date.now() + 4000
    while (!exited && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15))
    expect(exited).toBe(true)
    expect(lost).not.toHaveBeenCalled()
    expect(readFileSync(spawnLog, 'utf8').trim().split('\n')).toHaveLength(1)
  })
})

describe('moving a step to the background', () => {
  it('is true only when the CLI says it moved; a CLI that never answers is a no', async () => {
    let backend!: AgentBackend
    startClaudeSession(
      { cwd: root },
      { env: { FAKE_CLAUDE_LOG: spawnLog, FAKE_CLAUDE_MOVES: '1' } },
      { ready: (b) => { backend = b }, event: () => {}, stderr: () => {}, exit: () => {}, resumeLost: () => {}, limit: () => {} }
    )
    try {
      expect(await Promise.all(['a', 'b', 'c', 'silent'].map((id) => backend.backgroundStep!(id)))).toEqual([true, false, false, false])
    } finally {
      backend.kill()
    }
  }, 15_000)

  // Without the declaration the CLI kills background agents on an interrupt, and without the capability it
  // keeps the messages we send again: then nothing may be interrupted.
  it.each([
    ['takes both', { FAKE_CLAUDE_CAPS: 'interrupt_cancel_queued_v1' }, true],
    ['does not know cancel_queued', { FAKE_CLAUDE_CAPS: 'other_v1' }, false],
    ['refuses the declaration', { FAKE_CLAUDE_CAPS: 'interrupt_cancel_queued_v1', FAKE_CLAUDE_REFUSES: 'initialize' }, false]
  ])('ends only the step when the CLI %s', async (_what, env, ends) => {
    const inputs = join(root, `ends-${Math.random()}`)
    let backend!: AgentBackend
    let init = false
    startClaudeSession(
      { cwd: root },
      { env: { FAKE_CLAUDE_LOG: spawnLog, FAKE_CLAUDE_MOVES: '1', FAKE_CLAUDE_INPUT: inputs, ...env } },
      { ready: (b) => { backend = b }, event: (e) => { init ||= e.subtype === 'init' }, stderr: () => {}, exit: () => {}, resumeLost: () => {}, limit: () => {} }
    )
    try {
      await vi.waitFor(() => expect(init).toBe(true), { timeout: 8000 })
      await backend.backgroundStep!('a') // answered after the declaration
      expect(await backend.endStep!()).toBe(ends)
      const lines = readFileSync(inputs, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).request)
      expect(lines[0]).toEqual({ subtype: 'initialize', perTaskStopAffordance: true })
      expect(lines.filter((r) => r.subtype === 'interrupt')).toEqual(ends ? [{ subtype: 'interrupt', cancel_queued: true }] : [])
    } finally {
      backend.kill()
    }
  }, 15_000)
})
