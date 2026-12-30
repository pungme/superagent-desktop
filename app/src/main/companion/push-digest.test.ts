import { describe, it, expect } from 'vitest'
import { createPushDigest } from './push-digest'
import type { DigestPush, Moment } from '../../shared/push-digest'

function harness() {
  let t = 0
  const timers: { at: number; fn: () => void; id: number }[] = []
  let n = 0
  const sent: { ws: string; push: DigestPush }[] = []
  const saidLog: string[][] = []
  const failed: { ws: string; push: DigestPush }[] = []
  const ok = { value: true }
  const d = createPushDigest({
    send: (ws, push, said) => {
      if (!ok.value) {
        failed.push({ ws, push })
        return false
      }
      sent.push({ ws, push })
      saidLog.push(said.map((m) => m.line))
      return true
    },
    now: () => t,
    setTimer: (fn, ms) => {
      const id = ++n
      timers.push({ at: t + ms, fn, id })
      return id
    },
    clearTimer: (id) => {
      const i = timers.findIndex((x) => x.id === id)
      if (i >= 0) timers.splice(i, 1)
    },
    gatherMs: 6_000,
    minGapMs: 45_000
  })
  const advance = (ms: number): void => {
    t += ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > t) break
      timers.shift()
      next.fn()
    }
  }
  const mo = (o: Partial<Moment> & Pick<Moment, 'kind' | 'line' | 'chatId'>): Moment => ({
    at: t,
    ...o
  })
  return { d, sent, saidLog, failed, ok, advance, mo }
}

