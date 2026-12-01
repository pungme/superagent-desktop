import { describe, expect, it } from 'vitest'
import { SOFT_RECHECK_MS, type WaitFacts } from '../shared/agent-wait'
import {
  WAIT_KEY,
  checkWaits,
  noteWait,
  readWait,
  staleWaitLines,
  type WaitDeps
} from './conductor-waits'

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function harness(opts: Omit<Partial<WaitDeps>, 'facts'> & { facts?: Partial<WaitFacts> } = {}) {
  const { facts: factsOver, ...over } = opts
  const kv = new Map<string, string>()
  const sent: { chatId: string; text: string }[] = []
  let now = 1_000
  const deps: WaitDeps = {
    kvGet: (k) => kv.get(k),
    kvSet: (k, v) => void kv.set(k, v),
    kvDel: (k) => void kv.delete(k),
    kvByPrefix: (p) =>
      [...kv].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value })),
    now: () => now,
    facts: async () => ({
      now,
      agent: () => 'working',
      desktopTags: ['v2.1.3-beta.89', 'v2.1.3-beta.90'],
      testflight: 240,
      installed: '2.1.3-beta.88',
      ...factsOver
    }),
    mayTell: () => true,
    gone: () => false,
    send: async (chatId, text) => {
      sent.push({ chatId, text })
      return { ok: true }
    },
    changed: () => undefined,
    ...over
  }
  return { kv, sent, deps, at: (ms: number) => (now = ms) }
}

describe('Superagent re-checks open waits', () => {
  it('#233: a wait on beta.89 reaching the Mac, once the Mac runs beta.90: card flagged, agent told once', async () => {
    const h = harness({ facts: { installed: '2.1.3-beta.90' } })
    noteWait(h.deps, 'c233', { text: 'beta.89 (being prepared by #238) to reach your Mac' })
    expect(await checkWaits(h.deps)).toEqual([
      { chatId: 'c233', did: 'met' },
      { chatId: 'c233', did: 'wake' }
    ])
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).toMatch(
      /^\[Conductor\] What you waited for happened: this Mac runs 2\.1\.3-beta\.90/
    )
    expect(readWait(h.deps, 'c233')?.over?.stale).toBe(false)
    expect(await checkWaits(h.deps)).toEqual([])
    expect(h.sent).toHaveLength(1)
    expect(staleWaitLines(h.deps, () => '#233 "Cut CPU"')[0]).toMatch(
      /^- #233 "Cut CPU" waits on "beta\.89.*it already happened: this Mac runs 2\.1\.3-beta\.90.*Superagent told it\./
    )
  })

  it('a wait on an agent that was closed unfinished is stale', async () => {
    const h = harness({ facts: { agent: () => 'closed' } })
    noteWait(h.deps, 'a', { text: 'x', spec: { kind: 'agent', agent: '238' } })
    await checkWaits(h.deps)
    expect(readWait(h.deps, 'a')?.over).toMatchObject({ stale: true, what: '#238 is closed' })
    expect(h.sent[0].text).toMatch(/can no longer happen as you wrote it: #238 is closed/)
  })

  it('an open wait is left alone; it is checked again on the next look', async () => {
    const h = harness()
    noteWait(h.deps, 'a', {
      text: 'x',
      spec: { kind: 'release', product: 'desktop', version: 'beta.91' }
    })
    expect(await checkWaits(h.deps)).toEqual([])
    expect(h.sent).toEqual([])
  })

  it('no note while the agent works, has a hand mark or asks the person: it waits for the next look', async () => {
    let may = false
    const h = harness({ facts: { installed: '2.1.3-beta.90' }, mayTell: () => may })
    noteWait(h.deps, 'a', { text: 'beta.89 to reach your Mac' })
    await checkWaits(h.deps)
    expect(h.sent).toEqual([])
    expect(readWait(h.deps, 'a')?.over).toBeTruthy()
    may = true
    await checkWaits(h.deps)
    expect(h.sent).toHaveLength(1)
  })

  it('a free-text wait gets one "still waiting?" after 2 h, to the agent', async () => {
    const h = harness()
    noteWait(h.deps, 'a', { text: 'a reply from Zoltan' })
    await checkWaits(h.deps)
    expect(h.sent).toEqual([])
    h.at(1_000 + SOFT_RECHECK_MS)
    await checkWaits(h.deps)
    expect(h.sent.map((s) => s.text)).toEqual([
      expect.stringMatching(/^\[Conductor\] Still waiting on a reply from Zoltan\?/)
    ])
    h.at(1_000 + SOFT_RECHECK_MS * 3)
    await checkWaits(h.deps)
    expect(h.sent).toHaveLength(1)
  })

  it('the same wait said again keeps its age and marks; a new one starts fresh; no wait clears it', () => {
    const h = harness()
    noteWait(h.deps, 'a', { text: 'beta.91 to be published' })
    const first = readWait(h.deps, 'a')!
    h.at(50_000)
    noteWait(h.deps, 'a', { text: 'beta.91 to be published (still)' })
    expect(readWait(h.deps, 'a')!.since).toBe(first.since)
    noteWait(h.deps, 'a', { text: '#240 to finish' })
    expect(readWait(h.deps, 'a')!.since).toBe(50_000)
    noteWait(h.deps, 'a', null)
    expect(h.kv.has(WAIT_KEY + 'a')).toBe(false)
  })

  it('a closed or deleted agent’s wait goes', async () => {
    const h = harness({ gone: () => true })
    noteWait(h.deps, 'a', { text: 'x' })
    expect(await checkWaits(h.deps)).toEqual([{ chatId: 'a', did: 'gone' }])
    expect(h.kv.size).toBe(0)
  })
})
