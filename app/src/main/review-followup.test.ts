import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, said, finished, closed, sweepTwice } from '../test/close-paths-project'
import { reviewChip, reviewNote, reviewerBrief } from '../shared/conductor-review'
import { stateLabel, type ConductorSession } from '../shared/conductor'
import { isNews, type FollowBatch, type FollowCard, type ReviewTold } from '../shared/review-followup'

import { createReviewFollower, type FollowDeps } from './review-followup'

/** Why "needs fixes" stayed for good (2026-12-28): real git, the real tools; the counts are in .superagent/needs-fixes. */
type Out = { content: { text: string }[]; isError?: boolean }
const FINDINGS = 'FINDINGS:\n[major] a.txt:1 the total is wrong — evidence — add them\n[blocker] a.txt:2 data is lost — evidence — save first'
const REPORT = `VERDICT: fail\nSUMMARY: Two real ones.\n${FINDINGS}`
const HOUR = 3_600_000

describe('a failed review is followed up', { timeout: 90_000 }, () => {
  let author: string
  let review: string
  let other: string
  let reviewNo: number
  let reviewed: string
  const main = new Map<string, (i: unknown) => Promise<Out>>()
  const wt = (n: string): string => join(h.proj, '.worktrees', n)
  const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD').trim()
  const no = (id: string): number => (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
  const card = (id = author): ConductorSession =>
    tools.sessionsOf({ workspaceId: 'w1', chatId: 'main' } as never, true).find((s) => s.chatId === id)!
  const chip = (): string | null => reviewChip(card().review)
  const check = async (i: object): Promise<string> =>
    (await main.get('conductor_check_review')!({ review: reviewNo, checked_by: no(other), ...i })).content[0].text
  const fix = (): string => {
    writeFileSync(join(wt('author'), 'a.txt'), 'total = one + two\nsave the data first\n')
    commit(wt('author'), 'fix the findings')
    said(author, 'Both fixed.\n\nDONE', Date.now() - HOUR)
    return head(wt('author'))
  }
  const looked = 'Read the function and ran its test: it passes now'
  const all = (sha: string): object[] => [
    { n: 1, result: 'fixed', fixed_in: sha, file: 'a.txt', quote: 'total = one + two', evidence: looked },
    { n: 2, result: 'fixed', fixed_in: sha, file: 'a.txt', quote: 'save the data first', evidence: looked }
  ]
  const land = (): void => void git(h.proj, 'merge', '-q', '--ff-only', 'author')
  const wrote = (text: string, ts: number, via = 'conductor'): void =>
    void db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'user', ?, ?)").run(author, ts, JSON.stringify({ text, via }))
  const put = (o: object): void =>
    void db().prepare('UPDATE chats SET conductorReview = json_patch(conductorReview, ?) WHERE id = ?').run(JSON.stringify(o), author)
  /** What the clean-up does with a finished reviewer: chat, messages and folder go. */
  const deleteReviewer = (): void => {
    db().prepare('DELETE FROM chats WHERE id = ?').run(review)
    db().prepare('DELETE FROM chat_events WHERE chatId = ?').run(review)
    git(h.proj, 'worktree', 'remove', '--force', wt('review'))
  }
  /** An id no other test had: the app remembers some answers per chat for half a minute. */
  let nth = 0
  const own = (id: string): string => {
    const now = `${id}-${++nth}`
    db().prepare('UPDATE chats SET id = ? WHERE id = ?').run(now, id)
    h.events.set(now, h.events.get(id) ?? [])
    return now
  }
  let clock = 0
  /** Later than every throttle of the looks at git. */
  const cards = async (): Promise<FollowCard[]> => tools.followCards('w1', Date.now() + (clock += 10 * 60_000))
  const mainIs = async (want: string | null): Promise<void> => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    await vi.waitFor(() => expect(chip()).toBe(want), { timeout: 20_000, interval: 50 })
  }

  beforeEach(() => {
    clock = 0
    db().exec('CREATE TABLE chat_events (seq INTEGER PRIMARY KEY, chatId TEXT, kind TEXT, ts INTEGER, data TEXT)')
    author = own(finished('author', (d) => {
      writeFileSync(join(d, 'a.txt'), 'total = one\nlose the data at once\n')
      commit(d, 'the work')
    }))
    other = finished('other', () => undefined)
    review = own(finished('review', () => undefined))
    reviewNo = no(review)
    reviewed = head(wt('author'))
    db().prepare("UPDATE chats SET title = 'Review: the work', conductorReviewOf = ?, conductorStateWhy = 'verdict: fail' WHERE id = ?").run(author, review)
    // Dated a moment on: the reflog has whole seconds.
    db().prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
      JSON.stringify({ state: 'needs-fixes', verdict: 'fail', summary: `SUMMARY: Two real ones.\n${FINDINGS}`, rounds: 2, reviewerChatId: review, reviewerTicket: reviewNo, target: 'branch', signature: '', at: Date.now() }),
      author
    )
    db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'assistant', ?, ?)").run(review, Date.now() - 5 * HOUR, JSON.stringify({ text: REPORT }))
    main.clear()
    tools.registerConductorTools({ registerTool: (n: string, _d: unknown, fn: never) => void main.set(n, fn) } as never, { chatId: 'main' })
  })
  afterEach(() => void vi.useRealTimers())

  it('its reviewer was deleted: the findings and the reviewed version are still found, and the card can be cleared', async () => {
    await new Promise((r) => setTimeout(r, 1_100)) // the fix is a later second in the reflog
    const sha = fix()
    deleteReviewer()
    expect(await check({})).toMatch(new RegExp(`found 2 problems in ${reviewed.slice(0, 8)}:\\n1\\. \\[major\\]`))
    // One of them is still there: it stays red, and says so.
    expect(await check({ revision: sha, findings: [all(sha)[0], { n: 2, result: 'open', evidence: 'Killed the app while saving: the file was empty' }] })).toMatch(/still open/i)
    expect(chip()).toBe('needs fixes')
    expect(await check({ revision: sha, findings: [all(sha)[1]] })).toMatch(/^Recorded/)
    expect(chip()).toBe('fixes checked')
  })

  it("its own card says something else by now: the author's still names the fail, so it can be checked", async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    db().prepare("UPDATE chats SET conductorStateWhy = 'checked by the Conductor', conductorClosedAt = 1 WHERE id = ?").run(review)
    expect(await check({})).toMatch(/found 2 problems/)
  })

  it('what was checked still stands after the reviewer is deleted', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    await check({ revision: sha, findings: all(sha) })
    expect(chip()).toBe('fixes checked')
    deleteReviewer()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    expect(chip()).toBe('fixes checked')
  })

  it('a report cut short on the card is never checked from there; the one kept at the verdict is', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    put({ summary: `${FINDINGS}\n${'x'.repeat(3000 - FINDINGS.length - 1)}` })
    // The verdict comes in as the app sees it.
    await tools.handleReviewTurn(review, REPORT, async () => ({ ok: true }))
    const kept = h.kv.get(`conductor.reviewReport:${review}`)
    deleteReviewer()
    h.kv.delete(`conductor.reviewReport:${review}`)
    expect(await check({})).toMatch(/no longer kept in full.*rereview_of/)
    h.kv.set(`conductor.reviewReport:${review}`, kept!)
    expect(await check({})).toMatch(/found 2 problems/)
  })

  it('the Conductor pointed the reviewer at another commit: the version is not guessed', async () => {
    await new Promise((r) => setTimeout(r, 1_100))
    const sha = fix()
    wrote(`Your re-review is running, and I pointed it at ${sha.slice(0, 8)}.`, Date.now())
    deleteReviewer()
    expect(await check({ revision: sha, findings: all(sha) })).toMatch(/not known or no longer in git/)
    said(author, 'Fixed', Date.now() + 1_000)
    expect(await cards()).toMatchObject([{ kind: 'rereview', review: reviewNo }])
    // That extra review was had: no third, fourth, fifth.
    put({ rounds: 3 })
    expect(await cards()).toEqual([])
  })

  it('its author has no folder any more: cleared once all of it is checked and on main', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    git(h.proj, 'worktree', 'remove', '--force', wt('author'))
    await check({ revision: sha, findings: all(sha) })
    expect(chip()).toBe('needs fixes')
    land()
    await mainIs('fixes checked')
  })

  it('news is an answer, in words or in commits: not silence, not other work, not main coming in', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    wrote(`Review #${reviewNo} failed, fix both findings`, Date.now() - 4 * HOUR)
    expect(await cards()).toEqual([])
    writeFileSync(join(h.proj, 'b.txt'), 'other work\n')
    commit(h.proj, 'other work')
    git(wt('author'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-edit', 'main')
    expect(await cards()).toEqual([])
    const sha = fix()
    const [first] = await cards()
    expect(first).toMatchObject({ kind: 'check', review: reviewNo, landed: false, head: sha, checks: 0 })
    land()
    expect(await cards()).toMatchObject([{ kind: 'check', landed: true }])
    // Main was told; nothing new happens, so nothing is looked at.
    const t: ReviewTold = { reviewer: review, at: Date.now(), checks: 0, landed: true, head: sha, answer: first.answer }
    h.kv.set(`conductor.reviewTold:${author}`, JSON.stringify(t))
    expect(await cards()).toEqual([])
    expect(chip()).toBe('checking fixes')
    expect(card().review?.state).toBe('needs-fixes')
    // One is still there: red again, and quiet until a commit touches the file it is about.
    await check({ revision: sha, findings: [{ n: 2, result: 'open', evidence: 'Killed the app while saving: the file was empty' }] })
    expect(chip()).toBe('needs fixes')
    writeFileSync(join(h.proj, 'c.txt'), 'elsewhere\n')
    commit(h.proj, 'elsewhere')
    expect(await cards()).toEqual([])
    writeFileSync(join(h.proj, 'a.txt'), 'total = one + two\nsave the data first, then the rest\n')
    commit(h.proj, 'really fixed')
    expect(await cards()).toMatchObject([{ kind: 'check', landed: true, checks: 1 }])
  })

  it('what was found while the Conductor got busy is found again at the next look, not five minutes later', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    fix()
    const [c] = await cards()
    expect(await tools.followCards('w1', Date.now() + clock + 30_000)).toEqual([c])
  })

  it('findings the author never got are named once, not when they were sent', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    expect(await cards()).toMatchObject([{ kind: 'unsent', review: reviewNo }])
    wrote(`Review #${reviewNo} failed, fix both findings`, Date.now() - 4 * HOUR)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    expect(await cards()).toEqual([])
  })

  // ---- review #708: each of these failed on c1586272 ------------------------------------------------------

  it('failed again by the same reviewer, whose chat is then deleted: the old checks do not cover the new finding', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    await check({ revision: sha, findings: all(sha) })
    expect(chip()).toBe('fixes checked')
    const newer = 'VERDICT: fail\nFINDINGS:\n[blocker] a.txt:2 a new loss of data remains'
    db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'assistant', ?, ?)").run(review, Date.now() + 1000, JSON.stringify({ text: newer }))
    await tools.handleReviewTurn(review, newer, async () => ({ ok: true }))
    expect(chip()).toBe('needs fixes')
    deleteReviewer()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    expect(chip()).toBe('needs fixes')
    expect(await check({})).toContain('a new loss of data remains')
    // The commit it had in front of it when it failed again is no fix for what it found there.
    expect(await check({ revision: sha, findings: [{ ...all(sha)[1], n: 1 }] })).toMatch(/already there when the review found the problem/)
    expect(chip()).toBe('needs fixes')
  })

  it('a second fail that is not in its chat yet, or was never dated, is not covered either', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    await check({ revision: sha, findings: all(sha) })
    await tools.handleReviewTurn(review, 'VERDICT: fail\nFINDINGS:\n[major] a.txt:1 another one', async () => ({ ok: true }))
    expect(chip()).toBe('needs fixes')
    // Checks whose own verdict is not known any more prove nothing.
    h.kv.delete(`conductor.reviewReport:${review}`)
    deleteReviewer()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    expect(chip()).toBe('needs fixes')
  })

  const undo = (sha: string): void => void git(h.proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'revert', '--no-edit', sha)
  it.each(['gone', 'there'])('a checked fix that main takes back is open again, its author %s, and the Conductor hears of it once', async (folder) => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    land()
    await check({ revision: sha, findings: all(sha) })
    expect(chip()).toBe('fixes checked')
    undo(sha)
    if (folder === 'gone') git(h.proj, 'worktree', 'remove', '--force', wt('author'))
    await mainIs('needs fixes')
    expect(await check({})).toMatch(/open, by Superagent at [0-9a-f]{8}: The fix [0-9a-f]{8} was taken back on main/)
    const [c, ...more] = await cards()
    expect([c.kind, more.length]).toEqual(['undone', 0])
    // Fixed anew: it takes a new check to clear it.
    writeFileSync(join(h.proj, 'a.txt'), 'total = one + two\nsave the data first\n')
    commit(h.proj, 'fix it again')
    await mainIs('needs fixes')
    expect(await cards()).toMatchObject([{ kind: 'check' }])
    await check({ revision: head(h.proj), findings: all(head(h.proj)) })
    if (folder === 'gone') expect(chip()).toBe('fixes checked')
  })

  it('half of a fix taken back opens that finding; later work over the same lines opens none', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    land()
    await check({ revision: sha, findings: all(sha) })
    git(h.proj, 'worktree', 'remove', '--force', wt('author'))
    writeFileSync(join(h.proj, 'a.txt'), 'total = sum(all)\nkeep every byte\n')
    commit(h.proj, 'other work')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    chip()
    await new Promise((r) => setTimeout(r, 1_500))
    expect(chip()).toBe('fixes checked')
    writeFileSync(join(h.proj, 'a.txt'), 'total = one + two\nlose the data at once\n')
    commit(h.proj, 'back to the old one')
    await mainIs('needs fixes')
    expect(await check({})).toMatch(/1\. \[major\][^\n]*\n {3}fixed in[^]*2\. \[blocker\][^\n]*\n {3}open, by Superagent/)
  })

  it('an author who answers without a commit is heard, once per answer', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    wrote(`Review #${reviewNo} failed, fix both findings`, Date.now() - 4 * HOUR)
    said(author, 'The finding is not a problem; please independently check the existing code.', Date.now() - HOUR)
    const [c, ...more] = await cards()
    expect([c.kind, more.length, isNews(c, null, Date.now())]).toEqual(['check', 0, true])
    const t: ReviewTold = { reviewer: review, at: Date.now(), checks: 0, landed: c.landed, head: c.head, answer: c.answer }
    h.kv.set(`conductor.reviewTold:${author}`, JSON.stringify(t))
    expect(await cards()).toEqual([])
    said(author, 'The header is done as well.', Date.now())
    expect(await cards()).toEqual([])
    said(author, `As I said about #${reviewNo}: the caller saves it already.`, Date.now() + 1000)
    const [next] = await cards()
    expect(isNews(next, t, Date.now())).toBe(true)
  })

  it('its author was deleted: the failed review is still followed up, stays open, and can be settled', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    db().prepare('DELETE FROM chats WHERE id = ?').run(author)
    expect(await cards()).toMatchObject([{ kind: 'orphan', chatId: review, review: reviewNo, landed: false }])
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 48 * HOUR })
    await tools.autoCloseSweep()
    await tools.autoCloseSweep()
    await tools.tidyProject('w1', { personAsked: true })
    expect((await main.get('conductor_close_session')!({ ticket: reviewNo })).content[0].text).toMatch(/^Not closed/)
    expect(closed(review)).toBe(false)
    land()
    await check({ revision: sha, findings: all(sha) })
    expect(stateLabel(card(review))).toBe('Reviewed · problems resolved')
    expect(await cards()).toEqual([])
  })

  describe('reviews past the cap', () => {
    const load = (cores: string): void => {
      writeFileSync(join(h.proj, '.git', 'load'), cores)
      process.env.COVE_E2E_LOAD = join(h.proj, '.git', 'load')
    }
    afterEach(() => {
      for (const q of tools.spawnQueue.held()) tools.spawnQueue.drop(q.chatId)
      delete process.env.COVE_E2E_LOAD
    })
    /** A second author whose review nobody can check point by point either. */
    let other2 = ''
    const second = (): void => {
      const id = finished('second', (d) => {
        writeFileSync(join(d, 'z.txt'), 'other\n')
        commit(d, 'other work')
      })
      other2 = own(id)
      db().prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
        JSON.stringify({ state: 'needs-fixes', verdict: 'fail', summary: 'It does not work.', rounds: 2, reviewerChatId: 'long-gone', reviewerTicket: 900, target: 'branch', signature: '', at: Date.now() - 6 * HOUR }),
        other2
      )
      said(other2, 'The review is right, fixed.', Date.now() - HOUR)
    }
    const again = async (a: string, n: number): Promise<string> =>
      (await main.get('conductor_review')!({ ticket: no(a), rereview_of: n, asked: 'x', criteria: 'y' })).content[0].text
    const unreadable = (): void => {
      db().prepare('DELETE FROM chat_events').run()
      put({ summary: 'It does not work.', signature: 'old', at: Date.now() - 6 * HOUR })
      said(author, 'The review is right, fixed.', Date.now() - HOUR)
    }

    it('run one at a time, also when two are asked for at once, and the next is named when that one is done', async () => {
      load('1 8')
      unreadable()
      second()
      expect((await cards()).map((c) => c.kind)).toEqual(['rereview', 'rereview'])
      h.kv.set(`conductor.reviewTold:${other2}`, JSON.stringify({ reviewer: 'long-gone', at: Date.now(), checks: 0, landed: false, head: 'x' }))
      const both = await Promise.all([again(author, reviewNo), again(other2, 900)])
      expect(both[0]).toMatch(/^Review 3 of .* started/)
      expect(both[1]).toMatch(/^Not started: the extra review #\d+ is still under way/)
      // Not lost: it counts as not told, and comes when the way is free.
      expect(h.kv.get(`conductor.reviewTold:${other2}`)).toBeUndefined()
      expect(await cards()).toEqual([])
      put({ state: 'verified' })
      expect(await cards()).toMatchObject([{ kind: 'rereview', chatId: other2 }])
      expect(await again(other2, 900)).toMatch(/^Review 3 of .* started/)
    })

    const HAD = 'needs-fixes'
    const stateOf = (id: string): string => (JSON.parse((db().prepare('SELECT conductorReview AS r FROM chats WHERE id = ?').get(id) as { r: string }).r) as { state: string }).state
    const startOne = async (): Promise<string> => {
      load('1 8')
      unreadable()
      second()
      expect(await again(author, reviewNo)).toMatch(/^Review 3 of .* started/)
      return (JSON.parse(h.kv.get('conductor.extraRunning:w1')!) as { chatId: string }).chatId
    }
    const later = (hours: number): void => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + hours * HOUR })

    it('one under way keeps its place however long it takes, and gives it back with its verdict', async () => {
      const running = await startOne()
      later(25)
      expect(await again(other2, 900)).toMatch(/^Not started: the extra review #\d+ is still under way/)
      // Days later it still speaks.
      later(30)
      db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'tool_use', ?, '{}')").run(running, Date.now() - HOUR)
      expect(await again(other2, 900)).toMatch(/still under way/)
      await tools.handleReviewTurn(running, 'VERDICT: pass\nSUMMARY: fine.\nNOT VERIFIED: none\nFINDINGS: none', async () => ({ ok: true }))
      expect(stateOf(author)).toBe('verified')
      expect(await again(other2, 900)).toMatch(/^Review 3 of .* started/)
    })

    it('one held for a busy Mac keeps its place too', async () => {
      load('1000 8')
      onTestFinished(() => void vi.unstubAllEnvs())
      vi.stubEnv('COVE_E2E_FREEMEM', '6400')
      vi.stubEnv('COVE_E2E_MEMPRESSURE', '4')
      unreadable()
      second()
      expect(await again(author, reviewNo)).toMatch(/^Queued: review 3/)
      later(72)
      expect(await again(other2, 900)).toMatch(/still under way/)
    })

    it.each(['deleted', 'closed', 'silent for two days'])('one that was %s frees the way, and its author says "needs fixes" again', async (how) => {
      const running = await startOne()
      expect(stateOf(author)).toBe('reviewing')
      if (how === 'deleted') db().prepare('DELETE FROM chats WHERE id = ?').run(running)
      else if (how === 'closed') db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(running)
      else later(49)
      expect((await cards()).map((c) => c.chatId)).toContain(author)
      expect(stateOf(author)).toBe(HAD)
      expect(chip()).toBe('needs fixes')
      expect(await again(other2, 900)).toMatch(/^Review 3 of .* started/)
    })

    it('wait for a busy Mac like every other agent, with their brief kept', async () => {
      load('1000 8')
      onTestFinished(() => void vi.unstubAllEnvs())
      vi.stubEnv('COVE_E2E_FREEMEM', '6400')
      vi.stubEnv('COVE_E2E_MEMPRESSURE', '4')
      unreadable()
      expect(await again(author, reviewNo)).toMatch(/^Queued: review 3/)
      expect(h.sent).toEqual([])
      const [q] = tools.spawnQueue.held('w1')
      await tools.spawnQueue.release(q.chatId)
      expect(h.sent.map((s) => s.chatId)).toEqual([q.chatId])
    })

    it('have a limit per day that survives a restart', async () => {
      load('1 8')
      unreadable()
      h.kv.set('conductor.extraReviews:w1', JSON.stringify(Array.from({ length: 6 }, (_, n) => ({ chatId: `x${n}`, at: Date.now() - n * HOUR }))))
      expect(await cards()).toEqual([])
      expect(await again(author, reviewNo)).toMatch(/^Not started: 6 extra reviews .* limit/)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 23.5 * HOUR })
      expect(await cards()).toMatchObject([{ kind: 'rereview' }])
    })

    it('one agent checks a whole batch: a second one for the same reviews is refused while the first is at it', async () => {
      load('1 8')
      h.kv.set('conductor.followBatch:w1', JSON.stringify({ at: Date.now(), pending: true, cards: [author], reviews: [reviewNo, 900] }))
      const spawn = async (task: string, title: string): Promise<string> =>
        (await main.get('conductor_spawn_session')!({ task, title, role: 'reviewer', newTopic: 'its own job' })).content[0].text
      expect(await spawn(`Check the findings of #${reviewNo} and #900`, 'Check findings')).toMatch(/^Started/)
      expect(await spawn('Check the findings of #900 in depth', 'Look at the older review')).toMatch(/^No new session started: .* already checks these reviews/)
      expect(await spawn('Look at the colours of the login page', 'Login colours')).toMatch(/^Started/)
    })
  })

  describe('a failed review that names no finding (#517, "i have to say this all the time can we not")', () => {
    const LIVE = 'saving on the live server, no test account'
    const NONE = `VERDICT: fail\nSUMMARY: No defect shown.\nNOT VERIFIED: ${LIVE}\nFINDINGS: none`
    const asked = 'If it shows my photo before i should be able to use that'
    let load = ''
    beforeEach(() => {
      load = join(h.proj, '..', `load-${Math.random()}`)
      writeFileSync(load, '1 8')
      vi.stubEnv('COVE_E2E_LOAD', load)
      db().prepare('DELETE FROM chat_events').run()
      const brief = reviewerBrief({ asked, claims: 'all works', criteria: 'It is saved after a restart', target: 'branch', ui: true, title: 'the work' })
      const put1 = db().prepare('INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, ?, ?, ?)')
      put1.run(review, 'user', Date.now() - 6 * HOUR, JSON.stringify({ text: brief }))
      put1.run(review, 'assistant', Date.now() - 5 * HOUR, JSON.stringify({ text: NONE }))
      h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
      put({ summary: NONE.split('\n').slice(1).join('\n'), signature: '1|a.txt', at: Date.now() - 6 * HOUR })
    })
    afterEach(() => void vi.unstubAllEnvs())
    const answer = (text = 'The review is right that nobody tried it live. I did now: saved, restarted, still there.'): void => said(author, text, Date.now() - HOUR)
    const told: string[] = []
    /** The app's own follower on the real cards; every look is one a while later. */
    const look = async (): Promise<void> => {
      const f = createReviewFollower({
        now: () => Date.now() + clock,
        projects: () => [{ workspaceId: 'w1', mainChatId: 'main' }],
        cards: () => cards(),
        told: (id) => JSON.parse(h.kv.get(`conductor.reviewTold:${id}`) ?? 'null') as ReviewTold | null,
        setTold: (id, t) => void h.kv.set(`conductor.reviewTold:${id}`, JSON.stringify(t)),
        busy: () => false,
        failed: () => false,
        loaded: () => false,
        send: async (_id, text) => (told.push(text), { ok: true }),
        changed: () => undefined,
        reviewAgain: tools.reviewAgain
      })
      await f.sweep()
    }
    const rv = (): { state: string; rounds: number; reviewerChatId: string; bound?: string } =>
      JSON.parse((db().prepare('SELECT conductorReview AS r FROM chats WHERE id = ?').get(author) as { r: string }).r)
    const verdictOf = async (text: string): Promise<string[]> => {
      const id = rv().reviewerChatId
      const out: string[] = []
      db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'assistant', ?, ?)").run(id, Date.now(), JSON.stringify({ text }))
      await tools.handleReviewTurn(id, text, async (_c, t) => (out.push(t), { ok: true }))
      return out
    }
    beforeEach(() => void (told.length = 0))

    it('says what it could not check, and waits for its author', async () => {
      expect([chip(), reviewNote(card().review)]).toEqual(['not tested yet', `No problem found. Not tested yet: ${LIVE}`])
      await look()
      expect(rv().reviewerChatId).toBe(review)
    })

    it('once the author answered, one new review starts by itself, with what was asked and what is missing', async () => {
      answer()
      await look()
      expect(told).toEqual([])
      expect(chip()).toBe('reviewing')
      expect(rv()).toMatchObject({ rounds: 3, bound: reviewed })
      const brief = h.sent.find((x) => x.chatId === rv().reviewerChatId)!.text
      for (const has of [asked, 'It is saved after a restart', `It could not check: ${LIVE}`, 'saved, restarted, still there', 'NOT VERIFIED:', 'in BOTH light and dark mode'])
        expect(brief).toContain(has)
      const first = rv().reviewerChatId
      await look()
      await look()
      expect(rv().reviewerChatId).toBe(first)
      expect(told).toEqual([])
    })

    it('its pass settles the card for that version only', async () => {
      answer()
      await look()
      await verdictOf('VERDICT: pass\nSUMMARY: Saved live, twice.\nNOT VERIFIED: none\nFINDINGS: none')
      expect(chip()).toBe('verified')
      writeFileSync(join(wt('author'), 'later.txt'), 'nobody saw this\n')
      await mainIs('new work since review')
      expect(reviewNote(card().review)).toBe('Since its review: its folder has unsaved changes in later.txt')
      commit(wt('author'), 'one more thing')
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
      await vi.waitFor(() => expect((card(), reviewNote(card().review))).toMatch(/nobody looked at [0-9a-f]{8} "one more thing"/), { timeout: 20_000, interval: 50 })
      await sweepTwice(Date.now() + 48 * HOUR)
      expect(closed(author)).toBe(false)
      git(wt('author'), 'reset', '-q', '--hard', 'HEAD~1')
      await mainIs('verified')
    })

    it('work the author committed while it was reviewed is not covered by the pass', async () => {
      answer()
      await look()
      fix()
      const out = await verdictOf('VERDICT: pass\nSUMMARY: Fine.\nNOT VERIFIED: none\nFINDINGS: none')
      expect(chip()).toBe('new work since review')
      expect(out[0]).toMatch(/NOT settled: nobody looked at/)
    })

    it('a pass that still could not check it is no pass: the card stays, and says it', async () => {
      answer()
      await look()
      const out = await verdictOf(`VERDICT: pass with notes\nSUMMARY: Looks right.\nNOT VERIFIED: ${LIVE}\nFINDINGS: none`)
      expect([chip(), reviewNote(card().review)]).toEqual(['not tested yet', `No problem found. Not tested yet: ${LIVE}`])
      expect(out[0]).toContain(`NOT settled: it could not check: ${LIVE}`)
      land()
      await sweepTwice(Date.now() + 48 * HOUR)
      expect(closed(author)).toBe(false)
      // One new review, not one after another.
      const id = rv().reviewerChatId
      said(author, 'The review is right, I tried it again.', Date.now() + 1_000)
      await look()
      expect(rv().reviewerChatId).toBe(id)
    })

    it('one that ends without a verdict changes nothing: the card says again what is open', async () => {
      answer()
      await look()
      await verdictOf('I looked around.')
      expect(chip()).toBe('reviewing')
      const out = await verdictOf('I looked around again.')
      expect(out[0]).toContain('NOT verified')
      expect([chip(), reviewNote(card().review), rv().reviewerChatId]).toEqual(['not tested yet', `No problem found. Not tested yet: ${LIVE}`, review])
    })

    it('one that finds something is a fail like any other: its findings are named and checked one by one', async () => {
      answer()
      await look()
      await verdictOf(REPORT)
      expect(chip()).toBe('needs fixes')
      reviewNo = no(rv().reviewerChatId)
      expect(await check({})).toMatch(/found 2 problems/)
    })

    it('starts although the Conductor was told about the card before (#517 after beta.3)', async () => {
      answer()
      land()
      const [c] = await cards()
      h.kv.set(`conductor.reviewTold:${author}`, JSON.stringify({ reviewer: review, at: Date.now(), checks: 0, landed: true, head: c.head, answer: c.answer }))
      await look()
      expect([rv().rounds, told]).toEqual([3, []])
    })

    it('one by itself per card, also for a card at round 1; after that only by hand, past the cap too', async () => {
      put({ rounds: 1 })
      answer()
      await look()
      await verdictOf(NONE)
      const second = rv().reviewerChatId
      for (const n of [1, 2, 3]) {
        said(author, `The review is right, tried again ${n}.`, Date.now() + n * 1000)
        clock += HOUR
        await look()
      }
      expect([rv().reviewerChatId, told]).toEqual([second, []])
      const hand = async (): Promise<string> =>
        (await main.get('conductor_review')!({ ticket: no(author), rereview_of: no(rv().reviewerChatId), asked: 'x', criteria: 'y' })).content[0].text
      for (const round of [3, 4]) {
        expect(await hand()).toMatch(new RegExp(`^Review ${round} of .* started`))
        await verdictOf(NONE)
      }
      expect(chip()).toBe('not tested yet')
    })

    it('silent reviewers are replaced once; then the card says so', async () => {
      answer()
      const seen = new Set<string>()
      const t0 = Date.now()
      for (let n = 0; n < 6; n++) {
        vi.useFakeTimers({ toFake: ['Date'], now: t0 + n * 49 * HOUR })
        await look()
        if (rv().reviewerChatId !== review) seen.add(rv().reviewerChatId)
      }
      expect(seen.size).toBe(2)
      expect(reviewNote(card().review)).toBe(`Two new reviews ended without a word, so none starts by itself. No problem found. Not tested yet: ${LIVE}`)
      expect(told).toEqual([])
    })

    it('findings without a level are findings: nothing starts by itself', async () => {
      const t = `VERDICT: fail\nSUMMARY: It loses data.\nNOT VERIFIED: ${LIVE}\nFINDINGS:\n1. a.txt:2 the data is lost at once`
      db().prepare("UPDATE chat_events SET data = ? WHERE chatId = ? AND kind = 'assistant'").run(JSON.stringify({ text: t }), review)
      put({ summary: t })
      expect(chip()).toBe('needs fixes')
      answer()
      await look()
      expect(rv().reviewerChatId).toBe(review)
    })

    it('keeps to the limits: one at a time, six a day', async () => {
      answer()
      h.kv.set('conductor.extraReviews:w1', JSON.stringify(Array.from({ length: 6 }, (_, n) => ({ chatId: `x${n}`, at: Date.now() }))))
      await look()
      expect([rv().reviewerChatId, told]).toEqual([review, []])
    })

    it('when nobody knows any more what was asked, the Conductor is asked to start it', async () => {
      db().prepare("DELETE FROM chat_events WHERE kind = 'user'").run()
      h.kv.set(`conductor.reviewReport:${review}`, JSON.stringify({ ts: Date.now() - 5 * HOUR, text: NONE }))
      answer()
      await look()
      expect(rv().reviewerChatId).toBe(review)
      expect(told[0]).toContain(`rereview_of set to the review's number`)
    })

    it.each([['died without a word', true], ['was closed by the person', false]])('one that %s: starts once more %s', async (_how, more) => {
      answer()
      await look()
      const first = rv().reviewerChatId
      if (!more) db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(first)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 49 * HOUR })
      await look()
      expect(rv().reviewerChatId === first).toBe(false)
      expect(rv().reviewerChatId === review).toBe(!more)
    })
  })

  describe('what a pass settles (#708, round 4)', () => {
    const LIVE = 'saving on the live server'
    const later = (bound: boolean): void => put({ state: 'reviewing', rounds: 1, ...(bound ? { bound: reviewed } : {}) })
    const reply = async (text: string): Promise<string[]> => {
      const out: string[] = []
      await tools.handleReviewTurn(review, text, async (_c, t) => (out.push(t), { ok: true }))
      return out
    }
    const pass = (line: string, above = ''): string => `${above}VERDICT: pass\nSUMMARY: Fine.\n${line}FINDINGS: none`

    it.each([true, false])('a clean pass does, for an extra review (%s) as for any other; one that left something out does not', async (bound) => {
      later(bound)
      await reply(pass('NOT VERIFIED: none\n'))
      expect(chip()).toBe('verified')
      later(bound)
      const [t] = await reply(pass(`NOT VERIFIED: ${LIVE}\n`))
      expect([chip(), reviewNote(card().review)]).toEqual(['not tested yet', `No problem found. Not tested yet: ${LIVE}`])
      expect(t).toContain(`rereview_of: ${reviewNo}`)
      expect(await check({})).toMatch(/nobody's word settles it/)
      later(bound)
      await reply(pass('', `- **Unverified:** ${LIVE}\n\n`))
      expect(chip()).toBe('not tested yet')
    })

    it('a missing or unreadable line is asked for once; still missing, the card says so', async () => {
      for (const line of ['', `NOT VERIFIED: none, except ${LIVE}\n`]) {
        later(false)
        put({ asked: 0 })
        expect((await reply(pass(line)))[0]).toContain('Write `NOT VERIFIED: none`')
        expect(chip()).toBe('reviewing')
        await reply(pass(line))
        expect([chip(), reviewNote(card().review)]).toEqual(['not fully checked', 'The review passed it but did not say that everything was checked'])
        later(false)
        put({ asked: 1 })
        await reply(pass('NOT VERIFIED: none\n'))
        expect(chip()).toBe('verified')
      }
    })

    it('one that lists a blocker is a fail: its finding is checked like any other, and its author stays', async () => {
      later(false)
      await reply('VERDICT: pass with notes\nSUMMARY: Fine.\nNOT VERIFIED: none\nFINDINGS:\n[blocker] a.txt:2 data is lost')
      expect(chip()).toBe('needs fixes')
      land()
      await sweepTwice(Date.now() + 72 * HOUR)
      expect(closed(author)).toBe(false)
    })

    it('a pass stored before this stays as it is', () => {
      put({ state: 'verified', verdict: 'pass', summary: 'SUMMARY: Fine.\nFINDINGS: none' })
      expect(chip()).toBe('verified')
    })
  })

  describe('a failed check of main', () => {
    beforeEach(() => {
      db().prepare("UPDATE chats SET conductorReviewOf = 'main', conductorReview = (SELECT conductorReview FROM chats WHERE id = ?) WHERE id = ?").run(author, review)
      db().prepare("UPDATE chats SET conductorReview = json_set(conductorReview, '$.target', 'main') WHERE id = ?").run(review)
      db().prepare('UPDATE chats SET conductorReview = NULL WHERE id = ?').run(author)
      said(review, REPORT, Date.now() - 30 * HOUR)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 48 * HOUR })
    })
    const tidyAll = async (): Promise<void> => {
      await sweepTwice()
      await tools.tidyProject('w1', { personAsked: true })
      await main.get('conductor_close_session')!({ ticket: reviewNo })
    }

    it('stays, however old, whatever its card says and whatever else reviewed main since', async () => {
      await tidyAll()
      expect(closed(review)).toBe(false)
      db().prepare("UPDATE chats SET conductorStateWhy = 'checked by the Conductor' WHERE id = ?").run(review)
      db().prepare("UPDATE chats SET conductorReviewOf = 'main', conductorStateWhy = 'verdict: pass', conductorReview = NULL WHERE id = ?").run(other)
      h.kv.set(`conductor.rereviewOf:${other}`, '0')
      db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'user', ?, '{}')").run(other, Date.now() - HOUR)
      await tidyAll()
      expect(closed(review)).toBe(false)
      expect(chip2()).toBe('needs fixes')
    })

    it('goes once its findings are recorded as gone from main, not before', async () => {
      h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
      const sha = fix()
      land()
      await check({ revision: sha, findings: [all(sha)[0]] })
      await tidyAll()
      expect(closed(review)).toBe(false)
      await check({ revision: sha, findings: all(sha) })
      await sweepTwice()
      expect(closed(review)).toBe(true)
    })

    it('goes once a review of the same points gave its own verdict', async () => {
      db().prepare("UPDATE chats SET conductorReviewOf = 'main', conductorStateWhy = 'verdict: pass' WHERE id = ?").run(other)
      h.kv.set(`conductor.rereviewOf:${other}`, String(reviewNo))
      db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'user', ?, '{}')").run(other, Date.now() - HOUR)
      expect(await cards()).toEqual([])
      await sweepTwice()
      expect(closed(review)).toBe(true)
    })

    it('without a readable list is asked about once main has moved on', async () => {
      db().prepare('DELETE FROM chat_events').run()
      db().prepare("UPDATE chats SET conductorReview = json_set(conductorReview, '$.summary', 'It does not start.') WHERE id = ?").run(review)
      h.kv.set(`conductor.reviewedRev:${review}`, head(h.proj))
      expect(await cards()).toEqual([])
      land()
      expect(await cards()).toMatchObject([{ kind: 'rereview', ofMain: true, review: reviewNo }])
    })
    const chip2 = (): string | null => reviewChip(card(review).review)
  })

  it('a folder that was cleaned away: the verdict is checked on main, and a closed or cleared card is no news', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    const sha = fix()
    land()
    rmSync(wt('author'), { recursive: true, force: true })
    expect(await cards()).toMatchObject([{ kind: 'check', landed: true, head: 'gone' }])
    await check({ revision: sha, findings: all(sha) })
    expect(chip()).toBe('fixes checked')
    expect(await cards()).toEqual([])
    db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(author)
    expect(await cards()).toEqual([])
  })
})

