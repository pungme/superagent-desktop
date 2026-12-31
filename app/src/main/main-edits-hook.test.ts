import { beforeAll, expect, it, vi } from 'vitest'

const NOTE = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"x"}}'
vi.mock('./main-edits', () => ({ mainEditNote: (b: { tool_name?: string }) => (b.tool_name === 'Read' ? '' : NOTE) }))
vi.mock('./store', async (real) => ({ ...(await real<object>()), getChatIdBySession: () => null, getChat: () => null }))
// A stand-in guard that refuses every Write.
vi.mock('./user-app-guard', async (real) => ({ ...(await real<object>()), userAppBeforeTool: (t: string) => (t === 'Write' ? 'not this file' : null) }))
import { startHookServer } from './hooks'

let base = ''
beforeAll(async () => {
  base = await startHookServer()
})
const pre = async (tool_name: string, tool_input: unknown): Promise<string> =>
  (await fetch(`${base}/PreToolUse`, { method: 'POST', body: JSON.stringify({ session_id: 's', tool_name, tool_input }) })).text()

it("the reminder is the hook's answer to an allowed edit, never in place of a refusal", async () => {
  expect(await pre('Edit', { file_path: '/p/a.ts' })).toBe(NOTE)
  const refused = await pre('Write', { file_path: '/p/a.ts' })
  expect(refused).toContain('"permissionDecision":"deny"')
  expect(refused).not.toContain('additionalContext')
  expect(await pre('Read', { file_path: '/p/a.ts' })).toBe('')
}, 5000)
