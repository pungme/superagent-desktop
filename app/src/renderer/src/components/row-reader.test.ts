import { describe, expect, it, vi } from 'vitest'

// The chat's module listens on the window as it loads; nothing here draws.
vi.hoisted(() => {
  const g = globalThis as { window?: unknown }
  g.window ??= { addEventListener: () => undefined, removeEventListener: () => undefined, cove: {} }
})
const { readRows, rowReader } = await import('./EasyChat')

type Items = Parameters<typeof readRows>[0]

/** A made-up Conductor: people, notices, quiet checks, steps, refused and retried spawns, offline runs. */
function chat(turns: number): Items {
  const out: unknown[] = []
  let n = 0
  const msg = (role: string, text: string, more = {}): void =>
    void out.push({ kind: 'msg', msg: { id: `m${n}`, role, text, at: 1_790_000_000_000 + n++ * 60_000, ...more } })
  const tool = (name: string, more = {}): void =>
    void out.push({ kind: 'tool', tool: { id: `t${n++}`, name, detail: 'x', ...more } })
  const spawn = 'mcp__cove-browser__conductor_spawn_session'
  for (let i = 0; i < turns; i++) {
    msg('user', `Do thing ${i}`)
    tool('Bash')
    tool('Read')
    tool(spawn, { outcome: i % 5 ? 'ok' : 'failed', why: 'busy', ref: { title: `Job ${i % 7}`, chatId: i % 5 ? `c${i}` : undefined } })
    msg('assistant', `Done ${i}.`, { tokens: 10 })
    if (i % 3 === 0)
      for (let k = 0; k < 2; k++) {
        msg('user', '[Superagent] heartbeat: nothing happened for 10 min.', { source: 'superagent' })
        tool('Bash')
        msg('assistant', '[quiet]', { tokens: 5 })
      }
    if (i % 4 === 0)
      for (let k = 0; k < 3; k++) msg('assistant', "API Error: Can't reach the API server (ENOTFOUND)")
    if (i % 6 === 0) tool('mcp__cove-browser__agent_status', { agentStatus: { state: 'needs_you', ask: { question: `Which ${i}?`, options: [{ label: 'A' }, { label: 'B' }] } } })
    if (i % 9 === 0) out.push(out[out.length - 6])
  }
  return out as Items
}

describe('reading a chat in two parts', () => {
  it('draws the same rows as reading all of it, at every length', () => {
    const all = chat(60)
    const read = rowReader(40, 12)
    for (let n = 1; n <= all.length; n++) expect(read(all.slice(0, n))).toEqual(readRows(all.slice(0, n)))
  })

  it('keeps the settled rows as they are, so they are not drawn again', () => {
    const all = chat(60)
    const read = rowReader(40, 12)
    const a = read(all)
    const b = read([...all, { kind: 'msg', msg: { id: 'new', role: 'assistant', text: 'More' } }] as Items)
    const same = a.filter((r, i) => r === b[i]).length
    expect(same).toBeGreaterThan(a.length - 50)
  })

  it('reads again when an old message changed, went, or a later call retried an old one', () => {
    const all = chat(60)
    const read = rowReader(40, 12)
    read(all)
    const edited = all.map((it, i) =>
      i === 5 && it.kind === 'msg' ? { ...it, msg: { ...it.msg, text: 'edited' } } : it
    ) as Items
    expect(read(edited)).toEqual(readRows(edited))
    expect(read(all.slice(0, 30))).toEqual(readRows(all.slice(0, 30)))
    const retried = [
      ...all,
      { kind: 'tool', tool: { id: 'late', name: 'mcp__cove-browser__conductor_spawn_session', detail: '', outcome: 'ok', ref: { title: 'Job 5', chatId: 'late' } } }
    ] as Items
    read(all)
    expect(read(retried)).toEqual(readRows(retried))
  })

  // SA_TRANSCRIPT = a folder of real chats, each a JSON file of its items. Never in the repo.
  it.skipIf(!process.env.SA_TRANSCRIPT)('real chats: the same rows, and quickly', async () => {
    const { readFileSync, readdirSync } = await import('fs')
    const dir = process.env.SA_TRANSCRIPT!
    for (const name of readdirSync(dir)) {
      const items = JSON.parse(readFileSync(`${dir}/${name}`, 'utf8')) as Items
      const read = rowReader()
      for (const back of [900, 450, 120, 30, 3, 0]) {
        const part = items.slice(0, Math.max(1, items.length - back))
        expect(read(part)).toEqual(readRows(part))
      }
      const tokens = (f: (x: Items) => unknown): number => {
        const t = performance.now()
        for (let i = 0; i < 20; i++)
          f([...items, { kind: 'msg', msg: { id: 's', role: 'assistant', text: 'x'.repeat(i), streaming: true } }] as Items)
        return Math.round(((performance.now() - t) / 20) * 10) / 10
      }
      console.log(`ROWS ${name}: ${items.length} items, all ${tokens((x) => readRows(x))} ms, in parts ${tokens(read)} ms`)
    }
  })
})
