import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, closed, said, pin, conflict, noteOf, ahead, edits, reviewer, finished, sweepTwice } from '../test/close-paths-project'

/**
 * Every close path, with an agent whose folder holds unsaved work or commits not on main. The project and
 * the story: test/close-paths-project.ts. The person's "Close anyway" is in close-paths-picked.test.ts,
 * reviewers in close-paths-reviews.test.ts.
 */
describe('the heartbeat tidy (the path that closed #230)', () => {
  it('a reviewer whose test run wrote a PIN file is NOT closed: it stays open, Not finished, folder untouched', async () => {
    const id = reviewer('review-mx8vfawa', pin)
    await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    // A reviewer is never turned back into "Not finished" by its test leftovers (2026-12-13): it stays Done and is told to tidy.
    expect(noteOf(id) ?? '').not.toMatch(/Not finished/)
    expect(readFileSync(join(h.proj, '.worktrees', 'review-mx8vfawa', 'screener', '.pin'), 'utf8')).toBe('4821\n')
    expect(existsSync(join(h.proj, '.superagent'))).toBe(false)
  })

  it('never closes a reviewer it cannot settle: it stays open and Main is told once to settle it, not to ask the person', async () => {
    const id = reviewer('review-conflict', conflict)
    const r = await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    expect(r.closedReviewers).toBe(0)
    await new Promise((res) => setTimeout(res, 50))
    const asks = h.sent.filter((s) => s.chatId === 'main')
    expect(asks).toHaveLength(1)
    expect(asks[0].text).toMatch(/combining changes.*Do not ask the person/)
    expect(asks[0].text).not.toContain('```ask')
    // The next tick does not ask again.
    await tools.tidyProject('w1', { personAsked: false })
    expect(h.sent.filter((s) => s.chatId === 'main')).toHaveLength(1)
  })

  it('in an instance that may not write, an unsaved reviewer stays open and its folder is untouched', async () => {
    tools.setCloseGuardWrite(() => false)
    const id = reviewer('review-readonly', pin)
    await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    expect(existsSync(join(h.proj, '.superagent'))).toBe(false)
  })
})

describe('conductor_tidy (Main, the person asked to clean up)', () => {
  it('does not close an agent with unsaved work it may not save', async () => {
    tools.setCloseGuardWrite(() => false)
    const id = reviewer('review-tidy', pin)
    const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[] }>>()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    const out = await server.get('conductor_tidy')!({ person_asked: true })
    expect(closed(id)).toBe(false)
    expect(out.content[0].text).not.toMatch(/closed 1 finished reviewer/)
  })
})

describe('the finish sweep (auto-close)', () => {
  it('a reviewer with files it left is kept open; one that cannot be read stays too', async () => {
    const left = reviewer('review-sweep', pin)
    const stuck = reviewer('review-sweep-conflict', conflict)
    await tools.autoCloseSweep()
    expect(closed(left)).toBe(false)
    expect(closed(stuck)).toBe(false)
  })

  it('a finished agent with uncommitted edits is never auto-closed (the #194 #195 #199 case)', async () => {
    const id = finished('sweep-edits', edits)
    await sweepTwice()
    expect(closed(id)).toBe(false)
    expect(noteOf(id)).toMatch(/^Not finished: unsaved work/)
    expect(git(join(h.proj, '.worktrees', 'sweep-edits'), 'status', '--porcelain')).toMatch(/a\.txt/)
  })

  it('a finished agent with commits not on main is never auto-closed', async () => {
    const id = finished('sweep-ahead', ahead)
    await sweepTwice()
    expect(closed(id)).toBe(false)
    expect(noteOf(id)).toMatch(/^Not finished: unmerged work/)
  })

  it('a clean, merged agent is still closed; a copy that only carries the project\'s own edits too is clean', async () => {
    const clean = reviewer('sweep-clean', () => undefined)
    writeFileSync(join(h.proj, 'a.txt'), 'the project folder has this edit\n')
    const inherited = reviewer('sweep-inherited', (wt) => writeFileSync(join(wt, 'a.txt'), 'the project folder has this edit\n'))
    await tools.autoCloseSweep()
    expect(closed(clean)).toBe(true)
    expect(closed(inherited)).toBe(true)
  })

  it('once the work is saved and merged the note goes and the agent closes by itself', async () => {
    const id = finished('sweep-release', edits)
    await sweepTwice()
    expect(closed(id)).toBe(false)
    const wt = join(h.proj, '.worktrees', 'sweep-release')
    commit(wt, 'saved by the person')
    git(h.proj, 'merge', '-q', '--ff-only', 'sweep-release')
    // looked at again after the recheck delay: a later sweep
    await sweepTwice(Date.now() + 11 * 60_000)
    expect(noteOf(id) ?? '').not.toMatch(/Not finished/)
    await sweepTwice(Date.now() + 25 * 60_000)
    expect(closed(id)).toBe(true)
  })
})

describe('conductor_tidy (the person asked to clean up)', () => {
  it('does not close a reviewer or agent with edits or unmerged commits', async () => {
    const a = reviewer('tidy-edits', edits)
    const b = reviewer('tidy-ahead', ahead)
    const r = await tools.tidyProject('w1', { personAsked: true })
    expect(closed(a)).toBe(false)
    expect(closed(b)).toBe(false)
    expect(r.closedReviewers + r.closedAgents).toBe(0)
  })
})

