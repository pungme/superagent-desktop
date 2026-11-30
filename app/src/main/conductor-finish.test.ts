import { describe, expect, it } from 'vitest'
import { createFinishReporter, FINISH_DEBOUNCE_MS, FINISH_HOLD_MS, FINISH_MAX_WAIT_MS } from './conductor-finish'
import type { FinishItem } from '../shared/conductor-finish'

/** A fake clock with timers, so the reporter runs without waiting. */
function rig(opts: { busy?: Set<string>; typing?: Set<string>; said?: Map<string, string[]>; again?: Set<string> } = {}) {
  let now = 1_000_000
  const timers: { at: number; f: () => void; id: number }[] = []
  let nextId = 1
  const sent: { chatId: string; text: string }[] = []
  const mains: Record<string, { workspaceId: string; mainChatId: string }> = {
    a1: { workspaceId: 'wepush', mainChatId: 'mainW' },
    a2: { workspaceId: 'wepush', mainChatId: 'mainW' },
    a3: { workspaceId: 'wepush', mainChatId: 'mainW' },
    s1: { workspaceId: 'superagent', mainChatId: 'mainS' }
  }
  const r = createFinishReporter({
    now: () => now,
    mainOf: (id) => mains[id] ?? null,
    isGenerating: (id) => !!opts.busy?.has(id),
    typing: (id) => !!opts.typing?.has(id),
    mainSaidSince: (id) => opts.said?.get(id) ?? [],
    workingAgain: (id) => !!opts.again?.has(id),
    send: async (chatId, text) => {
      sent.push({ chatId, text })
      return { ok: true }
    },
    setTimeout: (f, ms) => {
      const id = nextId++
      timers.push({ at: now + ms, f, id })
      return id
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((t) => t.id === id)
      if (i >= 0) timers.splice(i, 1)
    }
  })
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms
    for (;;) {
      timers.sort((x, y) => x.at - y.at)
      const t = timers[0]
      if (!t || t.at > end) break
      timers.shift()
      now = t.at
      t.f()
      await new Promise((res) => setImmediate(res))
    }
    now = end
  }
  return { r, sent, advance }
}

const fin = (chatId: string, over: Partial<FinishItem> = {}): FinishItem => ({
  chatId,
  title: `Agent ${chatId}`,
  ticket: Number(chatId.replace(/\D/g, '')) + 120,
  kind: 'done',
  reply: `Work of ${chatId} is finished and checked on dev.\n\nDONE`,
  images: [],
  at: 1_000_000,
  ...over
})

describe('finish reporter', () => {
  it('WD-231: a finish wakes Main on its own within seconds, no promise involved', async () => {
    const { r, sent, advance } = rig()
    r.add(fin('a3', { title: 'WD-231 Recommendation score badge', images: ['/wt/01-list.png'] }))
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0].chatId).toBe('mainW')
    expect(sent[0].text).toMatch(/^\[Superagent\] Finished: #123 "WD-231 Recommendation score badge" done/)
    expect(sent[0].text).toContain('![#123 WD-231 Recommendation score badge](/wt/01-list.png)')
  })

  it('agents finishing together become one message; other projects get their own', async () => {
    const { r, sent, advance } = rig()
    r.add(fin('a1'))
    await advance(2_000)
    r.add(fin('a2'))
    r.add(fin('s1'))
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent.map((s) => s.chatId).sort()).toEqual(['mainS', 'mainW'])
    const w = sent.find((s) => s.chatId === 'mainW')!.text
    expect(w).toMatch(/^\[Superagent\] Finished: 2 agents\./)
    expect(w).toContain('#121 "Agent a1"')
    expect(w).toContain('#122 "Agent a2"')
  })

  it('a stream of finishes still goes out by the max wait', async () => {
    const { r, sent, advance } = rig()
    for (let i = 0; i < 10; i++) {
      r.add(fin(i % 2 ? 'a1' : 'a2', { reply: `report ${i} done, checked.\n\nDONE` }))
      await advance(3_000)
      if (sent.length) break
    }
    expect(sent.length).toBe(1)
  })

  it('one report per agent per finish: the same finish twice is sent once', async () => {
    const { r, sent, advance } = rig()
    r.add(fin('a1'))
    await advance(FINISH_DEBOUNCE_MS)
    r.add(fin('a1'))
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
    // A new finish of the same agent (other words) is reported again.
    r.add(fin('a1', { reply: 'Second task finished too.\n\nDONE' }))
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(2)
  })

  it('two finishes of one agent in one batch: only the latest', async () => {
    const { r, sent, advance } = rig()
    r.add(fin('a1', { reply: 'first report\n\nDONE' }))
    r.add(fin('a1', { reply: 'second report\n\nDONE' }))
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('second report')
    expect(sent[0].text).not.toContain('first report')
  })

  it("waits while Main's turn runs or the person types, then drops what Main already said", async () => {
    const busy = new Set(['mainW'])
    const said = new Map<string, string[]>()
    const { r, sent, advance } = rig({ busy, said })
    r.add(fin('a1'))
    r.add(fin('a2'))
    await advance(FINISH_DEBOUNCE_MS + FINISH_HOLD_MS * 3)
    expect(sent).toHaveLength(0)
    expect(r.pending('wepush')).toBe(2)
    // Main's own turn told the person about #121 already.
    said.set('mainW', ['#121 Agent a1 is done: the badge is live on dev, here are the screenshots and the details of what changed.'])
    busy.clear()
    await advance(FINISH_HOLD_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toMatch(/Finished: #122 "Agent a2" done/)
    expect(sent[0].text).not.toContain('#121')
  })

  it('nothing goes when the person already gave the agent new work', async () => {
    const { r, sent, advance } = rig({ again: new Set(['a1']) })
    r.add(fin('a1'))
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(0)
    expect(r.pending()).toBe(0)
  })

  it('an agent with no Conductor is ignored', async () => {
    const { r, sent, advance } = rig()
    r.add(fin('lonely'))
    await advance(FINISH_MAX_WAIT_MS)
    expect(sent).toHaveLength(0)
  })
})
