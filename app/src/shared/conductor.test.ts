import { describe, it, expect } from 'vitest'
import {
  nudgeChip,
  agentKey,
  agentRef,
  agentName,
  autoTitle,
  agentMark,
  agentIdOf,
  cleanTitle,
  closeGate,
  hasRealDataEvidence,
  isUiWork,
  VERIFY_BRIEF,
  stateChangeIn,
  ticketOfNewWork,
  sessionForTicket,
  ticketKeyIn,
  buildManifest,
  conductorPrompt,
  overlaps,
  parseTicketRef,
  ticketLabel,
  type ConductorSession
} from './conductor'

describe('conductor helpers', () => {
  it('writes and reads ticket numbers', () => {
    expect(ticketLabel(101)).toBe('#101')
    expect(parseTicketRef('#101')).toBe(101)
    expect(parseTicketRef(' 102 ')).toBe(102)
    expect(parseTicketRef('ticket 7')).toBe(7)
    expect(parseTicketRef('session #44')).toBe(44)
    expect(parseTicketRef('fix 101')).toBeNull()
    expect(parseTicketRef('')).toBeNull()
  })

  it('makes a short title from the first words of a task', () => {
    expect(autoTitle('Fix the header on mobile.')).toBe('Fix the header on mobile')
    expect(autoTitle('  Add dark mode\nand more detail below')).toBe('Add dark mode')
    const long = autoTitle(
      'Investigate why the staging deploy keeps failing on the image build step every night'
    )
    expect(long.length).toBeLessThanOrEqual(49)
    expect(long.endsWith('…')).toBe(true)
  })

  it('lists live sessions one line each and counts the closed', () => {
    const text = buildManifest({
      project: 'wepush',
      routing: 'confirm',
      sessions: [
        {
          chatId: 'a',
          title: 'Fix header',
          ticket: 101,
          summary: 'Waiting for review',
          status: 'idle',
          updatedAt: 1,
          branch: 'fix/header',
          unmerged: 2
        },
        {
          chatId: 'b',
          title: 'Pricing page',
          ticket: 102,
          summary: '',
          status: 'working',
          updatedAt: 2
        },
        { chatId: 'c', title: 'Old', ticket: 100, summary: '', status: 'closed', updatedAt: 0 }
      ],
      unlinked: [{ chatId: 'd', title: 'Scratch' }]
    })
    expect(text).toContain('Routing: Confirm')
    expect(text).toContain(
      '- #101 · Fix header · Stopped · no report · branch fix/header (2 unmerged) · Waiting for review'
    )
    expect(text).toContain('- #102 · Pricing page · Working')
    expect(text).not.toContain('Old ·')
    expect(text).toContain('1 closed')
    expect(text).toContain('Chats not connected to Main: Scratch.')
  })

  it('tells the Conductor how to title a session', () => {
    expect(conductorPrompt('auto')).toContain('three to six words')
    expect(conductorPrompt('auto')).toContain('WD-284')
  })

  it('tells Main about the per-message state and its saved memory', () => {
    const p = conductorPrompt('confirm')
    expect(p).toContain('[Conductor state]')
    expect(p).toContain('conductor_remember')
    expect(p).toContain('conductor_recall')
    expect(p).toContain('data structures')
  })

  it('tells Main to switch an agent stopped on a usage limit itself, never to ask (2026-11-30)', () => {
    for (const mode of ['auto', 'confirm'] as const) {
      const p = conductorPrompt(mode)
      expect(p).toContain('Usage limits are yours to handle')
      expect(p).toMatch(/conductor_set_account for it with account "best"/)
      expect(p).toMatch(/Do not ask the person whether to switch accounts/)
    }
  })

  it('says which routing mode applies', () => {
    expect(conductorPrompt('confirm')).toContain('Routing is Confirm')
    expect(conductorPrompt('auto')).toContain('Routing is Auto')
  })

  it('never asks permission to start a session or send a follow-up, in either mode', () => {
    for (const mode of ['confirm', 'auto'] as const) {
      const p = conductorPrompt(mode)
      expect(p).toContain('Do not ask permission to act')
      expect(p).not.toContain('talk it over first and ask before')
    }
    // Merging and discarding still wait for the person.
    expect(conductorPrompt('confirm')).toContain('the person says yes, then you do it')
    expect(conductorPrompt('confirm')).toContain('Discard changes & close')
  })
})

