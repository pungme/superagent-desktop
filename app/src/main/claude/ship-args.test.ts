import { expect, it, vi } from 'vitest'
import { buildAgentArgs } from './session'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/x', getVersion: () => '0', on: () => {}, isPackaged: false },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../prompts', async (real) => ({ ...(await real<object>()), buildAppendedPrompt: () => '', userAppBrief: () => '' }))
vi.mock('../repo-set', async (real) => ({ ...(await real<object>()), projectMemoryDir: () => undefined }))
const ship = vi.hoisted(() => ({ id: undefined as string | undefined }))
vi.mock('../ship-guard', () => ({ shipAppId: () => ship.id, shipBeforeAgent: () => null }))
it('Ship check’s agent has a short list of tools, no other server, and every tool is asked about', () => {
  const made = (): string[] => buildAgentArgs({ chatId: 'c', permissionMode: 'bypassPermissions' }, { mcpConfig: '/mcp.json' })
  expect(made()).not.toContain('--strict-mcp-config')
  ship.id = 'a'
  const args = made()
  expect(args).toContain('--strict-mcp-config')
  expect(args[args.indexOf('--mcp-config') + 1]).toBe('/mcp.json')
  expect(args[args.indexOf('--tools') + 1].split(',')).toEqual(['Bash', 'Read', 'Glob', 'Edit', 'Write', 'ToolSearch', 'TodoWrite', 'TaskOutput', 'TaskStop'])
  expect(args[args.indexOf('--settings') + 1]).toContain('PreToolUse')
})
