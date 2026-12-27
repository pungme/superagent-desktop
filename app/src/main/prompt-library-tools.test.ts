import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

const h = vi.hoisted(() => ({ kv: new Map<string, string>(), sent: [] as string[] }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k),
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  kvDel: (k: string) => void h.kv.delete(k),
  kvByPrefix: (p: string) => new Map([...h.kv].filter(([k]) => k.startsWith(p)))
}))
vi.mock('./util', () => ({ broadcastToWindows: (c: string) => void h.sent.push(c) }))

import { EXAMPLES, MAX_TEXT } from '../shared/prompt-library'
import { listPrompts, promptLibraryBus, removePrompts, savePrompt } from './prompt-library'
import { registerPromptLibraryTools } from './prompt-library-tools'

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>

function makeTools(): Map<string, ToolHandler> {
  const handlers = new Map<string, ToolHandler>()
  const server = {
    registerTool: (name: string, _meta: unknown, fn: ToolHandler) => {
      handlers.set(name, fn)
    }
  } as unknown as McpServer
  registerPromptLibraryTools(server)
  return handlers
}

beforeEach(() => {
  h.kv.clear()
  h.sent.length = 0
})

describe('prompt library MCP tools', () => {
  it('lists and searches prompts without mutating the library', async () => {
    const tools = makeTools()
    const list = tools.get('app_prompts')!

    const all = await list({})
    expect(all.isError).toBeFalsy()
    expect(all.content[0].text).toContain(`${EXAMPLES.length} prompts in the prompt library`)
    expect(all.content[0].text).toContain('Several careful passes')
    expect(all.content[0].text).toContain('blanks: [what you want made]')

    const filtered = await list({ query: 'real cause', include_text: true })
    expect(filtered.isError).toBeFalsy()
    expect(filtered.content[0].text).toContain('1 prompt matching "real cause"')
    expect(filtered.content[0].text).toContain('Find the real cause')
    expect(filtered.content[0].text).toContain('Make it happen yourself first.')

    const none = await list({ query: 'nonexistent-xyz' })
    expect(none.isError).toBeFalsy()
    expect(none.content[0].text).toContain('No prompts match "nonexistent-xyz"')

    removePrompts(listPrompts().map((p) => p.id))
    const empty = await list({})
    expect(empty.content[0].text).toBe('The prompt library is empty.')
  })

  it('adds a named batch, notifies windows and phone bus, and avoids duplicates on retry', async () => {
    const tools = makeTools()
    const add = tools.get('app_prompts_add')!
    const list = tools.get('app_prompts')!

    const existing = savePrompt({ name: 'My existing prompt', text: 'Keep this untouched.' })
    expect(existing.ok).toBe(true)
    h.sent.length = 0

    const bus: number[] = []
    const onBus = (items: unknown[]): void => {
      bus.push(items.length)
    }
    promptLibraryBus.on('changed', onBus)

    const batch = [
      {
        name: 'Architecture map',
        text: 'Map the main modules of [repository] and explain how data flows between them.'
      },
      {
        name: 'Dead code sweep',
        text: 'Find unused exports, stale feature flags, and unreachable branches in [folder].'
      },
      {
        name: 'Test flake hunt',
        text: 'Inspect [test file] for timing assumptions and shared state that cause flakes.'
      }
    ]

    try {
      const first = await add({ prompts: batch })
      expect(first.isError).toBeFalsy()
      expect(first.content[0].text).toContain('Added 3 prompts to the prompt library')
      expect(first.content[0].text).toContain('nothing was sent or run')
      expect(first.content[0].text).toContain('Architecture map')
      expect(first.content[0].text).toContain('Dead code sweep')
      expect(first.content[0].text).toContain('Test flake hunt')
      expect(h.sent).toEqual(['prompt-library:changed'])
      expect(bus).toEqual([EXAMPLES.length + 4])

      // Retrying the exact same batch (plus one already-existing prompt) creates zero duplicates.
      h.sent.length = 0
      const retry = await add({
        prompts: [...batch, { name: 'Renamed duplicate', text: 'Keep this untouched.' }]
      })
      expect(retry.isError).toBeFalsy()
      expect(retry.content[0].text).toContain('No new prompts added')
      expect(retry.content[0].text).toContain('all 4 already exist')
      expect(retry.content[0].text).toContain('My existing prompt (already in library)')
      expect(h.sent).toEqual([])
      expect(listPrompts()).toHaveLength(EXAMPLES.length + 4)

      // Existing prompt kept its original name and text.
      const found = await list({ query: 'untouched' })
      expect(found.content[0].text).toContain('My existing prompt')
      expect(found.content[0].text).not.toContain('Renamed duplicate')
    } finally {
      promptLibraryBus.off('changed', onBus)
    }
  })

  it('rejects invalid entries cleanly without partial writes', async () => {
    const tools = makeTools()
    const add = tools.get('app_prompts_add')!
    const before = listPrompts()

    const bad = await add({
      prompts: [
        { name: 'Valid one', text: 'Good text' },
        { name: 'Blank one', text: '   ' }
      ]
    })
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toContain('Prompt 2 ("Blank one")')
    expect(listPrompts()).toEqual(before)

    const tooLong = await add({
      prompts: [{ name: 'Too big', text: 'x'.repeat(MAX_TEXT + 1) }]
    })
    expect(tooLong.isError).toBe(true)
    expect(tooLong.content[0].text).toContain('too long')
    expect(listPrompts()).toEqual(before)
  })
})