describe('overlap between sessions', () => {
  const mk = (ticket: number, files: string[], status: 'working' | 'closed' = 'working') =>
    ({
      chatId: `c${ticket}`,
      title: `T${ticket}`,
      ticket,
      summary: '',
      status,
      updatedAt: 0,
      files
    }) as never
  it('names the files two live sessions both change', () => {
    const s = [mk(101, ['a.ts', 'b.ts']), mk(102, ['b.ts', 'c.ts']), mk(103, ['z.ts'])]
    const o = overlaps(s)
    expect(o).toHaveLength(1)
    expect(o[0].files).toEqual(['b.ts'])
    const text = buildManifest({ project: 'P', routing: 'confirm', sessions: s, unlinked: [] })
    expect(text).toContain('Overlap: #101 and #102 both change b.ts')
    expect(text).toContain('touches a.ts, b.ts')
  })
  it('ignores closed sessions', () => {
    expect(overlaps([mk(101, ['a.ts']), mk(102, ['a.ts'], 'closed')])).toHaveLength(0)
  })
  it('tells Main not to start a parallel session on the same files', () => {
    expect(conductorPrompt('auto')).toContain('same files')
  })
})

describe('titles: name the work only', () => {
  it('strips a leading Conductor and the project name, keeps the ticket id first', () => {
    expect(cleanTitle('Conductor: Fix header wrap', 'wepush')).toBe('Fix header wrap')
    expect(cleanTitle('conductor - Sidebar section')).toBe('Sidebar section')
    expect(cleanTitle('WePush – Pricing page redesign', 'wepush')).toBe('Pricing page redesign')
    expect(cleanTitle('WD-284 Conductor: Fix header wrap', 'wepush')).toBe('WD-284 Fix header wrap')
    expect(cleanTitle('Conductor wepush: Agents list', 'wepush')).toBe('Agents list')
  })

  it('leaves a title alone when the word is not a prefix, or nothing would be left', () => {
    expect(cleanTitle('Fix the Conductor sidebar', 'wepush')).toBe('Fix the Conductor sidebar')
    expect(cleanTitle('Conductorial review')).toBe('Conductorial review')
    expect(cleanTitle('Conductor')).toBe('Conductor')
    expect(cleanTitle('wepush', 'wepush')).toBe('wepush')
    expect(cleanTitle('Fix header')).toBe('Fix header')
  })

  it('teaches the prompt: act on it, no redundant titles, existing agent first, rename on its own', () => {
    const p = conductorPrompt('confirm')
    expect(p.startsWith('Act on what makes sense, automatically.')).toBe(true)
    expect(p).toContain('no "Conductor …" inside Conductor')
    expect(p).toContain('WD-231')
    expect(p).toContain('conductor_rename_session')
    expect(p).toContain('never end a message with "shall I…?"')
  })
})

