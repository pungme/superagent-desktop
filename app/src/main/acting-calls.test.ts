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
    const run = noteActing(SEND, args('t1'), () => new Promise((r) => (finish = () => r(answer('Sent to #149.')))))
    expect(actingCall('t-never')).toBeUndefined()
    expect(actingCall('t1')).toEqual({})
    finish()
    expect(await run).toEqual(answer('Sent to #149.'))
    expect(actingCall('t1')).toEqual({ answer: 'Sent to #149.' })
  })
  it('keeps a failure as its answer, still throws it, and notes no other tool', async () => {
    await expect(noteActing(SEND, args('t2'), () => Promise.reject(new Error('gone')))).rejects.toThrow('gone')
    expect(actingCall('t2')).toEqual({ answer: 'failed: gone' })
    await noteActing('browser_click', args('t3'), async () => answer('ok'))
    expect(actingCall('t3')).toBeUndefined()
    expect(await noteActing(SEND, args(), async () => 1)).toBe(1)
  })
  it("gets Claude's call id through the real MCP server", async () => {
    const server = new McpServer({ name: 't', version: '1' })
    server.registerTool(SEND, { inputSchema: { text: z.string() } }, (...h: unknown[]) =>
      noteActing(SEND, h, async () => ({ content: [{ type: 'text' as const, text: 'Sent to #7.' }] }))
    )
    const client = new Client({ name: 'c', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    await client.callTool({ name: SEND, arguments: { text: 'Go' }, _meta: { 'claudecode/toolUseId': 'real-1' } })
    expect(actingCall('real-1')).toEqual({ answer: 'Sent to #7.' })
    await client.close()
  })
})
