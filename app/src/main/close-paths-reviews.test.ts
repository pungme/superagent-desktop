import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, closed, said, ahead, edits, reviewer, finished, sweepTwice } from '../test/close-paths-project'

/**
 * Reviewers on every close path (close-paths.test.ts has the other agents).
 */
describe('a finished reviewer that made nothing itself (2026-12-25, 14 refused closes)', { timeout: 90_000 }, () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    git(h.proj, 'checkout', '-q', '-b', 'authors-branch')
    writeFileSync(join(h.proj, 'a.txt'), 'the work\n')
    commit(h.proj, 'the author made this')
    git(h.proj, 'checkout', '-q', 'main')
  })
  const onAuthors = (wt: string): void => void git(wt, 'reset', '-q', '--hard', 'authors-branch')
  const close = (id: string, extra = {}): Promise<{ content: { text: string }[]; isError?: boolean }> =>
    server.get('conductor_close_session')!({ chatId: id, ...extra })

  it('closes in the sweep, in the heartbeat tidy and by the tool, with no question for the person', async () => {
    const [a, b, c] = ['by-sweep', 'by-tidy', 'by-tool'].map((n) => reviewer(n, onAuthors))
    expect((await close(c, { how: 'merge' })).content[0].text).toMatch(/^Closed/)
    // `merge` landed nothing: the author's work is not the reviewer's to land.
    expect(readFileSync(join(h.proj, 'a.txt'), 'utf8')).toBe('a\n')
    db().prepare("UPDATE chats SET conductorReviewOf = NULL WHERE id = ?").run(a)
    await tools.tidyProject('w1', { personAsked: false })
    expect([closed(a), closed(b)]).toEqual([false, true])
    await tools.autoCloseSweep()
    expect(closed(a)).toBe(true)
    expect(h.sent).toEqual([])
    expect(existsSync(join(h.proj, '.worktrees', 'by-sweep', 'a.txt'))).toBe(true)
  })

  it('own work: refused with what to do next, never a question, the same reason again', async () => {
    const id = reviewer('own', (wt) => {
      onAuthors(wt)
      ahead(wt)
    })
    await tools.autoCloseSweep()
    for (let i = 0; i < 2; i++) {
      const out = await close(id, { how: 'keep' })
      expect(out.isError).toBe(true)
      expect(out.content[0].text).toMatch(/^Not closed: Not finished: unmerged work .*Next: .*commits of its own/)
      expect(out.content[0].text).not.toMatch(/ask block|moment ago/)
    }
    // Taken back: the next call looks again at once, not after ten minutes.
    git(join(h.proj, '.worktrees', 'own'), 'reset', '-q', '--hard', 'authors-branch')
    expect((await close(id)).content[0].text).toMatch(/^Closed/)
  })

  it('unsaved edits: it is told itself, the person is not asked', async () => {
    const id = reviewer('own-edits', edits)
    // `unsaved_ok` without a word from the person changes nothing.
    for (const extra of [{}, { how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' }]) {
      const out = await close(id, extra)
      expect(out.content[0].text).toMatch(/was told to save or discard/)
      expect(out.content[0].text).not.toMatch(/ask block/)
    }
    await new Promise((r) => setTimeout(r, 50))
    expect(h.sent.map((s) => s.chatId)).toEqual([id])
    expect(closed(id)).toBe(false)
    // Told, it is not Done for a while: still no question.
    db().prepare("UPDATE chats SET conductorState = 'idle' WHERE id = ?").run(id)
    const later = await close(id, { how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' })
    expect(later.content[0].text).toMatch(/Do not ask the person/)
    expect(later.content[0].text).not.toMatch(/ask block/)
  })
})

describe('a failed review whose problems are still there stays open', { timeout: 90_000 }, () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  let author: string
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    db().exec('CREATE TABLE chat_events (chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT)')
    author = finished('maker', ahead)
    db().prepare("UPDATE chats SET conductorState = 'waiting' WHERE id = ?").run(author)
  })
  let seq = 0
  /** A reviewer of `author` standing on the author's commits, with its brief and verdict. */
  const review = (name: string, verdict: string, brief: string, agoMin: number): string => {
    const id = reviewer(name, (wt) => void git(wt, 'reset', '-q', '--hard', 'maker'))
    db().prepare('UPDATE chats SET conductorReviewOf = ?, conductorStateWhy = ? WHERE id = ?').run(author, `verdict: ${verdict}`, id)
    const put = db().prepare('INSERT INTO chat_events VALUES (?, ?, ?, ?, ?)')
    const at = Date.now() - agoMin * 60_000
    put.run(id, ++seq, at, 'user', JSON.stringify({ kind: 'user', text: brief }))
    put.run(id, ++seq, at + 60_000, 'assistant', JSON.stringify({ kind: 'assistant', text: `VERDICT: ${verdict}\nSUMMARY: s` }))
    return id
  }
  const all = async (): Promise<void> => {
    await sweepTwice()
    await tools.tidyProject('w1', { personAsked: false })
    await tools.tidyProject('w1', { personAsked: true })
  }
  const tool = async (id: string): Promise<string> =>
    (await server.get('conductor_close_session')!({ chatId: id, how: 'keep' })).content[0].text

  it('not by the sweep, the tidy or the tool, also after a day; a passed one goes', async () => {
    const bad = review('bad', 'fail', 'Check the screens.', 60)
    const good = review('good-first', 'pass', 'Check the words.', 90)
    await all()
    await tools.autoCloseSweep(Date.now() + 26 * 3_600_000)
    const text = await tool(bad)
    expect(text).toMatch(/^Not closed: .* found problems .*Next: nothing/)
    expect(text).not.toMatch(/ask block/)
    expect([closed(bad), closed(good)]).toEqual([false, true])
  })

  it('"Done" is not landed: only when the author\'s commits are on main, or it is closed', async () => {
    const bad = review('bad2', 'fail', 'Check the screens.', 60)
    db().prepare("UPDATE chats SET conductorState = 'done' WHERE id = ?").run(author)
    // Git not read yet, then one commit off main.
    await sweepTwice()
    expect(closed(bad)).toBe(false)
    h.git.set(join(h.proj, '.worktrees', 'maker'), { unmerged: 1 })
    await sweepTwice()
    expect(closed(bad)).toBe(false)
    db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(author)
    await tools.autoCloseSweep()
    expect(closed(bad)).toBe(true)
  })

  it("closes once the author's work is on main", async () => {
    const bad = review('bad3', 'fail', 'Check the screens.', 60)
    git(h.proj, 'merge', '-q', '--ff-only', 'maker')
    h.git.set(join(h.proj, '.worktrees', 'maker'), { unmerged: 0 })
    said(author, 'Fixed the findings. It is on main.\n\nDONE', Date.now() - 20 * 60_000)
    db().prepare("UPDATE chats SET conductorState = 'done' WHERE id = ?").run(author)
    await sweepTwice()
    await tools.autoCloseSweep()
    expect(closed(bad)).toBe(true)
  })

  it('a verdict seconds old on work already on main stays, and so does its author, until the author answers it', async () => {
    git(h.proj, 'merge', '-q', '--ff-only', 'maker')
    h.git.set(join(h.proj, '.worktrees', 'maker'), { unmerged: 0 })
    db().prepare("UPDATE chats SET conductorState = 'done' WHERE id = ?").run(author)
    const bad = review('fresh', 'fail', 'Check the screens.', 1)
    db().prepare("UPDATE chat_events SET ts = ? WHERE chatId = ? AND kind = 'assistant'").run(Date.now() - 6_000, bad)
    await sweepTwice()
    await all()
    await tools.autoCloseSweep(Date.now() + 26 * 3_600_000)
    expect([closed(bad), closed(author)]).toEqual([false, false])
    // The author finishes a turn after the verdict, its commits on main: answered.
    said(author, 'Fixed the findings. It is on main.\n\nDONE', Date.now())
    await tools.autoCloseSweep(Date.now() + 10 * 60_000)
    expect(closed(bad)).toBe(true)
  })

  it('a review of something else never takes its place, a re-review of the same points does', async () => {
    const bad = review('ui', 'fail', 'Check the screens.', 90)
    review('sec', 'pass', 'Security review: check the endpoint.', 60)
    await all()
    expect(closed(bad)).toBe(false)
    review('ui-again', 'pass', `This is the one re-review, after #${(db().prepare('SELECT ticketNumber t FROM chats WHERE id = ?').get(bad) as { t: number }).t} returned FAIL.`, 30)
    await tools.autoCloseSweep(Date.now() + 40_000)
    expect(closed(bad)).toBe(true)
  })

  it('the Conductor has to say which failed review a new one checks again', async () => {
    const bad = review('ask-which', 'fail', 'Check the screens.', 60)
    const t = (id: string): number => (db().prepare('SELECT ticketNumber t FROM chats WHERE id = ?').get(id) as { t: number }).t
    const out = await server.get('conductor_review')!({ ticket: t(author), asked: 'a', criteria: 'c' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toContain(`rereview_of: ${t(bad)}`)
  })

  it('"close #N" in the person\'s own words still closes it', async () => {
    const bad = review('bad4', 'fail', 'Check the screens.', 60)
    said('main', 'close the finished ones', Date.now() - 2_000, 'user')
    expect(await tool(bad)).toMatch(/^Not closed/)
    said('main', `close #${(db().prepare('SELECT ticketNumber t FROM chats WHERE id = ?').get(bad) as { t: number }).t}`, Date.now() - 1_000, 'user')
    expect(await tool(bad)).toMatch(/^Closed/)
  })
})