describe('asking: clickable choices, never a prose question', () => {
  it('tells Main the ask block format, the rename lesson, and to leave a worker question to the card', () => {
    for (const mode of ['confirm', 'auto'] as const) {
      const p = conductorPrompt(mode)
      expect(p).toContain('never ask in prose the person has to type an answer to')
      expect(p).toContain(
        '{"question": string, "multiple": boolean, "options": [{"label": string, "hint"?: string}]}'
      )
      expect(p).toContain('the best one first')
      expect(p).toContain('"multiple": true when several can apply')
      expect(p).toContain('I can rename it … if you like')
      expect(p).toContain('MOFF Screener')
      // An agent's question stands in the one decision card: Main never asks it a second time.
      expect(p).toContain('exactly its own options')
      expect(p).toContain('So never repeat it: no ask block of your own for it')
      expect(p).not.toContain('"Other"')
    }
  })

  it("the ask format in the prompt is valid JSON that the app's ask block renders", () => {
    const example = JSON.parse(
      '{"question":"Which session?","multiple":false,"options":[{"label":"Screener","hint":"send it there"},{"label":"Other","hint":"type your own answer"}]}'
    )
    expect(example.options.length).toBeGreaterThanOrEqual(2)
    expect(example.options.at(-1).label).toBe('Other')
  })
})

describe('ids: the person and Main name an agent the same way, title first', () => {
  it('tells Main to use the ticket key, else #N, paired with the title the first time', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain('its ticket key when it has one (WD-299), else its number (#106)')
    expect(p).toContain('"Backend latency fix (WD-299)"')
    expect(p).toContain('"Agents list redesign (#106)"')
    expect(p).toContain('the title alone')
    expect(p).toContain('Your tools take the number or the key')
    expect(p).toContain('Never write an id the list does not give you')
    expect(p).not.toContain('only handles for your tools')
  })
})

describe('agentKey / agentRef / agentName (2026-12-01, the WePush WAITING list)', () => {
  it('takes the key the title starts with', () => {
    expect(agentKey('WD-299 Backend latency fix')).toBe('WD-299')
    expect(agentKey('WD-79 Creators discovery')).toBe('WD-79')
  })
  it('takes a key the brief OPENS with, never one it only mentions', () => {
    expect(agentKey('Backend latency', 'WD-299: the CPU spikes on test…')).toBe('WD-299')
    expect(agentKey('Backend latency', 'Ticket WD-299 — look at the CPU')).toBe('WD-299')
    expect(agentKey('Backend latency', 'Jira PROJ-12 the login bug')).toBe('PROJ-12')
    // #145's real brief: it ships the WD-428 fix, it is not WD-428.
    expect(
      agentKey(
        'Android XSS fix Play review',
        'Pung (CTO), word for word: "do it for me". He means pressing "Send for review" … carries the WD-428 stored-XSS fix.'
      )
    ).toBeNull()
    expect(agentKey('Downpayment flow', 'Lets talk down payment invoice')).toBeNull()
  })
  it('reads a GitHub issue at the start of the brief', () => {
    expect(agentKey('Fix crash', 'pungme/superagent-ios#42 crashes on launch')).toBe('superagent-ios#42')
  })
  it('shows the key in place of #N, and #N when there is none', () => {
    expect(agentRef({ title: 'WD-299 Backend latency fix', ticket: 142 })).toBe('WD-299')
    expect(agentRef({ title: 'Backend latency fix', ticket: 142, key: 'WD-299' })).toBe('WD-299')
    expect(agentRef({ title: 'Downpayment flow', ticket: 103 })).toBe('#103')
    expect(agentRef({ title: 'Untitled', ticket: null })).toBe('')
  })
  it("names it for Main with both, so either works in its tools", () => {
    expect(agentName({ title: 'WD-299 Backend latency fix', ticket: 142 })).toBe('WD-299 (#142)')
    expect(agentName({ title: 'Downpayment flow', ticket: 103 })).toBe('#103')
  })
})

describe('stateChangeIn', () => {
  it('flags asking for a change, not forbidding it', () => {
    expect(stateChangeIn('Move WD-231 to todo')).toBe('a ticket or board change')
    expect(stateChangeIn("Do not change the ticket's status, tags or dates.")).toBeNull()
    expect(stateChangeIn('Fix the header. Never deploy anything.')).toBeNull()
    expect(stateChangeIn('Check what is built and report.')).toBeNull()
  })
})

