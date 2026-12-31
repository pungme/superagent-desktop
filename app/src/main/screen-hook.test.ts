import { beforeAll, expect, it, vi } from 'vitest'
vi.mock('./store', () => ({ getChatIdBySession: () => null, getChat: () => null, getDb: () => null, kvGet: () => null }))
import { startHookServer } from './hooks'

// Claude Code's own hook, over the endpoint its script posts to.
let base = ''
beforeAll(async () => {
  base = await startHookServer()
})
const pre = async (command: string): Promise<string> => {
  const res = await fetch(`${base}/PreToolUse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cove-workspace': 'w1' },
    body: JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_use_id: 't', tool_input: { command } })
  })
  return res.text()
}

it('refuses a command that takes the screen with the headless way, and lets the rest run', async () => {
  expect(JSON.parse(await pre('open build/Notes.app')).hookSpecificOutput).toMatchObject({
    permissionDecision: 'deny',
    permissionDecisionReason: expect.stringContaining('agents work headless')
  })
  expect(await pre('open report.pdf')).toBe('')
  expect(await pre('SUPERAGENT_ON_SCREEN=1 open build/Notes.app')).toBe('')
}, 10_000)
