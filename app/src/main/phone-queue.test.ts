import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as q from './phone-queue'

/** A chat whose agent is picked by `stored`, as `chats.provider` is. */
let rows: { id: string; text: string }[]
let sent: { to: string; text: string; session: string }[]
let stored: string
let working: boolean
let live: Set<string>
let folding: boolean
let n: number
let onSend: ((session: string) => void) | null
let refuse: boolean

const flush = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
/** A turn ends. */
const end = (): void => {
  working = false
  q.idle('c')
}
/** What stopAgent does to a running turn. */
const cut = (session: string): void => {
  live.delete(session)
  end()
  q.ended(session, 'cut')
}

beforeEach(() => {
  vi.useFakeTimers()
  q._resetPhoneQueueForTests()
  rows = [{ id: 'r1', text: 'queued' }]
  sent = []
  stored = 'codex'
  working = true
  live = new Set(['old'])
  folding = false
  n = 0
  onSend = null
  refuse = false
  q.setPhoneQueueDeps({
    rows: () => [...rows],
    remove: (_c, id) => void (rows = rows.filter((r) => r.id !== id)),
    generating: () => working,
    settling: () => null,
    send: async (_c, row) => {
      if (refuse) return false
      const session = `s${++n}`
      live.add(session)
      sent.push({ to: stored, text: row.text, session })
      working = true
      q.turnStarted('c')
      onSend?.(session)
      return session
    },
    live: (id) => live.has(id),
    folding: () => folding
  })
})
afterEach(() => {
  q.setPhoneQueueDeps(null)
  vi.useRealTimers()
})

describe('a phone’s queued message', () => {
  it('goes to the newly picked agent: never from inside the stop, before the choice is stored', async () => {
    cut('old')
    expect(sent).toEqual([])
    stored = 'claude'
    await flush()
    expect(sent.map((s) => s.to)).toEqual(['claude'])
  })

  it('waits for a replacement that takes its time, and for the turn that one starts', async () => {
    const release = q.hold('c')
    cut('old')
    await flush(10_000)
    expect(sent).toEqual([])
    working = true
    release()
    await flush(10_000)
    expect(sent).toEqual([])
    end()
    await flush()
    expect(sent).toHaveLength(1)
  })

  it('still goes when the message that stopped the agent then failed', async () => {
    const release = q.hold('c')
    cut('old')
    release()
    await flush()
    expect(sent).toHaveLength(1)
  })

  it('keeps its row until the agent shows it has it', async () => {
    end()
    await flush()
    expect(rows).toHaveLength(1)
    folding = true
    q.heard('s1')
    await flush()
    expect(rows).toHaveLength(1)
    folding = false
    q.heard('s1')
    await flush()
    expect(rows).toEqual([])
    expect(sent).toHaveLength(1)
  })

  it('switched twice quickly: the agent cut before it had it leaves it to the last one', async () => {
    cut('old')
    stored = 'claude'
    await flush()
    cut('s1')
    stored = 'antigravity'
    await flush()
    expect(sent.map((s) => s.to)).toEqual(['claude', 'antigravity'])
    q.heard('s2')
    await flush()
    expect(rows).toEqual([])
  })

  it('is not sent for ever to an agent that cannot start', async () => {
    end()
    await flush()
    live.delete('s1')
    end()
    q.ended('s1', 'died')
    await flush(60_000)
    expect(sent).toHaveLength(1)
    expect(rows).toHaveLength(1)
    end() // the next turn's end
    await flush()
    expect(sent).toHaveLength(2)
  })

  it('stays when it is refused', async () => {
    refuse = true
    end()
    await flush()
    expect(rows).toHaveLength(1)
  })

  it('gives a window time to start its own agent and send first', async () => {
    q.windowRestarts('c')
    cut('old')
    await flush(q.WINDOW_GRACE_MS - 1)
    expect(sent).toEqual([])
    await flush(1)
    expect(sent).toHaveLength(1)
  })

  it('waits out a reset, then goes after the turn that carried on', async () => {
    q.park('c')
    end()
    await flush(3_600_000)
    expect(sent).toEqual([])
    working = true
    q.turnStarted('c')
    end()
    await flush()
    expect(sent).toHaveLength(1)
  })

  it('is not sent twice when the limit recovery sends it again itself', async () => {
    let release = (): void => {}
    onSend = () => {
      q.carriedOn('c')
      release = q.hold('c')
    }
    end()
    await flush()
    expect(rows).toEqual([])
    cut('s1')
    release()
    await flush(60_000)
    expect(sent).toHaveLength(1)
  })

  it('stays queued after a Stop, and when the app quits', async () => {
    end()
    q.keep('c')
    await flush(60_000)
    end()
    q.stopPhoneQueue()
    await flush(60_000)
    expect(sent).toEqual([])
    expect(rows).toHaveLength(1)
  })

  it('stays queued over a typed "stop" and the turn that answers it, and goes after the next one', async () => {
    q.keepPastAnswer('c')
    working = false
    q.keep('c') // the cut turn's end
    working = true
    q.turnStarted('c')
    end()
    await flush(10_000)
    expect(sent).toEqual([])
    working = true
    q.turnStarted('c')
    end()
    await flush()
    expect(sent.map((s) => s.text)).toEqual(['queued'])
  })

  it('goes out in order, and one queued meanwhile goes behind', async () => {
    rows.push({ id: 'r2', text: 'second' })
    end()
    expect(q.onItsWay('c')).toBe(true)
    await flush()
    rows.push({ id: 'r3', text: 'third' })
    for (const s of ['s1', 's2', 's3']) {
      q.heard(s)
      await flush()
    }
    expect(sent.map((s) => s.text)).toEqual(['queued', 'second', 'third'])
    expect(rows).toEqual([])
  })
})