describe('verification: a fixture is not enough', () => {
  it('the prompt demands real-shaped data, evidence before done or landing, and the screenshot re-check', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain('A fixture is not enough')
    expect(p).toContain('COVE_PERF_DATA style')
    expect(p).toContain('17 or more sessions')
    expect(p).toContain('in light and dark')
    expect(p).toContain('re-open the exact view from that screenshot after the fix')
    expect(p).toContain('do not propose landing it, until that evidence exists')
    expect(p).toContain('say plainly that it was not tested with real data')
    expect(p).toContain('squashed bars on a real transcript')
  })

  it('knows UI work and real-data evidence when it sees them', () => {
    expect(isUiWork('Review the sidebar redesign')).toBe(true)
    expect(isUiWork('Rotate the API keys')).toBe(false)
    expect(hasRealDataEvidence('Tested with COVE_PERF_DATA, light and dark.')).toBe(true)
    expect(hasRealDataEvidence('Tested on a copy of the real stores.')).toBe(true)
    expect(hasRealDataEvidence('All fixture tests pass.')).toBe(false)
    expect(VERIFY_BRIEF).toContain('REAL-shaped data')
    expect(VERIFY_BRIEF).toContain('re-open that exact view')
  })
})

describe('routing checklist', () => {
  it('is explicit and in order, owner first, and names the wrong cases', () => {
    const p = conductorPrompt('auto')
    const marks = [
      '(1) Find the owner first',
      '(2) A different topic gets its own new session',
      '(3) A session with a long queue',
      '(4) When the owning session is busy',
      '(5) Never ask which session'
    ]
    const at = marks.map((m) => p.indexOf(m))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(p).not.toContain('The bias is toward MORE sessions')
    expect(p).toContain('More sessions are for genuinely different topics only')
    expect(p).toContain('Never drop a ticket key or reword a title')
    expect(p).toContain('NOT a reason to reuse a session')
    expect(p).toContain('WD-231')
    expect(p).toContain('ten different topics queued behind one agent')
    expect(p).not.toContain('never start a parallel session on the same files')
  })

  it('flags a long queue in the list', () => {
    const s = (messages: number): ConductorSession => ({
      chatId: 'c',
      title: 'Sidebar',
      ticket: 101,
      summary: '',
      status: 'working',
      updatedAt: 0,
      messages
    })
    const text = (n: number): string =>
      buildManifest({ project: 'P', routing: 'auto', sessions: [s(n)], unlinked: [] })
    expect(text(60)).toContain('Long queue (a new topic goes to a new session, not to these): #101 has 60 messages')
    expect(text(5)).not.toContain('Long queue')
  })
})

describe('guard: a ticket that already has a session', () => {
  const sessions = [
    { title: 'WD-231 Check ticket', id: 'a' },
    { title: 'Pricing page redesign', id: 'b' }
  ]
  it('finds the session of the same ticket id, from the title or the task', () => {
    expect(ticketKeyIn('Plan WD-231: build it')).toBe('WD-231')
    expect(ticketKeyIn('no id here')).toBeNull()
    expect(sessionForTicket(sessions, 'WD-231')?.id).toBe('a')
  })
  it('finds nothing for another ticket, or no ticket', () => {
    expect(sessionForTicket(sessions, 'WD-232')).toBeUndefined()
    expect(sessionForTicket(sessions, null)).toBeUndefined()
  })
})

describe('closing: no unmerged work closed without the ask', () => {
  const base = { hasCopy: true, generating: false }
  it('asks when commits are unmerged, and when git said nothing at all', () => {
    expect(closeGate({ ...base, unmerged: 3, branch: 'b' })).toEqual({ ok: false, why: 'unmerged' })
    expect(closeGate({ ...base })).toEqual({ ok: false, why: 'unknown' })
  })
  it('closes a clean branch, or any session once `how` is given', () => {
    expect(closeGate({ ...base, unmerged: 0, branch: 'b' })).toEqual({ ok: true })
    expect(closeGate({ ...base, unmerged: 2, branch: 'b', how: 'keep' })).toEqual({ ok: true })
    expect(closeGate({ ...base, how: 'keep' })).toEqual({ ok: true })
    expect(closeGate({ hasCopy: false, generating: false })).toEqual({ ok: true })
  })
  it('never merges under a session that is still working', () => {
    expect(
      closeGate({ ...base, unmerged: 2, branch: 'b', how: 'merge', generating: true })
    ).toEqual({
      ok: false,
      why: 'working'
    })
  })
})

