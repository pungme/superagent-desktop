import { describe, expect, it } from 'vitest'
import {
  CLOSE_ASK_WINDOW_MS,
  MAIN_SEEN_WINDOW_MS,
  mainSeenCounts,
  mayCloseNow,
  personAsksToClose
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
    expect((r as { why: string }).why).toBe(
      "Not closed: the person hasn't seen #228's report yet. It closes by itself once they have (or after 24 h). " +
        'Close it yourself only when the person asks you to ("close it", "clean up").'
    )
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

  it("the window the person's words count for is ten minutes", () => {
    expect(CLOSE_ASK_WINDOW_MS).toBe(600_000)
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
