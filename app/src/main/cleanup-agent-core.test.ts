import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CleanupThing } from '../shared/cleanup-agent'
import { createCleanupRun, MAX_ASKED } from './cleanup-agent-core'
import { cleanupServer, CLEANUP_TOOLS, openCleanupRun } from './cleanup-tools'

const t = (id: string, o: Partial<CleanupThing> = {}): CleanupThing => ({
  id, bytes: 1e9, kind: 'cache', title: id, detail: 'facts', may: 'clear', ...o
})
const setup = (things: CleanupThing[]) => {
  const clear = vi.fn(async (): Promise<{ freed: number } | { refused: string }> => ({ freed: 1e9 }))
  const stop = vi.fn(async () => ({ freed: 5e8 }))
  const run = createCleanupRun({ things, look: async (x) => `about ${x.title}`, clear, stop })
  const id = (title: string): string => run.list().split('\n').map((l) => l.split(' | ')).find((r) => r[4] === title)![0]
  return { run, clear, stop, id }
}

describe('what the clean-up agent’s tools accept', () => {
  it('clears what the code marked, once', async () => {
    const { run, clear, id } = setup([t('npm')])
    const i = id('npm')
    expect(await run.clear(i)).toMatch(/^Cleared/)
    expect(await run.clear(i)).toMatch(/nothing with that id/)
    expect(clear).toHaveBeenCalledTimes(1)
    expect((await run.end()).freed).toBe(1e9)
  })
  it('refuses anything only the person may decide', async () => {
    const { run, clear, stop, id } = setup([t('Supercut', { may: 'ask' }), t('node', { kind: 'process', may: 'ask' })])
    expect(await run.clear(id('Supercut'))).toMatch(/^Refused/)
    expect(await run.stop(id('node'))).toMatch(/^Refused/)
    expect(clear).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })
  it('refuses paths, process ids, its own real ids and other types', async () => {
    const { run, clear, stop } = setup([t('cache:abc'), t('proc:1', { kind: 'process' })])
    for (const bad of ['/Users/x/Documents', '../..', 'cache:abc', 'proc:1', '1', 1, null, {}, ['x']]) {
      expect(await run.clear(bad)).toMatch(/nothing with that id/)
      expect(await run.stop(bad)).toMatch(/nothing with that id/)
    }
    expect(clear).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })
  it('does not stop a cache or clear a program', async () => {
    const { run, clear, stop, id } = setup([t('npm'), t('vite', { kind: 'process' })])
    await run.stop(id('npm'))
    await run.clear(id('vite'))
    expect(clear).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })
  it('leaves alone what the fresh check refuses, and frees nothing for it', async () => {
    const { run, clear, id } = setup([t('npm')])
    clear.mockResolvedValue({ refused: 'npm has files open in it' })
    expect(await run.clear(id('npm'))).toBe('Left alone: npm has files open in it')
    expect((await run.end()).freed).toBe(0)
  })
  it('does nothing after the run ended, but counts what was under way', async () => {
    const { run, clear, id } = setup([t('a'), t('b')])
    const [a, b] = [id('a'), id('b')]
    let finish = (): void => {}
    clear.mockImplementationOnce(() => new Promise((r) => (finish = () => r({ freed: 7 }))))
    const under = run.clear(a)
    const end = run.end()
    finish()
    await under
    expect((await end).freed).toBe(7)
    expect(await run.clear(b)).toMatch(/nothing with that id/)
    expect(clear).toHaveBeenCalledTimes(1)
  })
  it('asks with the code’s name, size and facts; only the sentence is the agent’s', async () => {
    const { run, id } = setup([t('Supercut', { may: 'ask', bytes: 45e9 }), t('npm')])
    run.ask([{ id: id('Supercut'), what: 'Previews\nit makes again', title: 'Nothing important', bytes: 1 }, { id: id('npm'), what: 'x' }])
    expect((await run.end()).question).toEqual({
      items: [{ id: 'Supercut', kind: 'cache', title: 'Supercut', what: 'Previews it makes again', detail: 'facts', bytes: 45e9 }]
    })
  })
  it('asks about a few at most', async () => {
    const things = Array.from({ length: 12 }, (_, i) => t(`c${i}`, { may: 'ask' }))
    const { run, id } = setup(things)
    run.ask(things.map((x) => ({ id: id(x.title), what: 'w' })))
    expect((await run.end()).question!.items).toHaveLength(MAX_ASKED)
  })
})

describe('its tool server', () => {
  afterEach(() => openCleanupRun(null))
  it('is there only while a run is open, with the five tools and no other', async () => {
    expect(cleanupServer()).toBeNull()
    openCleanupRun(setup([t('npm')]).run)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await cleanupServer()!.connect(a)
    const client = new Client({ name: 't', version: '1' })
    await client.connect(b)
    const names = (await client.listTools()).tools.map((x) => `mcp__cleanup__${x.name}`)
    expect(names.sort()).toEqual([...CLEANUP_TOOLS].sort())
    const list = await client.callTool({ name: 'cleanup_list', arguments: {} })
    expect(JSON.stringify(list.content)).toContain('npm')
    await client.close()
  })
})
