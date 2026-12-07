import { describe, expect, it } from 'vitest'
import {
  nextRecord,
  placeholderReason,
  spawnTitle,
  retitleDecision,
  ticketTitleIn,
  tidyTitle,
  titleRequest,
  topicOfMessage
} from './agent-title'

// The open agents of every project on the person's Mac (data copy 2026-12-07 14:26).
const REAL_GOOD = [
  'Energy drink sponsor contacts',
  'Sponsor pitch deck',
  'Funding status and handoff',
  'Run-of-show timetable in admin',
  'Extra name badges, 3 Dec',
  'Screener games: one play per ticket',
  'Badge: Vsevolod Goncharenko',
  'iPad Conductor full audit and fix',
  'Vague agent titles never get renamed',
  'WD-79 Creators discovery',
  'WD-375 Billing address per team',
  'WD-368 Separate creation/caption feedback',
  'WD-443 Manager price cut by wallet',
  'WD-374 Reminder mail flood',
  'Status page hides scraper failures',
  'Creator highlights: Discovery + to-dos',
  'After-join navigation check (iOS/Android)',
  'Discovery consistency audit',
  'CPM based campaign',
  'new wepush tech and product team',
  'Check payout flow on Android'
]

describe('placeholderReason', () => {
  it('flags the Conductor placeholders seen on the real Mac', () => {
    for (const t of ['WD-470 Check ticket', 'WD-451 Check ticket', 'WD-457 Check ticket'])
      expect(placeholderReason(t), t).toBe('generic words')
  })

  it('flags generic words, bare keys and raw first messages', () => {
    for (const t of [
      'Check ticket WD-470',
      'Follow-up',
      'Follow up on the ticket',
      'New task',
      'Untitled',
      'Look into the issue',
      'Investigate',
      'Review this',
      'Ticket',
      'Fix bug',
      'WD-470: check',
      '#197'
    ])
      expect(placeholderReason(t), t).not.toBeNull()
    expect(placeholderReason('WD-470')).toBe('only a ticket key')
    expect(placeholderReason('')).toBe('no title')
    expect(placeholderReason('can you check WD-470?')).toBe('a raw first message')
    expect(placeholderReason('we have reliability score Aug vs Sep calculation…')).toBe(
      'a raw first message'
    )
    expect(
      placeholderReason('theres a project YCCN or something', {
        firstMessage: 'theres a project YCCN or something. its independent feature film project.'
      })
    ).toBe('a raw first message')
  })

  it('leaves real titles alone', () => {
    for (const t of REAL_GOOD) expect(placeholderReason(t, { byConductor: true }), t).toBeNull()
  })

  it('a single word is vague only when the Conductor gave it', () => {
    // A connected chat's own name ("analytics", "funding") may be the person's.
    expect(placeholderReason('analytics')).toBeNull()
    expect(placeholderReason('funding')).toBeNull()
    expect(placeholderReason('analytics', { byConductor: true })).toBe('one vague word')
  })
})

describe('retitleDecision', () => {
  const base = {
    title: 'WD-470 Check ticket',
    by: 'conductor' as const,
    record: null,
    topic: 'WD-470'
  }

  it('renames a Conductor placeholder', () => {
    expect(retitleDecision(base)).toMatchObject({ go: true, topic: 'WD-470' })
  })

  it('renames an older row with no record of who titled it', () => {
    expect(retitleDecision({ ...base, by: null })).toMatchObject({ go: true })
  })

  it('never touches a title the person set by hand, however vague', () => {
    expect(retitleDecision({ ...base, by: 'person' })).toEqual({ go: false, why: 'set by hand' })
  })

  it('never renames a good title, and never a closed agent', () => {
    expect(retitleDecision({ ...base, title: 'WD-470 Waiting time in creator review' }).go).toBe(
      false
    )
    expect(retitleDecision({ ...base, closed: true }).go).toBe(false)
  })

  it('once per topic: no rename on every turn', () => {
    const rec = nextRecord(null, 'WD-470', true, 1)
    // Still a placeholder (say Main renamed it back to one): left alone for the same ticket.
    expect(retitleDecision({ ...base, record: rec })).toEqual({
      go: false,
      why: 'renamed once already for this work'
    })
    // A good automatic title for the same ticket stays.
    expect(
      retitleDecision({ ...base, title: 'WD-470 Waiting time in review', by: 'auto', record: rec })
        .go
    ).toBe(false)
  })

  it('again when the work moved to another ticket, only for its own titles', () => {
    const rec = nextRecord(null, 'WD-470', true, 1)
    const moved = { ...base, title: 'WD-470 Waiting time in review', record: rec, topic: 'WD-480' }
    expect(retitleDecision({ ...moved, by: 'auto' })).toMatchObject({ go: true, topic: 'WD-480' })
    expect(retitleDecision({ ...moved, by: 'agent' })).toMatchObject({ go: true })
    expect(retitleDecision({ ...moved, by: 'conductor' }).go).toBe(false)
    expect(retitleDecision({ ...moved, by: 'person' }).go).toBe(false)
  })

  it('gives up after a few tries that found nothing', () => {
    let rec = nextRecord(null, 'WD-470', false)
    rec = nextRecord(rec, 'WD-470', false)
    expect(retitleDecision({ ...base, record: rec }).go).toBe(true)
    rec = nextRecord(rec, 'WD-470', false)
    expect(retitleDecision({ ...base, record: rec })).toEqual({
      go: false,
      why: 'gave up after a few tries'
    })
  })
})

