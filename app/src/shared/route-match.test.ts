import { describe, expect, it } from 'vitest'
import {
  RECENT_MS,
  isReviewSpawn,
  matchRoute,
  personKeys,
  servedMessage,
  soundsLikeFollowUp,
  titleOverlap,
  weakRefusal,
  type RouteAgent,
  type RouteSpawn
} from './route-match'
import { PILE_SPLIT } from './conductor'

const NOW = 1_796_300_000_000
const H = 60 * 60 * 1000

const agent = (ticket: number, title: string, more: Partial<RouteAgent> = {}): RouteAgent => ({
  chatId: `c${ticket}`,
  ticket,
  title,
  key: /^([A-Z][A-Z0-9]{1,9}-\d+)/.exec(title)?.[1] ?? null,
  closedAt: null,
  lastActive: NOW - H,
  ...more
})

const spawn = (title: string, task = title, more: Partial<RouteSpawn> = {}): RouteSpawn => ({
  title,
  task,
  now: NOW,
  ...more
})

// The project as it stood on 2026-12-03 (wepush), trimmed.
const wepush: RouteAgent[] = [
  agent(109, 'WD-79 Creators discovery'),
  agent(140, 'WD-431 Short-link SSRF fix'),
  agent(141, 'WD-434 Token rotation list', { closedAt: NOW - 30 * H }),
  agent(159, 'Prod red check'),
  agent(168, 'SMP TikTok traffic spike', { closedAt: NOW - 2 * H }),
  agent(169, 'SMP spike claims re-check', { closedAt: NOW - H }),
  agent(171, 'WD-457 Check ticket'),
  agent(172, 'WD-423 Check ticket')
]

describe('ticket keys', () => {
  it('reads keys as the person types them', () => {
    expect(personKeys('can u check wd 431 and 434 please', ['WD'])).toEqual(['WD-431', 'WD-434'])
    expect(personKeys('can u check wd443 now', ['WD'])).toEqual(['WD-443'])
    expect(personKeys('can you check WD-470?', ['WD'])).toEqual(['WD-470'])
    expect(personKeys('the 2.8 s spike', ['WD'])).toEqual([])
  })

  it('sends work for a ticket to its agent, closed ones too (reopened)', () => {
    const v = matchRoute(spawn('WD-431 Retest the fix', 'WD-431: retest'), wepush)
    expect(v.kind).toBe('strong')
    if (v.kind === 'strong') expect(v.agent.ticket).toBe(140)
    const old = matchRoute(spawn('WD-434 Rotate the rest'), wepush)
    expect(old.kind === 'strong' && old.agent.ticket).toBe(141)
  })

  it('a key dropped from the title still counts when the person wrote it', () => {
    const v = matchRoute(
      spawn('Short-link retest', 'Pung: "can u retest wd431". Retest the redirect.', {
        person: { text: 'can u retest wd431' }
      }),
      wepush
    )
    expect(v.kind === 'strong' && v.agent.ticket).toBe(140)
    // Other work spawned in the same turn does not inherit the person's key.
    const other = spawn('Birthday step after social connect', 'Add a birthday step.', {
      person: { text: 'can u retest wd431' }
    })
    expect(matchRoute(other, wepush).kind).toBe('none')
  })

  it('two tickets with two owners: Main decides (#162, "can u check wd 431 and 434")', () => {
    const v = matchRoute(
      spawn(
        'WD-431 WD-434 Check tickets',
        'Pung: "can u check wd 431 and 434 please". Read-only status check.',
        {
          person: { text: 'can u check wd 431 and 434 please' }
        }
      ),
      wepush
    )
    expect(v.kind).toBe('weak')
    if (v.kind === 'weak')
      expect(v.candidates.map((c) => c.agent.ticket).sort()).toEqual([140, 141])
  })

  it('"Check ticket" titles of different tickets are different work', () => {
    expect(matchRoute(spawn('WD-470 Check ticket'), wepush).kind).toBe('none')
  })

  it('an independent reviewer of a ticket is new on purpose, but Main must say so', () => {
    const v = matchRoute(
      spawn('WD-79 independent re-review', 'You are an INDEPENDENT REVIEWER of WD-79.'),
      wepush
    )
    expect(v.kind).toBe('weak')
    expect(
      matchRoute(
        spawn('WD-79 independent re-review', 'You are an INDEPENDENT REVIEWER.', {
          newTopic: 'independent reviewer of #109'
        }),
        wepush
      ).kind
    ).toBe('none')
  })

  it('newTopic never overrides a ticket key: the ticket is the agent’s home', () => {
    const v = matchRoute(
      spawn('WD-79 backend vs store apps', 'WD-79: test the store apps', {
        newTopic: 'separate check'
      }),
      wepush
    )
    expect(v.kind === 'strong' && v.agent.ticket).toBe(109)
  })
})

