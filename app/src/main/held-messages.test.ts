import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { h, tools, db, said, closed, finished, sweepTwice } from '../test/close-paths-project'

/**
 * What is held while the Mac is busy is never lost, through the Conductor's own tools and the sweeps:
 * a second job is a second agent (2026-12-25: four were answered "already created and held" as #661),
 * and a finished agent with a held message stays open until it has it (2026-12-23: #623 and #620).
 */
type Out = { content: { text: string }[]; isError?: boolean }
const server = new Map<string, (i: unknown) => Promise<Out>>()
const call = async (name: string, input: unknown): Promise<string> => (await server.get(name)!(input)).content[0].text
/**
 * "Mac under memory pressure (critical)", the one thing that still holds; else plenty. The load is always a stand-in (a
 * file that is not there reads as calm): CI's own, 21 on 3 cores, held a spawn that was to start.
 */
const busy = (on: boolean): void =>
  void Object.assign(process.env, {
    COVE_E2E_LOAD: '/nowhere/load',
    COVE_E2E_FREEMEM: on ? '6400' : '64000',
    COVE_E2E_MEMPRESSURE: on ? '4' : '1'
  })
const ticketOf = (id: string): number =>
  (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
/** Its folder holds nothing of its own: the sweep would close it. */
const clean = (): void => undefined

beforeEach(() => {
  server.clear()
  tools.registerConductorTools(
    { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
    { chatId: 'main' }
  )
  busy(true)
})
afterEach(() => {
  for (const q of tools.spawnQueue.held()) tools.spawnQueue.drop(q.chatId)
  for (const k of ['COVE_E2E_LOAD', 'COVE_E2E_FREEMEM', 'COVE_E2E_MEMPRESSURE']) delete process.env[k]
})

describe('spawns while the Mac is busy', () => {
  it('every job gets its own held agent; only the same title or task is the held one', async () => {
    const jobs = [
      ['iPhone never loses a message', 'In the iOS app, keep the words and pictures when a send fails, and say why.'],
      ['Shorter agent instructions', 'Remove the contradictions from the worker protocol and measure its size again.'],
      ['Needless worktrees', 'A read-only command must not make a worktree; begin at the check that reads commands.']
    ]
    for (const [title, task] of jobs)
      expect(await call('conductor_spawn_session', { title, task, role: 'builder', newTopic: 'its own job' })).toMatch(/^Queued/)
    expect(tools.spawnQueue.held('w1')).toHaveLength(3)
    const again = await call('conductor_spawn_session', { title: jobs[1][0], task: jobs[1][1], role: 'builder' })
    expect(again).toContain('already created and held')
    expect(tools.spawnQueue.held('w1')).toHaveLength(3)
    // Each starts with its own brief.
    for (const q of tools.spawnQueue.held('w1')) await tools.spawnQueue.release(q.chatId)
    expect(h.sent.map((s) => jobs.findIndex(([, task]) => s.text.includes(task)))).toEqual([0, 1, 2])
  })

  it.each([true, false])("the answer names the person's messages the new agent did not get (held: %s)", async (held) => {
    busy(held)
    said('main', 'move the header left', Date.now(), 'user')
    said('main', 'fix the PDF totals', Date.now(), 'user')
    const out = await call('conductor_spawn_session', {
      title: 'PDF totals', task: 'Fix the totals in the PDF export.', role: 'builder', newTopic: 'its own job'
    })
    expect(out).toMatch(held ? /^Queued/ : /^Started/)
    expect(out).toContain('Not given to this new agent, as it looks to be about other work: "move the header left".')
  })
})

describe('a message held for a finished agent', () => {
  const FIX = 'The review found two problems in the header. Fix both and push.'

  it('keeps it open through every sweep and tidy, and arrives; after that it closes as usual', async () => {
    const id = finished('held-sweep', clean)
    expect(await call('conductor_send_to_session', { ticket: ticketOf(id), text: FIX })).toMatch(/^Queued/)
    await sweepTwice()
    await tools.tidyProject('w1', { personAsked: true })
    expect(closed(id)).toBe(false)
    expect(tools.spawnQueue.isHeld(id)).toBe(true)
    busy(false)
    await tools.spawnQueue.release(id)
    expect(h.sent).toEqual([{ chatId: id, text: FIX }])
    await sweepTwice()
    expect(closed(id)).toBe(true)
  })

  it("the Conductor's own close is refused, and says what waits", async () => {
    const id = finished('held-close', clean)
    await call('conductor_send_to_session', { ticket: ticketOf(id), text: FIX })
    expect(await call('conductor_close_session', { ticket: ticketOf(id) })).toMatch(/^Not closed: A message to it is held/)
    expect(closed(id)).toBe(false)
    expect(tools.spawnQueue.isHeld(id)).toBe(true)
  })

  it('reopens an agent that was closed all the same', async () => {
    const id = finished('held-reopen', clean)
    await call('conductor_send_to_session', { ticket: ticketOf(id), text: FIX })
    db().prepare('UPDATE chats SET conductorClosedAt = 5 WHERE id = ?').run(id)
    await tools.spawnQueue.release(id)
    expect(closed(id)).toBe(false)
    expect(h.sent).toEqual([{ chatId: id, text: FIX }])
  })

  it('an agent that never started may still be closed by the Conductor', async () => {
    await call('conductor_spawn_session', { title: 'Twin', task: 'A job that turned out to be a duplicate of another one.' })
    const id = tools.spawnQueue.held('w1')[0].chatId
    const out = await call('conductor_close_session', { ticket: ticketOf(id), how: 'keep' })
    expect(out).not.toContain('A message to it is held')
  })
})
