import { describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { actingCall, noteActing } from './acting-calls'

const SEND = 'conductor_send_to_session'
const args = (id?: string): unknown[] => [{ ticket: 149 }, { _meta: id ? { 'claudecode/toolUseId': id } : {} }]
const answer = (text: string): { content: { type: string; text: string }[] } => ({ content: [{ type: 'text', text }] })

describe('which orders to agents really ran', () => {
  it('knows one that never came, one that is under way, and one that was answered', async () => {
    let finish = (): void => undefined
    const run = noteActing('c', SEND, args('t1'), () => new Promise((r) => (finish = () => r(answer('Sent to #149.')))))
    expect(actingCall('c', 't-never')).toEqual({ ran: 'never' })
    expect(actingCall('c', 't1')).toEqual({ ran: 'began' })
    finish()
    expect(await run).toEqual(answer('Sent to #149.'))
    expect(actingCall('c', 't1')).toEqual({ ran: 'done', answer: 'Sent to #149.' })
  })
  it('keeps a failure as its answer, still throws it, and notes no other tool', async () => {
    await expect(noteActing('c', SEND, args('t2'), () => Promise.reject(new Error('gone')))).rejects.toThrow('gone')
    expect(actingCall('c', 't2')).toEqual({ ran: 'failed', answer: 'gone' })
    await noteActing('c', 'browser_click', args('t3'), async () => answer('ok'))
    expect(actingCall('c', 't3')).toEqual({ ran: 'never' })
    expect(await noteActing('c', SEND, args(), async () => 1)).toBe(1)
  })
  it('an answer that says it failed is a failure, with its words', async () => {
    await noteActing('c', SEND, args('t4'), async () => ({ isError: true, ...answer('Not sent: the agent is gone') }))
    expect(actingCall('c', 't4')).toEqual({ ran: 'failed', answer: 'Not sent: the agent is gone' })
  })
  it('without proof it never says "never": a chat not heard from, or one call without an id, now or before', async () => {
    expect(actingCall('new', 'x')).toEqual({ ran: 'unknown' })
    expect(actingCall(undefined, 'x')).toEqual({ ran: 'unknown' })
    await noteActing('mixed', 'browser_click', args('t5'), async () => 1)
    await noteActing('mixed', 'permission_prompt', args(), async () => 1)
    expect(actingCall('mixed', 'x')).toEqual({ ran: 'never' })
    await noteActing('mixed', SEND, args(), async () => 1)
    await noteActing('mixed', SEND, args('t6'), async () => 1)
    expect(actingCall('mixed', 'x')).toEqual({ ran: 'unknown' })
  })
  it("gets Claude's call id through the real MCP server", async () => {
    const server = new McpServer({ name: 't', version: '1' })
    server.registerTool(SEND, { inputSchema: { text: z.string() } }, (...h: unknown[]) =>
      noteActing('m', SEND, h, async () => ({ content: [{ type: 'text' as const, text: 'Sent to #7.' }] }))
    )
    const client = new Client({ name: 'c', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    await client.callTool({ name: SEND, arguments: { text: 'Go' }, _meta: { 'claudecode/toolUseId': 'real-1' } })
    expect(actingCall('m', 'real-1')).toEqual({ ran: 'done', answer: 'Sent to #7.' })
    await client.close()
  })
})
