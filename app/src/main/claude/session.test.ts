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

import { startClaudeSession } from './session'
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
})
