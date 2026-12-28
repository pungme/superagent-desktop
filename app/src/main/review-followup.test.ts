import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, said, finished } from '../test/close-paths-project'
import { reviewChip } from '../shared/conductor-review'
import type { ConductorSession } from '../shared/conductor'
import type { FollowCard, ReviewTold } from '../shared/review-followup'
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
    author = finished('author', (d) => {
      writeFileSync(join(d, 'a.txt'), 'total = one\nlose the data at once\n')
      commit(d, 'the work')
    })
    other = finished('other', () => undefined)
    review = finished('review', () => undefined)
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

  it('news is an answer with commits: not silence, not words alone, not main coming in', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    wrote(`Review #${reviewNo} failed, fix both findings`, Date.now() - 4 * HOUR)
    expect(await cards()).toEqual([])
    said(author, 'I do not agree with the review.', Date.now() - HOUR)
    expect(await cards()).toEqual([])
    writeFileSync(join(h.proj, 'b.txt'), 'other work\n')
    commit(h.proj, 'other work')
    git(wt('author'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-edit', 'main')
    expect(await cards()).toEqual([])
    const sha = fix()
    expect(await cards()).toMatchObject([{ kind: 'check', review: reviewNo, landed: false, head: sha, checks: 0 }])
    land()
    expect(await cards()).toMatchObject([{ kind: 'check', landed: true }])
    // Main was told; nothing new happens, so nothing is looked at.
    const t: ReviewTold = { reviewer: review, at: Date.now(), checks: 0, landed: true, head: sha }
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

  it('findings the author never got are named once, not when they were sent', async () => {
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    expect(await cards()).toMatchObject([{ kind: 'unsent', review: reviewNo }])
    wrote(`Review #${reviewNo} failed, fix both findings`, Date.now() - 4 * HOUR)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    expect(await cards()).toEqual([])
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

  it('waits for a loaded Mac and for the Conductor, but not for ever; a send that fails is tried again', async () => {
    let [loaded, busy, ok] = [true, true, false]
    const s = setup({ loaded: () => loaded, busy: () => busy })
    let tries = 0
    s.d.send = async (_i, x) => (tries++, ok && s.sent.push(x), { ok })
    const f = createReviewFollower(s.d)
    await f.sweep()
    loaded = false
    await f.sweep()
    expect(tries).toBe(0)
    s.t.now += 11 * 60_000
    await f.sweep()
    expect([tries, s.told.size]).toEqual([1, 0])
    ok = true
    busy = false
    await f.sweep()
    expect(tries).toBe(1)
    s.t.now += 11 * 60_000
    await f.sweep()
    expect([tries, s.sent.length, s.told.size]).toEqual([2, 1, 22])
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
