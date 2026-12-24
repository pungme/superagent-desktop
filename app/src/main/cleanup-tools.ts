import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { CleanupRun } from './cleanup-agent-core'

/**
 * The clean-up agent's own tool server: five tools, each taking ids from this run's list and nothing else. It
 * answers only while a run is open; the rest of the app's tools are not on it, and no other agent is given its
 * address (mcp.ts checks the token). What each tool accepts is in cleanup-agent-core.ts.
 */
export const CLEANUP_WS = '__cleanup__'
export const CLEANUP_TOOLS = ['list', 'look', 'clear', 'stop', 'ask'].map((t) => `mcp__cleanup__cleanup_${t}`)

let active: CleanupRun | null = null
export function openCleanupRun(run: CleanupRun | null): void {
  active = run
}

const said = (text: string): { content: { type: 'text'; text: string }[] } => ({ content: [{ type: 'text', text }] })

export function cleanupServer(): McpServer | null {
  const run = active
  if (!run) return null
  const server = new McpServer({ name: 'cleanup', version: '1.0.0' })
  const id = z.string().max(40).describe('The id at the start of its line in cleanup_list')
  server.registerTool(
    'cleanup_list',
    { description: 'Everything there is to look at, one per line: id | clear or ask | kind | size | name | facts.', inputSchema: {} },
    async () => said(run.list())
  )
  server.registerTool(
    'cleanup_look',
    { description: 'Names, sizes and dates inside one of them (never contents).', inputSchema: { id } },
    async (a) => said(await run.look(a.id))
  )
  server.registerTool(
    'cleanup_clear',
    { description: 'Clear one marked "clear" that is not a program. It is checked again first and may be left alone.', inputSchema: { id } },
    async (a) => said(await run.clear(a.id))
  )
  server.registerTool(
    'cleanup_stop',
    { description: 'Stop one program marked "clear". It is checked again first and may be left alone.', inputSchema: { id } },
    async (a) => said(await run.stop(a.id))
  )
  server.registerTool(
    'cleanup_ask',
    {
      description: 'Put up to 6 things marked "ask" to the person as one question. Call it once.',
      inputSchema: {
        items: z.array(z.object({ id, what: z.string().max(400).describe('One short plain sentence: what it is, and what happens if it goes') })).min(1).max(12)
      }
    },
    async (a) => said(run.ask(a.items))
  )
  return server
}