describe('tidyTitle', () => {
  it('keeps the ticket key in front', () => {
    expect(tidyTitle('Fix shared library build', 'WD-470')).toBe('WD-470 Fix shared library build')
    expect(tidyTitle('"WD-470: waiting time in creator review."', 'WD-470')).toBe(
      'WD-470 Waiting time in creator review'
    )
    expect(tidyTitle('Title: Billing address per team', null)).toBe('Billing address per team')
  })

  it('refuses errors and placeholders, cuts long answers', () => {
    expect(tidyTitle('Error: Reached max turns', 'WD-1')).toBeNull()
    expect(tidyTitle('Check ticket', 'WD-470')).toBeNull()
    expect(tidyTitle('', null)).toBeNull()
    const long = tidyTitle(
      'Show how many days each creator has been waiting in the review list',
      'WD-470'
    )!
    expect(long.split(' ').length).toBeLessThanOrEqual(8)
  })
})

describe('ticketTitleIn', () => {
  it('reads the ticket title the text quotes next to its key', () => {
    expect(ticketTitleIn('Read WD-470 "Show waiting time for creators" first.', 'WD-470')).toBe(
      'WD-470 Show waiting time for creators'
    )
    expect(ticketTitleIn('## WD-470: Waiting days in creator review\n\nbody', 'WD-470')).toBe(
      'WD-470 Waiting days in creator review'
    )
    expect(ticketTitleIn('The ticket is titled "Waiting days in review".', 'WD-470')).toBe(
      'WD-470 Waiting days in review'
    )
    expect(ticketTitleIn('WD-470 (#197) is about the review list.', 'WD-470')).toBeNull()
    expect(ticketTitleIn('nothing here', 'WD-470')).toBeNull()
  })
})

describe('topicOfMessage and titleRequest', () => {
  it('reads the ticket a brief opens with, never a notice', () => {
    expect(topicOfMessage('Pung: "can you check WD-470?"\n\n1. Read Product ticket WD-470')).toBe(
      'WD-470'
    )
    expect(topicOfMessage('WD-480: the next one')).toBe('WD-480')
    expect(topicOfMessage('[Conductor] Continue WD-480')).toBeNull()
    expect(topicOfMessage('carry on\nWD-480 is related')).toBeNull()
  })

  it('asks for a noun phrase with the brief and report', () => {
    const r = titleRequest({ brief: 'BRIEF', report: 'REPORT', summary: 'SUM' })
    expect(r).toContain('3 to 6 words')
    expect(r).toContain('BRIEF')
    expect(r).toContain('REPORT')
    expect(r).toContain('SUM')
  })
})

describe('spawnTitle', () => {
  const brief =
    'Pung: "can you check WD-470?"\n\n1. Read Product ticket WD-470 on portal.wepush.com.'
  it('keeps a real title the Conductor gave', () => {
    expect(spawnTitle('WD-375 Billing address per team', 'x', 'wepush')).toBe(
      'WD-375 Billing address per team'
    )
  })
  it('no "Check ticket": the key alone until the agent reports', () => {
    expect(spawnTitle('WD-470 Check ticket', brief, 'wepush')).toBe('WD-470')
    expect(spawnTitle(undefined, brief, 'wepush')).toBe('WD-470')
  })
  it("the ticket's own title when the brief quotes it", () => {
    expect(
      spawnTitle(
        'WD-470 Check ticket',
        'Ticket WD-470 "Waiting time in creator review": read it.',
        'wepush'
      )
    ).toBe('WD-470 Waiting time in creator review')
  })
  it('a placeholder with no ticket stays as given', () => {
    expect(spawnTitle('Follow-up', 'carry on with the build', 'wepush')).toBe('Follow-up')
  })
})
