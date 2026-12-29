import { describe, expect, it, vi } from 'vitest'
import { buildAgentArgs } from './session'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/x', getVersion: () => '0', on: () => {}, isPackaged: false },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: { getAllWindows: () => [] }
}))

describe("the agent of a stranger's app", () => {
  const args = buildAgentArgs(
    { confined: 'app', permissionMode: 'bypassPermissions', chatId: 'c' },
    { mcpConfig: '/mcp.json', finishHook: 'x', resume: 's1' }
  )
  it('is shut in, whatever the caller asked for', () => {
    expect(args).toEqual(expect.arrayContaining(['--restricted', '--safe-mode', '--no-chrome']))
    expect(args).toContain('--strict-mcp-config')
    expect(args.slice(-2)).toEqual(['--tools', 'Read,Edit,Write,Glob,Grep'])
    expect(args.join(' ')).not.toMatch(/bypassPermissions|mcp\.json|--add-dir|--mcp-config /)
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits')
    expect(args.slice(0, 2)).toEqual(['--resume', 's1'])
  })
  it('has no tool at all without the app', () => {
    expect(buildAgentArgs({ confined: 'chat' }).slice(-2)).toEqual(['--tools', ''])
  })
})
