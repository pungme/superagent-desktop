import { describe, expect, it } from 'vitest'
import fx from './fixtures/boss-gate-2026-12-11.json'
import { auditText, auditFinish } from './finish-audit'
import {
  finishFactsIn,
  finishGateNote,
  idleRepeatNote,
  isAgentEvent,
  relayOnlyNote,
  repeatedAsk,
  statusQuestionIn,
  type PersonLine
} from './boss-gate'

const person = fx.person as PersonLine[]

describe('the person asking the same thing again (real messages of 2026-12-10/11)', () => {
  const flagged: string[] = []
  person.forEach((m, i) => {
    const r = repeatedAsk(m.text, person.slice(0, i), m.at)
    if (r) flagged.push(m.text)
  })
  it('catches the repeated stable release and windows status asks', () => {
    expect(flagged.some((t) => /stable release/i.test(t))).toBe(true)
    expect(flagged.some((t) => /how far.*windows/i.test(t))).toBe(true)
  })
  it('does not flag most messages (it is a signal, not noise)', () => {
    expect(flagged.length / person.length).toBeLessThan(0.15)
  })
  it('counts the times and the first words', () => {
    const now = 1_000_000_000_000
    const r = repeatedAsk(
      'stable release plaese',
      [
        { text: 'can u do a stable release please', at: now - 85 * 60_000 },
        { text: 'please do a stable release plaes', at: now - 60 * 60_000 }
      ],
      now
    )
    expect(r?.times).toBe(3)
    expect(r?.first).toMatch(/stable release/)
  })
  it('ignores notices, one-word messages, other topics and old messages', () => {
    const now = 1_000_000_000_000
    const old = [{ text: 'stable release please', at: now - 20 * 3_600_000 }]
    expect(repeatedAsk('stable release please', old, now)).toBeNull()
    expect(repeatedAsk('ok', [{ text: 'ok', at: now - 1000 }], now)).toBeNull()
    expect(repeatedAsk('[Superagent] Finished: x y z', [{ text: '[Superagent] Finished: x y z', at: now - 1 }], now)).toBeNull()
    expect(repeatedAsk('make the pill align', [{ text: 'stable release please', at: now - 1000 }], now)).toBeNull()
  })
})

describe('status questions', () => {
  it.each([
    'how far is windows version?',
    'how far are we with windows version',
    'did we release the new stable?',
    'did you fix this??????',
    'is it really fix now',
    'beta is there?',
    'did u fix it?',
    'did you submit the new ios?'
  ])('%s', (t) => expect(statusQuestionIn(t)).toBe(true))
  it.each(['make it available for windows', 'remove dot from onboard please', 'release a beta', 'why is the pill not align', '[Superagent] Finished: #3 done?'])(
    'not: %s',
    (t) => expect(statusQuestionIn(t)).toBe(false)
  )
  it('on the real day, finds a handful and not most', () => {
    const n = person.filter((m) => statusQuestionIn(m.text)).length
    expect(n).toBeGreaterThan(3)
    expect(n / person.length).toBeLessThan(0.25)
  })
})

describe('idle notice repeated', () => {
  it('is silent the first time, firm after', () => {
    expect(idleRepeatNote(1)).toBe('')
    expect(idleRepeatNote(2)).toMatch(/SECOND TIME/)
    expect(idleRepeatNote(5)).toMatch(/5TH TIME/)
  })
})

describe('the finish gate', () => {
  const audit = auditFinish(
    'Fixed the sidebar. Not verified on dark mode. Tests pass.',
    ['/tmp/a.png', '/tmp/b.png'],
    [
      { path: '/tmp/a.png', bytes: 90_000 },
      { path: '/tmp/b.png', bytes: 90_000 }
    ]
  )
  const notice = `[Superagent] Finished: #5 "x" done.\n${auditText(audit)}`
  it('reads pictures and admitted gaps from the notice', () => {
    const f = finishFactsIn(notice)
    expect(f.pictures).toEqual(['/tmp/a.png', '/tmp/b.png'])
    expect(f.gaps.join(' ')).toMatch(/dark mode/)
  })
  it('flags unopened pictures, an unchecked landing claim and a dropped gap', () => {
    const n = finishGateNote(notice, 'Done: it is on main as abcdef12 and looks good.', ['mcp__x__Read'])
    expect(n).toMatch(/opened 1 of the 2 pictures/)
    expect(n).toMatch(/without checking/)
    expect(n).toMatch(/dark mode/)
  })
  it('passes a judged report', () => {
    const reply = 'Checked its 2 pictures. Not verified on dark mode: the agent says so itself, so I sent it back.'
    expect(finishGateNote(notice, reply, ['Read', 'Read', 'conductor_verify'])).toBe('')
  })
  it('stays quiet on [quiet]', () => {
    expect(finishGateNote(notice, '[quiet]', [])).toBe('')
  })
})