describe("Main's conductor_close_session", () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
  })

  const ticketOf = (id: string): number =>
    (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t

  it('does not close an agent with uncommitted edits, with or without how; it hands Main the confirm', async () => {
    const id = finished('edits', edits)
    said('main', 'close the finished ones', Date.now() - 1_000, 'user')
    for (const how of [undefined, 'keep', 'discard'] as const) {
      const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), ...(how ? { how } : {}) })
      expect(out.isError).toBe(true)
      expect(out.content[0].text).toMatch(/^Not closed/)
      expect(closed(id)).toBe(false)
    }
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep' })
    expect(out.content[0].text).toContain('Close anyway')
    const wt = join(h.proj, '.worktrees', 'edits')
    expect(git(wt, 'status', '--porcelain')).toMatch(/a\.txt/)
    expect(git(h.proj, 'branch', '--list', 'rescue/*')).toBe('')
  })

  it("does not close an agent with commits not on main on Main's `how: keep` (the #167 case)", async () => {
    const id = finished('ahead', ahead)
    said('main', 'also folded into WD-79', Date.now() - 1_000, 'user')
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep' })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
    expect(out.content[0].text).toMatch(/unmerged work/)
  })

  it('closes it only after the person\'s own "Close it" and leaves the folder as it is', async () => {
    const id = finished('goahead', ahead)
    said('main', 'Close it', Date.now(), 'user')
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep', unsaved_ok: true })
    expect(out.content[0].text).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
    expect(existsSync(join(h.proj, '.worktrees', 'goahead', 'b.txt'))).toBe(true)
  })

  it('a message from the person that does not ask to close is no go', async () => {
    const id = finished('nogo', ahead)
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    said('main', 'folded into WD-79', Date.now(), 'user')
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep', unsaved_ok: true })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
  })

  it('refuses when it cannot tell, hands Main the one question, and unsaved_ok needs the person', async () => {
    const id = finished('stuck', conflict)
    said('main', 'close the finished ones', Date.now() - 1_000, 'user')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toMatch(/^Not closed/)
    expect(out.content[0].text).toContain('Leave it open')
    expect(closed(id)).toBe(false)
    // The person answered "Close it" just now: the close goes ahead, the folder stays as it is.
    said('main', 'Close it', Date.now(), 'user')
    const ok = await server.get('conductor_close_session')!({ ticket, how: 'keep', unsaved_ok: true })
    expect(ok.content[0].text).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
  })


  it('unsaved_ok without a fresh answer from the person is refused', async () => {
    const id = finished('no-answer', conflict)
    said('main', 'close the finished ones', Date.now() - 60 * 60_000, 'user')
    h.kv.set('x', 'y')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep', unsaved_ok: true })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
  })
})

describe("the person's own doors", () => {
  let probeAsked: { title: string; detail: string }[] = []
  beforeEach(() => {
    probeAsked = []
    tools.registerConductorIpc()
  })
  const click = (id: string): Promise<unknown> => h.ipc.get('conductor:close')!({}, 'w1', id) as Promise<unknown>

  it("the card's Close asks first, naming the work, and a No keeps it open as Not finished", async () => {
    tools.setConfirmCloseProbe(async (c) => {
      probeAsked.push(c)
      return false
    })
    const id = finished('click-no', edits)
    await click(id)
    expect(probeAsked).toHaveLength(1)
    expect(probeAsked[0].detail).toMatch(/unsaved work/)
    expect(closed(id)).toBe(false)
    expect(noteOf(id)).toMatch(/^Not finished: unsaved work/)
  })

  it("the card's Close with a Yes closes it, the folder stays", async () => {
    tools.setConfirmCloseProbe(async () => true)
    const id = finished('click-yes', ahead)
    await click(id)
    expect(closed(id)).toBe(true)
    expect(existsSync(join(h.proj, '.worktrees', 'click-yes', 'b.txt'))).toBe(true)
  })

  it("with no way to ask (a test run) the card's Close on work keeps it open", async () => {
    tools.setConfirmCloseProbe(async () => false)
    const id = finished('click-quiet', edits)
    await click(id)
    expect(closed(id)).toBe(false)
  })

  it("a clean agent closes on the click without any question", async () => {
    tools.setConfirmCloseProbe(async (c) => {
      probeAsked.push(c)
      return false
    })
    const id = finished('click-clean', () => undefined)
    await click(id)
    expect(probeAsked).toHaveLength(0)
    expect(closed(id)).toBe(true)
  })

  it("the phone's Close is refused for an agent with work, and works for a clean one", async () => {
    const dirty = finished('phone-dirty', edits)
    const clean = finished('phone-clean', () => undefined)
    expect(await tools.conductorSessionAction('w1', dirty, 'close')).toBe(false)
    expect(closed(dirty)).toBe(false)
    expect(await tools.conductorSessionAction('w1', clean, 'close')).toBe(true)
    expect(closed(clean)).toBe(true)
  })
})

describe('every close goes through the one gate', () => {
  it('conductor-tools has no bare closeSession outside closeIfSafe and the person-only doors', () => {
    const src = readFileSync(join(__dirname, 'conductor-tools.ts'), 'utf8')
    const calls = [...src.matchAll(/closeSession\((?:db|getDb\(\)), (?:r\.chatId|s\.chatId|chatId|String\(chatId\))\)/g)]
    const lines = calls.map((m) => src.slice(0, m.index).split('\n').length)
    const ctx = (l: number): string => src.split('\n').slice(Math.max(0, l - 14), l).join('\n')
    const gated = lines.filter((l) => /closeIfSafe/.test(ctx(l)))
    // The rest: Main's close after the person's own "Close it" (personsGo), the card's click after its
    // confirm (heldWork + confirmCloseProbe), the phone's after heldWork.
    const person = lines.filter(
      (l) => !gated.includes(l) && /personsGo|heldWork|confirmCloseProbe|override/.test(ctx(l))
    )
    expect(lines.length - gated.length).toBeLessThanOrEqual(3)
    expect(gated.length).toBeGreaterThanOrEqual(2)
    expect(person.length + gated.length).toBe(lines.length)
  })
})