describe('createPushDigest', () => {
  it('three finishes in one project within seconds are ONE push (the 2026-12-19 lock screen)', () => {
    const { d, sent, advance, mo } = harness()
    d.note('wepush', mo({ kind: 'report', line: 'Shipped A.', chatId: 'a' }))
    advance(1_000)
    d.note('wepush', mo({ kind: 'ask', line: 'Release it?', chatId: 'b' }))
    advance(1_000)
    d.note('wepush', mo({ kind: 'report', line: 'Shipped C.', chatId: 'c' }))
    expect(sent).toHaveLength(0)
    advance(6_000)
    expect(sent).toHaveLength(1)
    expect(sent[0].push.title).toBe('Needs you')
    expect(sent[0].push.body).toBe('Release it?\nAlso 2 updates.')
  })

  it("an agent's question and its Conductor's copy of it are one line and one answer", () => {
    const h = harness()
    h.d.note('w', h.mo({ kind: 'ask', chatId: 'a', line: 'Merge it?', about: 'Header' }))
    h.d.note('w', h.mo({ kind: 'ask', chatId: 'main', line: 'Merge it?' }))
    h.advance(6_000)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].push).toMatchObject({ chatId: 'a', body: 'Header: Merge it?' })
    h.d.answered('a')
    expect(h.d.pending('w')).toEqual([])
  })

  it('projects push separately', () => {
    const { d, sent, advance, mo } = harness()
    d.note('wepush', mo({ kind: 'ask', line: 'Q1?', chatId: 'a' }))
    d.note(
      'opencrew',
      mo({ kind: 'report', line: 'The SEO change failed its review.', chatId: 'b' })
    )
    advance(6_000)
    expect(sent.map((s) => s.ws).sort()).toEqual(['opencrew', 'wepush'])
  })

  it('a second moment soon after waits out the gap, and the next push says both', () => {
    const { d, sent, advance, mo } = harness()
    d.note('w', mo({ kind: 'ask', line: 'Q1?', chatId: 'a' }))
    advance(6_000)
    expect(sent).toHaveLength(1)
    advance(4_000)
    d.note('w', mo({ kind: 'ask', line: 'Q2?', chatId: 'b' }))
    advance(10_000)
    expect(sent).toHaveLength(1)
    advance(35_000)
    expect(sent).toHaveLength(2)
    expect(sent[1].push.title).toBe('Needs you · 2 questions')
    // The earlier question is counted, not repeated.
    expect(sent[1].push.body).toBe('Q2?\n1 earlier question is still open.')
  })

  it('an answered question leaves; opening the phone clears what waited', () => {
    const { d, sent, advance, mo } = harness()
    d.note('w', mo({ kind: 'ask', line: 'Q1?', chatId: 'a' }))
    d.note('w', mo({ kind: 'report', line: 'R.', chatId: 'b' }))
    d.answered('a')
    expect(d.pending('w').map((m) => m.chatId)).toEqual(['b'])
    d.seen()
    expect(d.pending('w')).toEqual([])
    advance(60_000)
    expect(sent).toHaveLength(0)
  })

  it('nothing left by the time the window ends: nothing is sent', () => {
    const { d, sent, advance, mo } = harness()
    d.note('w', mo({ kind: 'ask', line: 'Q1?', chatId: 'a' }))
    d.answered('a')
    advance(60_000)
    expect(sent).toHaveLength(0)
  })

  it('the same chat finishing again replaces its own line, not adds one', () => {
    const { d, sent, advance, mo } = harness()
    d.note('w', mo({ kind: 'report', line: 'Old.', chatId: 'a' }))
    d.note('w', mo({ kind: 'report', line: 'New.', chatId: 'a' }))
    advance(6_000)
    expect(sent[0].push.body).toBe('New.')
  })

  it('the same news again from the same chat is not pushed twice', () => {
    const { d, sent, advance, mo } = harness()
    d.note('w', mo({ kind: 'report', line: '2.1.36 beta is out.', chatId: 'a' }))
    advance(6_000)
    d.note('w', mo({ kind: 'report', line: '2.1.36 beta is out.', chatId: 'a' }))
    advance(60_000)
    expect(sent).toHaveLength(1)
  })

  it('two agents that ask the same words are two questions', () => {
    const h = harness()
    h.d.note('w', h.mo({ kind: 'ask', chatId: 'a', line: 'Merge it?', about: 'Header' }))
    h.d.note('w', h.mo({ kind: 'ask', chatId: 'b', line: 'Merge it?', about: 'Footer' }))
    expect(h.d.pending('w')).toHaveLength(2)
    h.advance(6_000)
    const n = h.sent.length
    // Neither buzzes again for the words it already said.
    h.d.note('w', h.mo({ kind: 'ask', chatId: 'a', line: 'Merge it?', about: 'Header' }))
    h.advance(60_000)
    expect(h.sent).toHaveLength(n)
  })
  it('the Conductor raising the same question again in a later turn does not buzz again', () => {
    const { d, sent, advance, mo } = harness()
    d.note('w', mo({ kind: 'ask', line: 'Merge 365 into main?', chatId: 'main' }))
    advance(6_000)
    d.note('w', mo({ kind: 'ask', line: 'Deploy the landing?', chatId: 'solo' }))
    advance(60_000)
    d.note('w', mo({ kind: 'ask', line: 'Merge 365 into main?', chatId: 'main' }))
    advance(120_000)
    expect(sent.map((s) => s.push.body)).toEqual([
      'Merge 365 into main?',
      'Deploy the landing?\n1 earlier question is still open.'
    ])
    // Not even after the person wrote in that chat (it may have been about something else).
    d.answered('main')
    d.note('w', mo({ kind: 'ask', line: 'Merge 365 into main?', chatId: 'main' }))
    advance(120_000)
    expect(sent).toHaveLength(2)
    // A different question from it is news.
    d.note('w', mo({ kind: 'ask', line: 'Merge 366 into main?', chatId: 'main' }))
    advance(120_000)
    expect(sent).toHaveLength(3)
  })

  it('send gets exactly the moments a push carries for the first time (what may be marked delivered)', () => {
    const { d, saidLog, advance, mo } = harness()
    d.note('w', mo({ kind: 'ask', line: 'Q1?', chatId: 'a' }))
    advance(6_000)
    d.note('w', mo({ kind: 'report', line: 'Shipped.', chatId: 'b' }))
    advance(60_000)
    expect(saidLog).toEqual([['Q1?'], ['Shipped.']])
  })

  it('a push that could not go out counts as nothing: the same news later is sent, then a real repeat is not', () => {
    const { d, sent, failed, ok, advance, mo } = harness()
    ok.value = false // no phone to send to (or no key)
    d.note('w', mo({ kind: 'report', line: 'Build 263 is on TestFlight.', chatId: 'main' }))
    d.note('w', mo({ kind: 'ask', line: 'Release 2.1.36 as a beta?', chatId: 'solo' }))
    advance(6_000)
    expect(failed).toHaveLength(1)
    expect(sent).toHaveLength(0)
    ok.value = true
    // The same notice and question again: still news, because no phone heard them.
    d.note('w', mo({ kind: 'report', line: 'Build 263 is on TestFlight.', chatId: 'main' }))
    d.note('w', mo({ kind: 'ask', line: 'Release 2.1.36 as a beta?', chatId: 'solo' }))
    advance(6_000)
    expect(sent).toHaveLength(1)
    expect(sent[0].push.title).toBe('Needs you')
    expect(sent[0].push.body).toBe('Release 2.1.36 as a beta?\nAlso: Build 263 is on TestFlight.')
    // Now they were heard: the same words again are a real duplicate.
    d.note('w', mo({ kind: 'report', line: 'Build 263 is on TestFlight.', chatId: 'main' }))
    d.note('w', mo({ kind: 'ask', line: 'Release 2.1.36 as a beta?', chatId: 'solo' }))
    advance(120_000)
    expect(sent).toHaveLength(1)
  })
})