describe('quoted replies', () => {
  const quote =
    'I had a fresh agent, SMP spike claims re-check (#169), check your message against the raw prod logs.'

  it('a message quoting a report about one agent goes to that agent', () => {
    const v = matchRoute(
      spawn('Ticket for the SMP spike', 'Create a Product ticket for the SMP spike.', {
        person: { text: 'create a ticket for this', replyTo: quote }
      }),
      wepush
    )
    expect(v.kind === 'strong' && v.agent.ticket).toBe(169)
    if (v.kind === 'strong') expect(v.why.join()).toContain('quoted')
  })

  it('a quote naming several agents is a summary, not a target', () => {
    const v = matchRoute(
      spawn('Release desktop beta.92', 'Cut beta.92', {
        person: {
          text: 'Cut beta.92 now',
          replyTo: 'Cut beta.92 now? It would carry #168 and #169.'
        }
      }),
      wepush
    )
    expect(v.kind).toBe('none')
  })

  it('a question proposing a new agent names the old one as context only', () => {
    const v = matchRoute(
      spawn('Spike alerting', 'Add alerting', {
        person: {
          text: 'Yes, start it',
          replyTo: 'Start a new agent for spike alerting, separate from #169?'
        }
      }),
      wepush
    )
    expect(v.kind).toBe('none')
  })

  it('only the message the spawn serves counts when a turn carries two', () => {
    const pending = [
      { text: 'whats this?', at: 1 },
      { text: 'create a ticket for this', replyTo: quote, at: 2 }
    ]
    const brief =
      'Pung sent a screenshot of the status page and asks: "whats this?" Find the 2.8 s spike.'
    const served = servedMessage(pending, { title: 'Creator requests 2.8 s spike', task: brief })
    expect(served?.text).toBe('whats this?')
    expect(
      matchRoute(spawn('Creator requests 2.8 s spike', brief, { person: served }), wepush).kind
    ).toBe('none')
    expect(servedMessage([pending[1]], { title: 'x', task: 'y' })?.replyTo).toBe(quote)
    expect(servedMessage([], { title: 'x', task: 'y' })).toBeNull()
  })
})

describe('screenshots', () => {
  it('a screenshot of one agent’s card with "still broken" goes to it', () => {
    const v = matchRoute(
      spawn('Prod health red again', 'Look at the red bar', {
        person: { text: 'still red??' },
        screenText: ['Agents\nProd red check\n#159 · Working\nRead the status page']
      }),
      wepush
    )
    expect(v.kind === 'strong' && v.agent.ticket).toBe(159)
  })

  it('a screenshot of the agents list pointing at the UI is not about one agent', () => {
    const v = matchRoute(
      spawn('Thumbnail row on agent cards', 'Show thumbnails on the next line', {
        person: { text: 'we can show thumbnail in the next line' },
        screenText: ['Prod red check #159']
      }),
      wepush
    )
    expect(v.kind).toBe('none')
  })
})