describe('waking the Conductor', () => {
  const setup = (o: Partial<FollowDeps> = {}): { d: FollowDeps; sent: string[]; told: Map<string, ReviewTold | null>; t: { now: number } } => {
    const t = { now: 1_000_000 }
    const sent: string[] = []
    const told = new Map<string, ReviewTold | null>()
    const cards = Array.from({ length: 22 }, (_, n): FollowCard => ({
      chatId: `a${n}`, title: `Agent ${n}`, ticket: n, reviewer: `r${n}`, review: 100 + n, kind: 'check', checks: 0, landed: true, head: 'h'
    }))
    const d: FollowDeps = {
      now: () => t.now,
      projects: () => [{ workspaceId: 'w', mainChatId: 'm' }],
      cards: async () => cards,
      told: (id) => told.get(id) ?? null,
      setTold: (id, x) => void told.set(id, x),
      busy: () => false,
      failed: () => false,
      loaded: () => false,
      send: async (_id, text) => (sent.push(text), { ok: true }),
      changed: () => undefined,
      ...o
    }
    return { d, sent, told, t }
  }

  it('22 old cards are one message, once, also after a restart', async () => {
    const { d, sent, t } = setup()
    const f = createReviewFollower(d)
    await Promise.all([f.sweep(), f.sweep()])
    t.now += 24 * HOUR
    await f.sweep()
    await createReviewFollower(d).sweep()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('22 cards')
  })

  it('waits for a loaded Mac and for the Conductor; a send that fails is tried again', async () => {
    let [loaded, busy, ok] = [true, true, false]
    const s = setup({ loaded: () => loaded, busy: () => busy })
    let tries = 0
    s.d.send = async (_i, x) => (tries++, ok && s.sent.push(x), { ok })
    const f = createReviewFollower(s.d)
    await f.sweep()
    loaded = false
    await f.sweep()
    expect(tries).toBe(0)
    busy = false
    await f.sweep()
    expect([tries, [...s.told.values()].filter(Boolean).length]).toEqual([1, 0])
    ok = true
    await f.sweep()
    expect(tries).toBe(1)
    s.t.now += 11 * 60_000
    await f.sweep()
    expect([tries, s.sent.length, s.told.size]).toEqual([2, 1, 22])
  })

  it('never cuts in, however long the Conductor works or the person types, also when that begins at the last moment', async () => {
    let busy = true
    const s = setup({ busy: () => busy })
    const f = createReviewFollower(s.d)
    for (let n = 0; n < 40; n++) {
      await f.sweep()
      s.t.now += HOUR
    }
    expect(s.sent).toHaveLength(0)
    busy = false
    // The person starts to type while the message is on its way (sendToChat asks `mayGo` right before delivery).
    s.d.send = async (_i, x, mayGo) => {
      busy = true
      const go = mayGo()
      if (go) s.sent.push(x)
      return { ok: go }
    }
    await f.sweep()
    expect([s.sent.length, [...s.told.values()].filter(Boolean).length]).toEqual([0, 0])
    busy = false
    s.d.send = async (_i, x) => (s.sent.push(x), { ok: true })
    s.t.now += 30_000
    await f.sweep()
    expect(s.sent).toHaveLength(1)
  })

  it('a turn that fails long after the message still counts as not told', async () => {
    let failed = false
    const s = setup({ failed: () => failed })
    const f = createReviewFollower(s.d)
    await f.sweep()
    s.t.now += 11 * 60_000
    failed = true
    await f.sweep()
    failed = false
    s.t.now += 11 * 60_000
    await f.sweep()
    expect(s.sent).toHaveLength(2)
    // And when it failed and worked again between two looks.
    f.ended('m', false)
    s.t.now += 11 * 60_000
    await f.sweep()
    expect(s.sent).toHaveLength(3)
    f.ended('m', true)
    s.t.now += 11 * 60_000
    await f.sweep()
    expect(s.sent).toHaveLength(3)
  })

  it('the app was closed in the middle of that turn: asked again after the start, but not when it had ended well', async () => {
    let batch: FollowBatch | null = null
    const kept = { batch: () => batch, setBatch: (_w: string, b: FollowBatch) => void (batch = b) }
    const s = setup(kept)
    await createReviewFollower(s.d).sweep()
    const restart = async (): Promise<void> => {
      const f = createReviewFollower(s.d)
      for (let n = 0; n < 30; n++) {
        await f.sweep()
        s.t.now += 60_000
      }
      f.ended('m', true)
    }
    await restart()
    expect(s.sent).toHaveLength(2)
    await restart()
    expect(s.sent).toHaveLength(2)
  })

  it('names one review past the cap at a time', async () => {
    const s = setup()
    s.d.cards = async () => [1, 2, 3].map((n) => ({ chatId: `a${n}`, title: `A${n}`, ticket: n, reviewer: `r${n}`, review: 100 + n, kind: 'rereview', checks: 0, landed: true, head: 'h' }))
    await createReviewFollower(s.d).sweep()
    expect([...s.told.keys()]).toEqual(['a1'])
  })

  it("the Conductor's turn on it failed (a limit): asked again when it works", async () => {
    let failed = false
    const s = setup({ failed: () => failed })
    const f = createReviewFollower(s.d)
    await f.sweep()
    failed = true
    await f.sweep()
    s.t.now += HOUR
    await f.sweep()
    expect(s.sent).toHaveLength(1)
    failed = false
    await f.sweep()
    expect(s.sent).toHaveLength(2)
  })
})
