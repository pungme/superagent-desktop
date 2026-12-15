import { describe, expect, it } from 'vitest'
import {
  CLOSE_ASK_WINDOW_MS,
  MAIN_SEEN_WINDOW_MS,
  mainSeenCounts,
  mayCloseNow,
  closeAskStanding,
  personAsksToClose,
  saysDone,
  confirmedDoneByPerson
} from './conductor-close'

describe('what counts as the person asking to close', () => {
  it.each([
    'close it',
    'Close #228',
    'clean up',
    'clean up the finished agents',
    'close and delete the finished ones',
    'close all done agents',
    'tidy up the done agents',
    'please close them',
    'close WD-299',
    'ok, clean up now'
  ])('yes: %s', (t) => {
    expect(personAsksToClose(t)).toBe(true)
  })

  it.each([
    'why is #228 closed? this is exactly the problem i asked you to fix',
    'why does it close by itself?',
    "don't close anything yet",
    'do not close the finished agents',
    'never close an agent before I have seen it',
    'what is the status?',
    'it closed too early',
    'the closing line is wrong',
    ''
  ])('no: %s', (t) => {
    expect(personAsksToClose(t)).toBe(false)
  })
})

describe('Main may close a finished agent only after the person saw it, or on their word', () => {
  const done = { state: 'done' as const, finishedAt: 1000, seenAt: null, personAskedClose: false }

  it('a close right after the finish report is refused, in words Main can pass on', () => {
    const r = mayCloseNow(done, '#228')
    expect(r.ok).toBe(false)
    expect((r as { why: string }).why).toMatch(/^Not closed: #228 is finished and the person has not seen its report/)
    expect(mayCloseNow({ ...done, state: 'ready' }, '#228').ok).toBe(false)
  })

  it('seen before it finished does not count; seen after does', () => {
    expect(mayCloseNow({ ...done, seenAt: 900 }, '#1').ok).toBe(false)
    expect(mayCloseNow({ ...done, seenAt: 1000 }, '#1').ok).toBe(true)
    expect(mayCloseNow({ ...done, seenAt: 5000 }, '#1').ok).toBe(true)
  })

  it('in a turn where the person said "clean up", it may close', () => {
    expect(mayCloseNow({ ...done, personAskedClose: true }, '#1').ok).toBe(true)
  })

  it('agents that are not Done or Ready to check are not held by this rule', () => {
    for (const state of ['waiting', 'working', 'needs-you', 'later', 'closed'] as const)
      expect(mayCloseNow({ ...done, state }, '#1').ok).toBe(true)
  })

  it("the window the person's words count for is thirty minutes", () => {
    expect(CLOSE_ASK_WINDOW_MS).toBe(1_800_000)
  })
})

describe('looking at Main counts as seeing a report only shortly after it landed', () => {
  const finished = 1_000_000
  const reported = finished + 60_000
  it('a look within ten minutes after the report counts', () => {
    expect(mainSeenCounts([reported + 5_000], finished, reported)).toBe(reported + 5_000)
    expect(mainSeenCounts([reported + MAIN_SEEN_WINDOW_MS / 2], finished, reported)).not.toBeNull()
  })
  it('a look before the report, or hours after it, does not (the real-data #200 case)', () => {
    expect(mainSeenCounts([reported - 30_000], finished, reported)).toBeNull()
    expect(mainSeenCounts([reported + 3 * 3_600_000], finished, reported)).toBeNull()
  })
  it('an earlier valid look still counts when the person looked again later', () => {
    expect(mainSeenCounts([reported + 20_000, reported + 4 * 3_600_000], finished, reported)).toBe(
      reported + 20_000
    )
  })
  it('without a known report time it assumes the sweep posted it 90 s after the agent finished', () => {
    expect(mainSeenCounts([finished + 80_000], finished, null)).toBeNull()
    expect(mainSeenCounts([finished + 100_000], finished, null)).toBe(finished + 100_000)
  })
})

describe('a close request stands after the person complains about the refusal (2026-12-11)', () => {
  const t0 = 1_000_000_000_000
  const ask = { text: 'check for me and mark down or close whatever', ts: t0 }
  const rant = { text: 'why is it about a person see the report? this is such a stupid rule', ts: t0 + 60_000 }
  it('reads the real words as a close ask', () => {
    expect(personAsksToClose(ask.text)).toBe(true)
    expect(personAsksToClose(rant.text)).toBe(false)
  })
  it('the ask still counts when the latest message is the complaint', () => {
    expect(closeAskStanding([ask, rant], t0 + 120_000)).toBe(true)
  })
  it('lapses after the window and when taken back', () => {
    expect(closeAskStanding([ask, rant], t0 + CLOSE_ASK_WINDOW_MS + 61_000)).toBe(false)
    expect(closeAskStanding([ask, { text: "don't close anything", ts: t0 + 1000 }], t0 + 5000)).toBe(false)
    expect(closeAskStanding([rant], t0 + 5000)).toBe(false)
  })
  it('the refusal no longer says to wait for 24 h', () => {
    const r = mayCloseNow({ state: 'done', finishedAt: 10, seenAt: null, personAskedClose: false }, '#300')
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toMatch(/24 h/)
    expect(mayCloseNow({ state: 'done', finishedAt: 10, seenAt: null, personAskedClose: true }, '#300').ok).toBe(true)
  })
})

describe('the person saying an agent is finished (#268, 2026-12-15)', () => {
  it.each(['u can move to done then', 'you can move to done as well', 'mark it done', "it's done, close it", 'WD-534 is done'])(
    'says done: %s',
    (t) => expect(saysDone(t)).toBe(true)
  )
  it.each([
    'and why is it in waiting?',
    'agent #268 "To-do streak refresh fix" this as well?',
    'can u just mark 534 is done when its done please',
    'is it done',
    "don't mark it done"
  ])('does not say done: %s', (t) => expect(saysDone(t)).toBe(false))
  it('a question taken for a confirmation is refused, their real words are not', () => {
    const now = Date.now()
    const msgs = [
      { text: 'and why is it in waiting?', ts: now - 1000 },
      { text: 'u can move to done then', ts: now - 2000 }
    ]
    expect(confirmedDoneByPerson(msgs, 'and why is it in waiting?', now)).toBe(false)
    expect(confirmedDoneByPerson(msgs, 'move to done', now)).toBe(true)
    expect(confirmedDoneByPerson(msgs, 'it is done', now)).toBe(false) // never said
    expect(confirmedDoneByPerson(msgs, undefined, now)).toBe(false)
  })
})
