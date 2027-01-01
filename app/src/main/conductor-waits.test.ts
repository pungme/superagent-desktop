import { describe, expect, it } from 'vitest'
import { SOFT_RECHECK_MS, parseWait, type WaitFacts } from '../shared/agent-wait'
import {
  WAIT_KEY,
  checkWaits,
  noteWait,
  readWait,
  staleWaitLines,
  waitOverOf,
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
  it('#233: a wait on exact beta.90 reaching the Mac, once the Mac runs beta.90: card flagged, agent told once', async () => {
    const h = harness({ facts: { installed: '2.1.3-beta.90' } })
    noteWait(h.deps, 'c233', { text: '2.1.3-beta.90 (being prepared by #238) to reach your Mac' })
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
      /^- #233 "Cut CPU" waits on "2\.1\.3-beta\.90.*it already happened: this Mac runs 2\.1\.3-beta\.90.*Superagent told it\./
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
    noteWait(h.deps, 'a', { text: '2.1.3-beta.90 to reach your Mac' })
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

// WD-374 (2026-12-14): a dated time wait was "over" a day early and the agent was woken falsely.
describe('a dated time wait is not over before its day', () => {
  const said = Date.UTC(2026, 11, 14, 16, 32)
  const text = 'Prod digest runs 15 Dec 07:09 + 08:09 UTC — wake me after 08:30 UTC on 15 Dec'
  it('no wake on the 14th, a wake after 08:30 UTC on the 15th', async () => {
    const h = harness()
    h.at(said)
    noteWait(h.deps, 'wd374', { text })
    expect(readWait(h.deps, 'wd374')?.spec).toEqual({
      kind: 'time',
      until: '08:30',
      at: Date.UTC(2026, 11, 15, 8, 30)
    })
    h.at(said + 3 * 60_000)
    expect(await checkWaits(h.deps)).toEqual([])
    expect(h.sent).toEqual([])
    h.at(Date.UTC(2026, 11, 15, 8, 33))
    expect((await checkWaits(h.deps)).map((x) => x.did)).toEqual(['met', 'wake'])
  })
  it('an old wait wrongly marked over is opened again (no `at` yet)', async () => {
    const h = harness()
    h.kv.set(
      WAIT_KEY + 'wd374',
      JSON.stringify({
        spec: { kind: 'time', until: '08:30' },
        text,
        since: said,
        over: { what: 'it is past 08:30', stale: false, at: said + 5_000 },
        wokeAt: said + 5_000
      })
    )
    h.at(said + 10 * 60_000)
    await checkWaits(h.deps)
    const w = readWait(h.deps, 'wd374')!
    expect(w.over).toBeUndefined()
    expect(w.wokeAt).toBeUndefined()
    expect(h.sent).toEqual([])
  })
})

describe('an old wait that really is past stays over, with no second wake', () => {
  it('3 Dec wait for "4 Dec at 09:09 CET", looked at on 14 Dec', async () => {
    const h = harness()
    const said = Date.UTC(2026, 11, 3, 13, 4)
    h.kv.set(
      WAIT_KEY + 'old',
      JSON.stringify({
        spec: { kind: 'time', until: '09:09' },
        text: 'the Ingenia test cron run on 4 Dec at 09:09 CET, then your go for prod.',
        since: said,
        over: { what: 'it is past 09:09', stale: false, at: said + 5_000 },
        wokeAt: said + 5_000
      })
    )
    h.at(Date.UTC(2026, 11, 14, 19, 0))
    expect(await checkWaits(h.deps)).toEqual([])
    expect(h.sent).toEqual([])
    expect(readWait(h.deps, 'old')?.wokeAt).toBe(said + 5_000)
  })
})

describe('a wait replaced while its facts are read is not written back', () => {
  it('the newer wait stays', async () => {
    let swap: (() => void) | null = null
    const h = harness()
    h.kv.set(
      WAIT_KEY + 'a',
      JSON.stringify({ spec: { kind: 'time', until: '09:09' }, text: 'old at 09:09 on 4 Dec', since: 1 })
    )
    const facts = h.deps.facts
    h.deps.facts = async (id) => {
      swap?.()
      return facts(id)
    }
    swap = () => noteWait(h.deps, 'a', { text: 'Prod digest runs 15 Dec 07:09 + 08:09 UTC' })
    await checkWaits(h.deps)
    expect(readWait(h.deps, 'a')?.text).toBe('Prod digest runs 15 Dec 07:09 + 08:09 UTC')
  })
})

describe('exact desktop evidence replaces old inferred facts', () => {
  it('retracts a saved false release label offline without waking an agent', async () => {
    const h = harness()
    h.kv.set(
      WAIT_KEY + 'a',
      JSON.stringify({
        spec: { kind: 'release', product: 'desktop', version: '2.1.39-beta.1' },
        text: '2.1.39-beta.1 to be published',
        since: 1_000,
        over: { what: '2.1.39-beta.1 is out (this Mac runs 2.1.38)', stale: false, at: 1_000 },
        wokeAt: 1_000
      })
    )
    expect(waitOverOf(h.deps, 'a')).toBeUndefined()
    expect(staleWaitLines(h.deps, () => 'agent')).toEqual([])
    await checkWaits(h.deps)
    expect(readWait(h.deps, 'a')?.over).toBeUndefined()
    expect(staleWaitLines(h.deps, () => 'agent')).toEqual([])
    expect(h.sent).toEqual([])
  })
  it('a draft does not wake; publication wakes once, never while the agent is working', async () => {
    const publication = {
      repository: 'owner/desktop',
      version: '2.1.39-beta.1',
      state: 'draft' as 'draft' | 'published',
      checkedAt: 1_000,
      publishedAt: '2027-01-01T10:00:00Z',
      artifact: 'https://github.com/owner/desktop/releases/download/v2.1.39-beta.1/app.dmg'
    }
    let mayTell = false
    const h = harness({
      mayTell: () => mayTell,
      facts: { desktopRepository: 'owner/desktop', desktopRelease: publication }
    })
    noteWait(h.deps, 'a', { text: '2.1.39-beta.1 to be published' })
    await checkWaits(h.deps)
    expect(readWait(h.deps, 'a')?.over).toBeUndefined()
    publication.state = 'published'
    await checkWaits(h.deps)
    expect(readWait(h.deps, 'a')?.over?.what).toContain('was published in owner/desktop')
    expect(h.sent).toEqual([])
    mayTell = true
    const facts = h.deps.facts
    h.deps.facts = async (id) => {
      const current = await facts(id)
      return current ? { ...current, desktopRelease: null } : null
    }
    await checkWaits(h.deps)
    await checkWaits(h.deps)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).not.toContain('this Mac runs')
  })
  it('an iPhone version saved as a desktop one is read again, and its false label taken back', async () => {
    const h = harness({ facts: { installed: '1.0.5' } })
    const over = { what: '1.0.5 was published in owner/desktop', stale: false, at: 1_000 }
    for (const [id, spec] of [
      ['a', { kind: 'release', product: 'desktop', version: 'v1.0.5' }],
      ['b', { kind: 'person_action', what: 'x', version: '1.0.5' }]
    ] as const)
      h.kv.set(
        WAIT_KEY + id,
        JSON.stringify({ spec, text: 'TestFlight 1.0.5 to be published', since: 1_000, over })
      )
    expect(waitOverOf(h.deps, 'a')).toBeUndefined()
    await checkWaits(h.deps)
    for (const id of ['a', 'b']) {
      expect(readWait(h.deps, id)).toMatchObject({ spec: { product: 'ios', version: '1.0.5' } })
      expect(readWait(h.deps, id)?.over).toBeUndefined()
    }
    expect(h.sent).toEqual([])
  })

  const saved = (spec: object, text: string, more: object = {}): string =>
    JSON.stringify({ spec, text, since: 1_000, ...more })
  const label = { what: 'x', stale: false, at: 1_000 }

  it('a product the tool named is never overruled by the words; one it left out is read from them', async () => {
    const h = harness()
    const named = parseWait({ kind: 'release', product: 'desktop', version: '2.1.39' })!
    const open = parseWait({ kind: 'release', version: '1.0.5' })!
    const say = (): void => {
      noteWait(h.deps, 'a', { text: '2.1.39 to be published before the iPhone part', spec: named })
      noteWait(h.deps, 'b', { text: 'TestFlight 1.0.5 to be published', spec: open })
      noteWait(h.deps, 'c', { text: 'the release', spec: open })
    }
    say()
    await checkWaits(h.deps)
    h.at(5_000)
    say()
    const rows = ['a', 'b', 'c'].map((id) => readWait(h.deps, id))
    expect(rows.map((w) => w?.spec)).toEqual([
      { kind: 'release', product: 'desktop', version: '2.1.39' },
      { kind: 'release', product: 'ios', version: '1.0.5' },
      { kind: 'release', product: 'desktop', version: '1.0.5' }
    ])
    // Said again: the two hours run from the first time.
    expect(rows.map((w) => w?.since)).toEqual([1_000, 1_000, 1_000])
  })

  it('an old row is read again once and kept, its age with it', async () => {
    const h = harness()
    h.kv.set(
      WAIT_KEY + 'a',
      saved({ kind: 'release', product: 'desktop', version: '1.1.0' }, "Apple's review of 1.1.0")
    )
    h.at(5_000)
    await checkWaits(h.deps)
    expect(JSON.parse(h.kv.get(WAIT_KEY + 'a')!)).toMatchObject({
      spec: { product: 'ios', version: '1.1.0' },
      since: 1_000,
      settled: true
    })
  })

  it('a wait already told is not told again when today’s proof agrees, and is when it was wrong', async () => {
    const told = { over: label, wokeAt: 1_000 }
    const row = saved({ kind: 'release', product: 'ios', version: '233' }, 'TestFlight build 233', told)
    const right = harness({ facts: { testflightBuilt: [233] } })
    right.kv.set(WAIT_KEY + 'a', row)
    await checkWaits(right.deps)
    await checkWaits(right.deps)
    expect(right.sent).toEqual([])
    expect(waitOverOf(right.deps, 'a')?.what).toBe('Xcode Cloud finished TestFlight build 233')

    const facts: Partial<WaitFacts> = {}
    const wrong = harness()
    const base = wrong.deps.facts
    wrong.deps.facts = async (id) => ({ ...(await base(id))!, ...facts })
    wrong.kv.set(WAIT_KEY + 'a', row)
    await checkWaits(wrong.deps)
    expect(wrong.sent).toEqual([])
    facts.testflightBuilt = [233]
    await checkWaits(wrong.deps)
    await checkWaits(wrong.deps)
    expect(wrong.sent).toHaveLength(1)
  })

  it('a "verified" desktop label goes when the wait turns out to be the iPhone’s', async () => {
    const h = harness()
    h.kv.set(
      WAIT_KEY + 'a',
      saved({ kind: 'release', product: 'desktop', version: '1.0.5' }, 'TestFlight 1.0.5 to be published', {
        over: { ...label, exactEvidence: true },
        wokeAt: 1_000
      })
    )
    expect(waitOverOf(h.deps, 'a')).toBeUndefined()
    expect(staleWaitLines(h.deps, () => 'agent')).toEqual([])
    await checkWaits(h.deps)
    expect(readWait(h.deps, 'a')).not.toHaveProperty('over')
    expect(readWait(h.deps, 'a')).not.toHaveProperty('wokeAt')
    expect(h.sent).toEqual([])
  })
})
