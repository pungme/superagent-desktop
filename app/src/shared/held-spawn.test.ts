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
import { withRole } from './conductor-roles'
import { ALSO_WROTE } from './person-words'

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

describe('a different job is a different agent (2026-12-25: #661 swallowed four)', () => {
  const job = (title: string, task: string): HeldAgent => ({ chatId: title, ticket: 661, title, brief: withRole('builder', task) })
  const held = job('iPhone never loses a message', 'In superagent-ios, keep the words and pictures when a send fails and say why it failed.')

  it.each([
    ['Shorter agent instructions', 'In superagent-desktop, remove the contradictions from the worker protocol.'],
    ['Faster CI and test suite', 'Make the test suite finish in half the time without deleting a test.'],
    ['Stop needless worktrees', 'A read-only command must not make a worktree. Start in copy-on-write.ts.']
  ])('%s: the same role, another task', (title, task) => {
    expect(matchHeld({ title, task: withRole('builder', task) }, [held])).toBeNull()
    expect(matchHeld({ title: '', task: withRole('builder', task) }, [held])).toBeNull()
  })

  it("the same words of the person on top do not make two jobs one, nor hide that it is the same job", () => {
    const words = "The person's own words (verbatim). If this brief and their words differ, their words win:\n> Can we do something with this thread?\n> Like improv things by 10x please, and tell me what you did when you are finished with all of it\n\n"
    const withWords = { ...held, brief: `${words}${ALSO_WROTE}\n> and be careful please\n\n${held.brief}` }
    expect(matchHeld({ title: 'Other', task: `${words}${withRole('builder', 'Speed up the tests.')}` }, [withWords])).toBeNull()
    expect(matchHeld({ title: 'Other', task: held.brief }, [withWords])).toMatchObject({ kind: 'held', stub: false })
  })

  it('newTopic starts a new agent, even under the same title; the very same task stays one', () => {
    const other = { title: held.title, task: 'Check the iPad layout of the message list.', newTopic: 'layout, not sending' }
    expect(matchHeld(other, [held])).toBeNull()
    expect(matchHeld({ ...other, newTopic: undefined }, [held])).toMatchObject({ kind: 'held' })
    expect(matchHeld({ ...other, task: held.brief }, [held])).toMatchObject({ kind: 'held' })
  })
})

it('the queued answer says exactly how to start it, and never to spawn a twin', () => {
  const h = startHeldHint('ticket 166')
  expect(h).toContain('conductor_start_held with ticket 166')
  expect(h).toContain('now: true')
  expect(h).toContain('Never spawn a second agent')
})
