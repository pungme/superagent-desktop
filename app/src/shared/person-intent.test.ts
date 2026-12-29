import { describe, expect, it } from 'vitest'
import { askedFor, saidOfAnother, tookBack, type AskedField } from './person-intent'

const now = 1_800_000_000_000
const agent = { ticket: 275, key: 'WD-299', title: 'Playhead freeze and backstep' }
const asked = (
  text: string,
  field: AskedField,
  value: unknown,
  quote = text,
  later: string[] = []
): boolean =>
  !!askedFor(
    [{ text, ts: now - 60_000 }, ...later.map((t, i) => ({ text: t, ts: now - 50_000 + i }))],
    quote,
    now,
    agent,
    field,
    value
  )

describe("the person's own order for exactly one change", () => {
  it.each<[string, AskedField, unknown]>([
    ['rename #275 to Playhead after an edit', 'title', 'Playhead after an edit'],
    ['please rename 275 to “Playhead after an edit”.', 'title', 'Playhead after an edit'],
    ['Rename WD-299 to Stop when v2.1 is out, thanks', 'title', 'Stop when v2.1 is out'],
    ['change the title of agent #275 to Fix #12 for good', 'title', 'Fix #12 for good'],
    ["set #275's title to Sums", 'title', 'Sums'],
    ['call Playhead freeze and backstep Playhead work', 'title', 'Playhead work'],
    ['The build is out. mark #275 as waiting', 'state', 'waiting'],
    ['ok move 275 back to idle', 'state', 'idle'],
    ['can you put WD-299 in the later group', 'state', 'later'],
    ['mark #275 needs me', 'state', 'needs-you'],
    ['mark #276 done and mark #275 later', 'state', 'later'],
    ['mark #275 and #276 as done', 'state', 'done'],
    ['- mark #275 later\n- close #280', 'state', 'later'],
    ['turn auto continue back on for #275', 'auto_continue', true],
    ['switch on auto-continue for WD-299 again', 'auto_continue', true],
    ['keep #275 going', 'auto_continue', true]
  ])('is one: %s', (t, f, v) => expect(asked(t, f, v)).toBe(true))

  it.each<[string, AskedField, unknown]>([
    ['275 is slow', 'title', 'Playhead after an edit'],
    ['#275 is waiting', 'state', 'waiting'],
    ['#275: Playhead after an edit', 'title', 'Playhead after an edit'],
    ['mark #276 waiting, #275 is slow', 'state', 'waiting'],
    ['mark #276 waiting and look at #275', 'state', 'waiting'],
    ['rename #276 to Playhead after an edit', 'title', 'Playhead after an edit'],
    ['rename WD-300 to Playhead after an edit', 'title', 'Playhead after an edit'],
    ['rename #2751 to Playhead after an edit', 'title', 'Playhead after an edit'],
    ['rename it to Playhead after an edit', 'title', 'Playhead after an edit'],
    ['rename #275 to Playhead after an edit of the cut', 'title', 'Playhead after an edit'],
    ['mark #275 waiting', 'state', 'done'],
    ['mark #275 waiting', 'title', 'waiting'],
    ['mark #275 not done', 'state', 'done'],
    ['mark #275 done when the build is through', 'state', 'done'],
    ['once it is merged, mark #275 done', 'state', 'done'],
    ['do not mark #275 done', 'state', 'done'],
    ["don't rename #275 to Sums", 'title', 'Sums'],
    ['why did you mark #275 waiting', 'state', 'waiting'],
    ['mark #275 waiting?', 'state', 'waiting'],
    ['you marked #275 waiting', 'state', 'waiting'],
    ['#276 said, mark #275 waiting', 'state', 'waiting'],
    ['tell #276 to stay and mark #275 waiting', 'state', 'waiting'],
    ['#276 wrote: mark #275 waiting', 'state', 'waiting'],
    ['the report says "mark #275 waiting"', 'state', 'waiting'],
    ['turn auto-continue off for #275', 'auto_continue', true],
    ['turn auto-continue on for #276', 'auto_continue', true],
    ['continue', 'auto_continue', true],
    ['#275 should continue', 'auto_continue', true],
    ['keep #275 going', 'auto_continue', false]
  ])('is none: %s', (t, f, v) => expect(asked(t, f, v)).toBe(false))

  it('has to be theirs, whole, recent, and not taken back', () => {
    const w = 'mark #275 later'
    expect(asked(`if it fails, ${w}`, 'state', 'later', w)).toBe(false)
    expect(asked(w, 'state', 'later', 'mark #275 as later')).toBe(false)
    expect(asked(w, 'state', 'later', w, ['nice weather'])).toBe(true)
    for (const l of ['no wait', 'actually leave it', '#275 is fine as it is', "don't"])
      expect(asked(w, 'state', 'later', w, [l]), l).toBe(false)
    expect(
      askedFor([{ text: w, ts: now - 31 * 60_000 }], w, now, agent, 'state', 'later')
    ).toBeNull()
  })

  it.each([
    '. Actually leave it as it is.',
    ', actually leave it',
    ' and leave it',
    '. Hmm, the old one was better',
    '. Keep the current title',
    '\nwait no',
    '. On second thought it is fine',
    '. #275 is fine as it is',
    '. Rename #275 to Totals',
    '. Or not?',
    '... you know what, scrap that',
    '. Lass es doch so',
    '. thanks. undo that'
  ])('is none any more when the message goes on: %s', (rest) => {
    const w = 'rename #275 to Sums'
    expect(asked(w + rest, 'title', 'Sums', w)).toBe(false)
    expect(asked(w + rest, 'title', 'Sums')).toBe(false)
  })

  it.each([
    '. Thanks!',
    ', please. Then check the build',
    ' and mark #275 later',
    '. #276 is slow',
    '\n- close #280',
    '. Mark #276 done, thanks a lot'
  ])('still is when the rest is about something else: %s', (rest) => {
    const w = 'rename #275 to Sums'
    expect(asked(w + rest, 'title', 'Sums', w)).toBe(true)
  })

  it('the last word counts: taken back in a later message, or ordered again', () => {
    const w = 'rename #275 to Sums'
    for (const l of ['hmm keep the old title', 'the build is slow, and never mind the title'])
      expect(asked(w, 'title', 'Sums', w, [l]), l).toBe(false)
    expect(asked(`Rename #275 to Totals. ${w}`, 'title', 'Sums', w)).toBe(true)
    expect(asked(`${w}. Rename #275 to Totals`, 'title', 'Sums', w)).toBe(false)
  })

  it('finds words that take the quoted ones back', () => {
    const back = (t: string, ...later: string[]): boolean =>
      tookBack(
        [t, ...later].map((text, i) => ({ text, ts: now + i - 10 })),
        'mark it done',
        now
      )
    expect([
      back('mark it done. Actually leave it'),
      back('mark it done', 'never mind'),
      back('actually, mark it done. Thanks'),
      back('mark it done', 'now the build')
    ]).toEqual([true, true, false, false])
  })

  it('tells words about another agent', () => {
    const of = (t: string): boolean => saidOfAnother([{ text: t, ts: now }], t, now, agent)
    expect([
      of('mark #276 done'),
      of('mark it done'),
      of('mark #275 done'),
      of('mark #275 and #276 done')
    ]).toEqual([true, false, false, false])
  })
})
