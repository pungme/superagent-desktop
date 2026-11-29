import { describe, it, expect } from 'vitest'
import {
  buildDetails,
  cardLine,
  firstSentence,
  hasNewInstruction,
  readTail,
  sameText,
  slotWords,
  type CardEvent
} from './agent-card'
import real from './fixtures/card-164-2026-11-29.json'

/** #164 "Loosen build-slot and load limits" on 2026-11-29, from the user's store (texts cut at 600). */
const EVENTS = real as CardEvent[]
const CONDUCTOR_SENT = 'More from the user:'
const lastUser = EVENTS.map((e) => e.kind).lastIndexOf('user')
/** The moment of the screenshot: the Conductor's message is the newest event. */
const AT_SHOT = EVENTS.slice(0, lastUser + 1)

const lineOf = (events: CardEvent[], working: boolean, summary = ''): string => {
  const { latest } = readTail(events)
  return cardLine({ summary, latest: latest ? firstSentence(latest.text) : undefined, working })
}

describe('a Conductor-sent message never becomes the card summary', () => {
  it('the real #164 card, right after the Conductor wrote to it', () => {
    for (const working of [true, false]) {
      const line = lineOf(AT_SHOT, working)
      expect(line).not.toContain(CONDUCTOR_SENT)
      expect(line).toBe('Targeted tests pass (220).')
    }
  })

  it('once it writes again, its own latest sentence is the line', () => {
    expect(lineOf(EVENTS, true)).toBe(
      'Now the unit test for exactly that case: idle Mac, slots full, the job still gets in.'
    )
  })

  it('an instruction with nothing the agent wrote after it: no line at all, not the instruction', () => {
    const only: CardEvent[] = [
      { ts: 1, kind: 'user', data: { kind: 'user', text: `${CONDUCTOR_SENT} "fix the header"` } }
    ]
    expect(lineOf(only, true)).toBe('')
    expect(lineOf(only, false)).toBe('')
  })

  it('a Superagent notice or a person’s message is not the agent’s words either', () => {
    const ev: CardEvent[] = [
      {
        ts: 1,
        kind: 'assistant',
        data: { kind: 'assistant', text: 'Reading the gate code first.' }
      },
      {
        ts: 2,
        kind: 'user',
        data: {
          kind: 'user',
          text: '[Superagent] The Mac is free now (load 3): go ahead.',
          source: 'superagent'
        }
      },
      { ts: 3, kind: 'user', data: JSON.stringify({ kind: 'user', text: 'status?' }) }
    ]
    expect(lineOf(ev, true)).toBe('Reading the gate code first.')
  })

  it('a usage-limit line is not where the work stands', () => {
    const ev: CardEvent[] = [
      {
        ts: 1,
        kind: 'assistant',
        data: { kind: 'assistant', text: 'Typecheck passes on the new gate.' }
      },
      {
        ts: 2,
        kind: 'assistant',
        data: { kind: 'assistant', text: "You've hit your limit · resets 5pm" }
      }
    ]
    expect(lineOf(ev, true, '')).toBe('Typecheck passes on the new gate.')
  })

  it('the step it is on comes first while it works; the saved report line when it does not', () => {
    expect(cardLine({ working: true, step: 'Running e2e', latest: 'x', summary: 'y' })).toBe(
      'Running e2e'
    )
    expect(cardLine({ working: false, step: 'Running e2e', latest: 'x', summary: 'y' })).toBe('y')
    expect(cardLine({ working: true, latest: 'x', summary: 'y' })).toBe('x')
  })
})

describe('the New instruction note', () => {
  it('shows when a message arrived after its last words, not for a notice', () => {
    const at = readTail(AT_SHOT)
    expect(hasNewInstruction(at.latest, at.incoming)).toBe(true)
    const after = readTail(EVENTS)
    expect(hasNewInstruction(after.latest, after.incoming)).toBe(false)
    expect(
      hasNewInstruction(
        { text: 'a', at: 1 },
        { text: '[Superagent] heartbeat', at: 2, notice: true }
      )
    ).toBe(false)
  })
})

describe('the details add what the card does not have', () => {
  const ev: CardEvent[] = [
    { ts: 10, kind: 'user', data: { kind: 'user', text: 'Brief: loosen the limits.' } },
    {
      ts: 20,
      kind: 'tool',
      data: { kind: 'tool', name: 'Read', detail: 'src/main/heavy-gate.ts' }
    },
    { ts: 30, kind: 'assistant', data: { kind: 'assistant', text: 'A'.repeat(900) + '. DONE' } },
    { ts: 31, kind: 'turn_end', data: { kind: 'turn_end' } },
    { ts: 40, kind: 'user', data: { kind: 'user', text: CONDUCTOR_SENT + ' ' + 'x'.repeat(300) } },
    { ts: 50, kind: 'tool', data: { kind: 'tool', name: 'Bash', detail: 'npm run typecheck' } },
    { ts: 60, kind: 'assistant', data: { kind: 'assistant', text: 'Typecheck next.' } }
  ]
  const d = buildDetails(ev)

  it('the last report whole, not cut at 140', () => {
    expect(d.report?.text.length).toBe(906)
    expect(d.report?.at).toBe(30)
  })
  it('the recent steps with times, oldest first', () => {
    expect(d.steps.map((s) => [s.at, s.tool ?? '', s.text])).toEqual([
      [20, 'Read', 'src/main/heavy-gate.ts'],
      [50, 'Bash', 'npm run typecheck'],
      [60, '', 'Typecheck next.']
    ])
  })
  it('the latest instruction whole, labelled as received', () => {
    expect(d.instruction?.text.startsWith(CONDUCTOR_SENT)).toBe(true)
    expect(d.instruction?.text.length).toBe(CONDUCTOR_SENT.length + 301)
    expect(d.instruction?.notice).toBeUndefined()
  })
  it('the real #164: report is its own words, the instruction is the Conductor’s', () => {
    const r = buildDetails(AT_SHOT)
    expect(r.report?.text).not.toContain(CONDUCTOR_SENT)
    expect(r.instruction?.text.startsWith(CONDUCTOR_SENT)).toBe(true)
  })
})

describe('words', () => {
  it('slot wait with kind, place and time', () => {
    const now = 1_000_000_000
    expect(
      slotWords({ state: 'waiting', kind: 'typecheck', ahead: 3, since: now - 4 * 60_000 }, now)
    ).toBe('Typecheck, waiting for a build slot · 3 ahead · 4 min')
    expect(slotWords({ state: 'waiting', kind: 'e2e', ahead: 0 }, now)).toBe(
      'e2e run, waiting for a build slot · next'
    )
  })
  it('sameText sees a line that opens the report', () => {
    expect(
      sameText('Pushed the fix to main.', 'Pushed the fix to main. Tests pass, typecheck clean.')
    ).toBe(true)
    expect(sameText('Reading the code.', 'Pushed the fix.')).toBe(false)
  })
})