import { conciseNote, tooLong } from './boss-gate'
describe('concise replies', () => {
  it('flags the long finish relays of the real day, not the short ones', () => {
    expect(conciseNote('Done: #5 is on main. Checked its 2 pictures.')).toBe('')
    const long = 'The fix is on main as 9cb4039d, and I confirmed the commit is on origin/main. '.repeat(8)
    expect(conciseNote(long)).toMatch(/TOO LONG/)
    expect(tooLong('Result:\n- one\n- two')?.formatted).toBe(true)
    expect(tooLong('Four\nshort\nlines\nof\ntext here')).not.toBeNull()
  })
  it('does not count an ask block, code, pictures or [quiet]', () => {
    const ask = 'Release 2.1.6?\n```ask\n{"question":"x","options":[{"label":"Yes","hint":"' + 'a'.repeat(600) + '"},{"label":"No"}]}\n```'
    expect(conciseNote(ask)).toBe('')
    expect(conciseNote('[quiet]')).toBe('')
    expect(conciseNote('Fixed.\n![shot](/a/b.png)\n```\n' + 'x\n'.repeat(50) + '```')).toBe('')
  })
})

describe('the Conductor acts on the goal instead of forwarding (2026-12-11)', () => {
  const idle = '[Superagent] The session "Videos on shots" went idle and Conductor did not send it on. Needs you: it asks you to choose.'
  const ask = (q: string, a: string, b: string): string =>
    `Hello\n\n\`\`\`ask\n${JSON.stringify({ question: q, options: [{ label: a }, { label: b }] })}\n\`\`\``
  it('knows an agent event from other notices', () => {
    expect(isAgentEvent(idle)).toBe(true)
    expect(isAgentEvent('[Superagent] stalled: work went quiet with something unfinished.')).toBe(true)
    expect(isAgentEvent('[Superagent] Finished: x')).toBe(false)
    expect(isAgentEvent('hello')).toBe(false)
  })
  it('flags a plain forward with no step taken', () => {
    expect(relayOnlyNote('#104 is blocked on screenshots: no simulator is free.', [], true)).toMatch(/ONLY RELAYED/)
  })
  it('passes when a step was taken, nothing was an event, or it settled quietly', () => {
    expect(relayOnlyNote('#104 is blocked.', ['mcp__x__conductor_send_to_session'], true)).toBe('')
    expect(relayOnlyNote('#104 is blocked.', [], false)).toBe('')
    expect(relayOnlyNote('[quiet]', [], true)).toBe('')
    expect(relayOnlyNote('It carried on by itself.', [], true)).toBe('')
  })
  it('with the switch on: flags a low-risk question put to the person, keeps real ones', () => {
    expect(relayOnlyNote(ask('Rename the helper to makeId?', 'Yes', 'Leave it'), [], true, true)).toMatch(/LOW-RISK/)
    expect(relayOnlyNote(ask('Release 2.1.5 to everyone?', 'Release', 'Wait'), [], true, true)).toBe('')
    expect(relayOnlyNote(ask('Click the Cloudflare checkbox in the window?', 'Done', 'Later'), [], true, true)).toBe('')
  })
  it('with the switch off (the default): relaying any agent question is right, never pushed back', () => {
    expect(relayOnlyNote(ask('Rename the helper to makeId?', 'Yes', 'Leave it'), [], true)).toBe('')
    expect(relayOnlyNote(ask('Rename the helper to makeId?', 'Yes', 'Leave it'), [], true, false)).toBe('')
    expect(relayOnlyNote('#104 is blocked.', [], true)).not.toMatch(/saved decisions/)
  })
})
