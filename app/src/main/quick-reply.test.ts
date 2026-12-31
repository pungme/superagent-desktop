import { describe, expect, it } from 'vitest'
import { ORDER_LINE, ORDER_READ_LINE, ORDER_ROOM_LINE } from '../shared/quick-reply'
import { quickReply, type QuickDeps } from './quick-reply'

/** A clock of its own: `at` runs things at a time, `wait` moves it. */
function world(over: Partial<QuickDeps> & { after?: (t: number, w: ReturnType<typeof world>) => void } = {}) {
  const w = {
    t: 0,
    log: [] as string[],
    settled: false,
    compacting: false,
    step: true,
    unread: true,
    newer: false,
    reply: (ms: number, x: string | null): Promise<string | null> => {
      const due = w.t + ms
      return new Promise((r) => w.timers.push({ due, go: () => r(x) }))
    },
    timers: [] as { due: number; go: () => void }[],
    deps: {} as QuickDeps
  }
  w.deps = {
    message: 'do you need cloudflare account?',
    opens: false,
    live: () => '',
    saved: () => 'saved',
    side: () => (w.log.push('side'), w.reply(900, 'ANSWER\nNo.')),
    oneShot: () => (w.log.push('shot'), w.reply(2000, 'ANSWER\nNo, saved.')),
    state: () => ({ compacting: w.compacting, step: w.step }),
    settled: () => w.settled,
    newer: () => w.newer,
    resend: async (note, shown) => {
      if (!w.unread) return false
      shown()
      w.log.push(`resend ${note.length > 0}`)
      return true
    },
    tell: () => w.log.push('tell'),
    show: (_q, text) => w.log.push(`show ${text}`),
    now: () => w.t,
    wait: async (ms) => {
      w.t += ms
      over.after?.(w.t, w)
      for (const x of w.timers.splice(0)) if (x.due <= w.t) x.go()
      else w.timers.push(x)
      await new Promise((r) => setImmediate(r))
    },
    ...over
  }
  return w
}

describe('a quick reply beside the running turn', () => {
  it('in a step: asked on the side, shown, and the message goes back with the note', async () => {
    const w = world()
    expect(await quickReply(w.deps)).toBe('resent')
    expect(w.log).toEqual(['side', 'show No.', 'resend true'])
    expect(w.t).toBeLessThan(1500)
  })
  it('while it makes room: the saved conversation is asked at once, the side not at all', async () => {
    const w = world()
    w.compacting = true
    expect(await quickReply(w.deps)).toBe('resent')
    expect(w.log[0]).toBe('shot')
    expect(w.log).not.toContain('side')
  })
  it('a side question that a compaction holds back gets company, and only one answer is shown', async () => {
    const w = world({ after: (t, x) => void (x.compacting = t > 400) })
    w.deps.side = () => (w.log.push('side'), w.reply(5000, 'ANSWER\nLate.'))
    await quickReply(w.deps)
    expect(w.log.filter((l) => l.startsWith('show'))).toEqual(['show No, saved.'])
  })
  it('a side question that cannot answer: the saved conversation is asked', async () => {
    const w = world({ side: async () => null })
    expect(await quickReply(w.deps)).toBe('resent')
    expect(w.log).toContain('show No, saved.')
  })
  it('nothing is shown when the turn spoke first, or when both have nothing', async () => {
    const w = world({ after: (t, x) => void (x.settled = t > 500) })
    expect(await quickReply(w.deps)).toBe('turn')
    expect(w.log).toEqual(['side'])
    const n = world({ side: async () => null, oneShot: async () => 'I did it.' })
    expect(await quickReply(n.deps)).toBe('none')
    expect(n.log).toEqual([])
  })
  it('read already: the turn’s own words win while it thinks', async () => {
    const w = world({ after: (t, x) => void (x.settled = t > 6000) })
    w.unread = w.step = false
    expect(await quickReply(w.deps)).toBe('turn')
    expect(w.log).toEqual(['side'])
  })
  it('read already and then a step: shown, and the turn is told', async () => {
    const w = world({ after: (t, x) => void (x.step = t > 3000) })
    w.unread = w.step = false
    expect(await quickReply(w.deps)).toBe('told')
    expect(w.log).toEqual(['side', 'show No.', 'tell'])
  })
  it('never both while the side question is about to answer: it takes up to five seconds', async () => {
    const w = world()
    w.deps.side = () => (w.log.push('side'), w.reply(5000, 'ANSWER\nNo.'))
    await quickReply(w.deps)
    expect(w.log).toEqual(['side', 'show No.', 'resend true'])
  })
  it('a message that began the turn never costs a reread of the whole conversation', async () => {
    const w = world({ opens: true })
    w.unread = false
    w.compacting = true
    await quickReply(w.deps)
    w.compacting = false
    await quickReply(w.deps)
    expect(w.log).not.toContain('side')
  })
  it('thanks: nothing is said, and nothing written again', async () => {
    const w = world({ side: async () => 'NOTHING' })
    expect(await quickReply(w.deps)).toBe('nothing')
    expect(w.log).toEqual([])
  })
  it('read already, and the person wrote again: that one is next', async () => {
    const w = world({ after: (t, x) => void (x.newer = t > 2000) })
    w.unread = w.step = false
    expect(await quickReply(w.deps)).toBe('none')
    expect(w.t).toBeLessThan(2500)
  })
  it('an order: received, never done; not said to a turn that began with it, unless that makes room', async () => {
    const side = async (): Promise<string> => 'ORDER\nDone, deleted.'
    const a = world({ side })
    a.step = false
    await quickReply(a.deps)
    expect(a.log[0]).toBe(`show ${ORDER_LINE}`)
    const b = world({ side })
    b.unread = false
    await quickReply(b.deps)
    expect(b.log).toEqual([`show ${ORDER_READ_LINE}`, 'tell'])
    const c = world({ oneShot: side, opens: true })
    c.unread = false
    expect(await quickReply(c.deps)).toBe('none')
    const d = world({ oneShot: side, opens: true })
    d.unread = false
    d.compacting = true
    await quickReply(d.deps)
    expect(d.log).toEqual([`show ${ORDER_ROOM_LINE}`, 'tell'])
  })
  it('making room some steps into the turn: a question that began it is answered, an order at work is not greeted', async () => {
    for (const [says, shown] of [['ANSWER\nNo.', true], ['ORDER', false], ['UNSURE', false]] as const) {
      const w = world({ opens: true, working: () => true, oneShot: async () => says })
      w.compacting = true
      w.unread = false
      await quickReply(w.deps)
      expect(w.log.some((l) => l.startsWith('show'))).toBe(shown)
    }
  })
})