describe('titles', () => {
  it('the same title is the same work', () => {
    const v = matchRoute(spawn('Prod red check', 'Check again'), wepush)
    expect(v.kind === 'strong' && v.agent.ticket).toBe(159)
  })

  it('a close title is a candidate for Main to decide', () => {
    const v = matchRoute(spawn('SMP spike claims re-check round two', 'Check the reply'), wepush)
    expect(v.kind).toBe('weak')
    if (v.kind === 'weak') expect(v.candidates[0].agent.ticket).toBe(169)
  })

  it('one shared word counts only with the person saying it is not right yet', () => {
    const red = (text: string): RouteSpawn =>
      spawn('Health page red reason visible', 'Show why a bar is red', { person: { text } })
    expect(matchRoute(red('But why it doesnt say what the red bar was?'), wepush).kind).toBe('weak')
    expect(matchRoute(red('show the reason on the health page'), wepush).kind).toBe('none')
  })

  it('release work with another version is another job', () => {
    const agents = [agent(108, 'Release beta.80'), agent(118, 'Mac TestFlight build 318')]
    expect(matchRoute(spawn('Release beta.82'), agents).kind).toBe('none')
    expect(matchRoute(spawn('Mac TestFlight build 319'), agents).kind).toBe('none')
  })

  it('words most agents of the project share never make two topics one', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      agent(200 + i, `Conductor thing ${'abcdefghijklmnopqrst'[i]}x`)
    )
    expect(titleOverlap('Conductor sidebar', 'Conductor animation').score).toBeGreaterThan(0)
    expect(
      matchRoute(spawn('Conductor sidebar polish'), [
        ...many,
        agent(300, 'Conductor animation tuning')
      ]).kind
    ).toBe('none')
  })
})

describe('open, finished and Piled', () => {
  it('a finished agent counts for a day, then only by its ticket', () => {
    const done = agent(168, 'SMP TikTok traffic spike', { closedAt: NOW - 2 * H })
    expect(matchRoute(spawn('SMP TikTok traffic spike'), [done]).kind).toBe('strong')
    const old = { ...done, closedAt: NOW - RECENT_MS - H, lastActive: NOW - RECENT_MS - H }
    expect(matchRoute(spawn('SMP TikTok traffic spike'), [old]).kind).toBe('none')
    const oldKeyed = agent(141, 'WD-434 Token rotation list', {
      closedAt: NOW - 30 * 24 * H,
      lastActive: 0
    })
    expect(matchRoute(spawn('WD-434 rotate'), [oldKeyed]).kind).toBe('strong')
  })

  it('an agent marked Piled is not piled on: a new agent with a note', () => {
    const piled = agent(109, 'WD-79 Creators discovery', { piled: PILE_SPLIT })
    const v = matchRoute(spawn('WD-79 store apps check'), [piled])
    expect(v.kind).toBe('piled')
    expect(
      matchRoute(spawn('WD-79 store apps check'), [{ ...piled, piled: PILE_SPLIT - 1 }]).kind
    ).toBe('strong')
  })

  it('newTopic settles a weak match, and a re-spawn under another title is caught', () => {
    const weak = spawn('SMP spike claims re-check round two', 'Check the reply')
    expect(matchRoute({ ...weak, newTopic: 'a different reply, to Laci' }, wepush).kind).toBe(
      'none'
    )
    const again = matchRoute(
      spawn('Store apps on Discovery backend', 'Test the store apps', { refusedFor: ['c109'] }),
      wepush
    )
    expect(again.kind).toBe('weak')
    if (again.kind === 'weak') expect(again.candidates[0].agent.ticket).toBe(109)
  })

  it('a truly new topic still gets a new agent', () => {
    expect(
      matchRoute(spawn('Birthday step after social connect', 'Add a birthday step'), wepush).kind
    ).toBe('none')
  })
})

describe('words', () => {
  it('follow-up words', () => {
    for (const t of [
      'uh i still cannot select all',
      'again things are just stall',
      'fuck you',
      'portal doesnt work?',
      'why?'
    ])
      expect(soundsLikeFollowUp(t)).toBe(true)
    for (const t of [
      'create instagram post that we are sold out',
      'only when it is not in the collapsed state'
    ])
      expect(soundsLikeFollowUp(t)).toBe(false)
  })
  it('review spawns', () => {
    expect(isReviewSpawn('Discovery independent re-review', '')).toBe(true)
    expect(isReviewSpawn('Prod red check', 'Check the status page')).toBe(false)
  })
  it('the refusal names the candidates and both ways on', () => {
    const v = matchRoute(spawn('SMP spike claims re-check round two', 'x'), wepush)
    if (v.kind !== 'weak') throw new Error('expected weak')
    const r = weakRefusal(v.candidates, NOW)
    expect(r.startsWith('Not started:')).toBe(true)
    expect(r).toContain('#169')
    expect(r).toContain('finished 1 h ago')
    expect(r).toContain('conductor_send_to_session')
    expect(r).toContain('newTopic')
  })
})