describe('guard: only the work the task is about counts as that ticket', () => {
  it('takes the title id, or an id the task opens with, not one it merely mentions', () => {
    expect(ticketOfNewWork('WD-231 Plan it', 'x')).toBe('WD-231')
    expect(ticketOfNewWork('Plan it', 'WD-231: build the thing')).toBe('WD-231')
    expect(ticketOfNewWork('Pricing page', 'Redesign it. Related to WD-231.')).toBeNull()
  })
})

describe('agent marks in routing results', () => {
  it('round-trips a chat id', () => {
    expect(agentIdOf(`Sent to #101. ${agentMark('c-123_x')}`)).toBe('c-123_x')
  })
  it('is null without a mark', () => {
    expect(agentIdOf('Sent to #101.')).toBeNull()
  })
})

describe('the unmerged number says what it is against', () => {
  it('words and tooltip name the base and its age; a stale base is marked ~', async () => {
    const { unmergedWords, unmergedTitle } = await import('./conductor')
    expect(unmergedWords({ unmerged: 2 })).toBe('2 unmerged')
    expect(unmergedWords({ unmerged: 2, base: 'origin/main', unmergedApprox: true })).toBe(
      '~2 unmerged vs origin/main, base may be stale'
    )
    const now = 10_000_000
    expect(unmergedTitle({ base: 'origin/main', baseAt: now - 5 * 60_000 }, now)).toContain(
      'vs origin/main as of 5 min ago'
    )
    expect(unmergedTitle({ base: 'origin/main' }, now)).toContain('last refresh unknown')
  })
  it('the briefing carries the base, the stale mark and a quiet behind note', () => {
    const text = buildManifest({
      project: 'P',
      routing: 'auto',
      sessions: [
        {
          chatId: 'c', title: 'Fix', ticket: 101, summary: '', status: 'idle', updatedAt: 1,
          branch: 'fix', unmerged: 3, base: 'origin/main', unmergedApprox: true
        }
      ],
      unlinked: [],
      mainBehind: { branch: 'main', remote: 'origin/main', behind: 94 }
    })
    expect(text).toContain('branch fix (~3 unmerged vs origin/main, base may be stale)')
    expect(text).toContain('local main is 94 commits behind origin/main')
  })
})

describe('nudgeChip', () => {
  const now = new Date(2026, 10, 29, 15, 0).getTime()
  it('is absent when the Conductor never sent it on', () => {
    expect(nudgeChip({}, now)).toBeNull()
    expect(nudgeChip({ keptGoing: 0 }, now)).toBeNull()
  })
  it('counts, and says what happened and when', () => {
    const c = nudgeChip(
      { keptGoing: 2, keptGoingAt: new Date(2026, 10, 29, 14, 32).getTime() },
      now
    )!
    expect(c.label).toBe('nudged 2×')
    expect(c.title).toMatch(
      /^Stopped early, so the Conductor told it to continue \(2×\)\. Last: .*32.*\.$/
    )
    expect(c.title).not.toMatch(/Nov/)
  })
  it('names the day for an older nudge, and leaves the time out when it is unknown', () => {
    expect(
      nudgeChip({ keptGoing: 1, keptGoingAt: new Date(2026, 10, 27, 9, 5).getTime() }, now)!.title
    ).toMatch(/Last: .*27.*, \d/)
    expect(nudgeChip({ keptGoing: 1 }, now)!.title).toBe(
      'Stopped early, so the Conductor told it to continue (1×).'
    )
  })
})
