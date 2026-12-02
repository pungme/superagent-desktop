import { describe, expect, it } from 'vitest'
import moff from './fixtures/held-twin-moff-2026-12-02.json'
import {
  isStubBrief,
  matchHeld,
  sameBrief,
  startHeldHint,
  startHeldRef,
  type HeldAgent
} from './held-spawn'

const [spawn166, spawn167] = moff.calls
const brief = spawn166.route!.text
const held166: HeldAgent = {
  chatId: spawn166.ref!.chatId!,
  ticket: 166,
  title: '2 Saturday tickets: Alex Guest',
  brief
}

describe('a spawn that only asks to start a held agent', () => {
  it('reads the real MOFF stub as "start #166"', () => {
    expect(startHeldRef(spawn167.route!.text)).toBe(166)
    expect(isStubBrief(spawn167.route!.text)).toBe(true)
  })
  it.each([
    'Start the held brief for #12 now',
    'start held #12',
    '(Start #12 now: its queued brief.)',
    'Please start the queued agent #12 now.'
  ])('%s → #12', (t) => expect(startHeldRef(t)).toBe(12))
  it('a real brief is not a stub, even one naming a held agent', () => {
    expect(startHeldRef(brief)).toBeNull()
    expect(
      startHeldRef('Fix the header. #12 is held for the load; do not touch its files.')
    ).toBeNull()
    expect(startHeldRef('Start the pricing page redesign (#12 in Jira).')).toBeNull()
  })
})

describe('matchHeld', () => {
  it('the MOFF twin promotes #166 instead of making #167', () => {
    expect(
      matchHeld({ task: spawn167.route!.text, title: spawn167.ref!.title! }, [held166])
    ).toEqual({ kind: 'held', agent: held166, stub: true })
  })
  it('the same title or the same brief is the held agent', () => {
    expect(
      matchHeld({ task: 'other words', title: '2 saturday tickets:  alex guest' }, [held166])
    ).toMatchObject({
      kind: 'held',
      stub: false
    })
    expect(
      matchHeld({ task: brief + '\n\nOne more line.', title: 'Tickets' }, [held166])
    ).toMatchObject({
      kind: 'held',
      stub: false
    })
  })
  it('a stub for an agent that is not held is refused, new work is new', () => {
    expect(matchHeld({ task: 'Start the held brief for #170 now', title: 'x' }, [held166])).toEqual(
      {
        kind: 'not-held',
        ticket: 170
      }
    )
    expect(
      matchHeld({ task: 'Redo the pricing page.', title: 'Pricing page' }, [held166])
    ).toBeNull()
  })
  it('sameBrief ignores spacing and an added ending, not a different task', () => {
    expect(sameBrief(brief, brief.replace(/\s+/g, ' '))).toBe(true)
    expect(sameBrief('Fix the header.', 'Fix the footer.')).toBe(false)
  })
})

it('the queued answer says exactly how to start it, and never to spawn a twin', () => {
  const h = startHeldHint('ticket 166')
  expect(h).toContain('conductor_start_held with ticket 166')
  expect(h).toContain('now: true')
  expect(h).toContain('Never spawn a second agent')
})
