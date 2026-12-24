import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'

/** The clean-up agent's run gets its own tools and nothing else; one that has more is ended at its first line. */
const dir = mkdtempSync(join(tmpdir(), 'routine-only-'))
const bin = join(dir, 'claude')
vi.mock('../hooks', () => ({ getHookUrl: () => '' }))
vi.mock('../claude-cli', () => ({ findClaude: () => bin }))
vi.mock('../accounts', async () => ({ limitFromEvent: () => null, LimitGate: class { hold(): void {} said(): void {} limitSaid(): void {} result(): null { return null } }, withAccountEnv: (e: object) => e }))
const { runClaudeRoutine } = await import('./routine')

const go = (tools: string[]) => {
  const init = JSON.stringify({ type: 'system', subtype: 'init', tools })
  writeFileSync(bin, `#!/bin/bash\nprintf '%s\\n' "$@" > '${dir}/args'\necho '${init}'\nsleep 1\ntouch '${dir}/went-on'\necho '{"type":"result","result":"done"}'\n`)
  chmodSync(bin, 0o755)
  return runClaudeRoutine(
    { prompt: 'p', systemPrompt: 's', cwd: dir, paneId: 'c', mcpConfigPath: '/x', mcpUrl: '', maxTurns: 5, timeoutMs: 20_000, onSteps: () => undefined },
    { tools: ['mcp__cleanup__cleanup_list'], model: 'haiku' }
  )
}

it('asks the CLI for no built-in tool, no other server and none of the person’s settings', async () => {
  expect(await go(['mcp__cleanup__cleanup_list'])).toMatchObject({ ok: true, summary: 'done' })
  const args = readFileSync(join(dir, 'args'), 'utf8')
  expect(args).toMatch(/--tools\n\n--strict-mcp-config\n--setting-sources\n\n/)
  expect(args).toMatch(/--allowedTools\nmcp__cleanup__cleanup_list\n$/)
  expect(args).not.toMatch(/browser_|bypass|dangerously/)
})
it('a CLI that dies without an answer is a failure, not a clean finish', async () => {
  writeFileSync(bin, '#!/bin/bash\nexit 1\n')
  const r = await runClaudeRoutine(
    { prompt: 'p', systemPrompt: 's', cwd: dir, paneId: 'c', mcpConfigPath: '/x', mcpUrl: '', maxTurns: 5, timeoutMs: 20_000, onSteps: () => undefined },
    { tools: ['mcp__cleanup__cleanup_list'], model: 'haiku' }
  )
  expect(r.ok).toBe(false)
})
it('ends a run that has any other tool', async () => {
  const r = await go(['mcp__cleanup__cleanup_list', 'Bash'])
  expect(r).toMatchObject({ ok: false })
  expect(r.summary).toMatch(/Bash/)
})
