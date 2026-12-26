import { describe, it, expect, beforeEach } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, closed, said, finished, sweepTwice } from '../test/close-paths-project'
import { sentBackLine, stateLabel, stateTone, type ConductorSession } from '../shared/conductor'
import { reviewChip } from '../shared/conductor-review'

/**
 * A failed review's card after somebody checked its findings (2026-12-26, "then the agent should be able to
 * change it no?"): real git, the real tools of Main and of an agent.
 */
type Out = { content: { text: string }[]; isError?: boolean }
type Call = (i: unknown) => Promise<Out>
const REPORT = `VERDICT: fail
SUMMARY: Two real ones.
FINDINGS:
[major] a.txt:1 the total is wrong — evidence — add them
[blocker] a.txt:2 data is lost — evidence — save first
[minor] a.txt:3 a name — evidence — rename`

describe('checking the findings of a failed review', { timeout: 90_000 }, () => {
  let author: string
  let review: string
  let other: string
  const wt = (n: string): string => join(h.proj, '.worktrees', n)
  const no = (id: string): number =>
    (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
  const main = new Map<string, Call>()
  const agent = (id: string): Call => {
    const got = new Map<string, Call>()
    tools.registerWorkerTools({ registerTool: (n: string, _d: unknown, fn: never) => void got.set(n, fn) } as never, { chatId: id })
    return got.get('agent_check_review')!
  }
  const card = async (id = review): Promise<ConductorSession> =>
    tools.sessionsOf({ workspaceId: 'w1', chatId: 'main' } as never, true).find((s) => s.chatId === id)!
  const verdict = (text: string, ts: number): void => {
    db().prepare("INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, 'assistant', ?, ?)").run(review, ts, JSON.stringify({ text }))
    said(review, text, ts)
  }
  const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD').trim()
  const looked = 'Read the function and ran its test: it passes now'
  const major = (sha: string): object => ({ n: 1, result: 'fixed', fixed_in: sha, file: 'a.txt', quote: 'total = one + two', evidence: looked })
  const blocker = (sha: string): object => ({ n: 2, result: 'fixed', fixed_in: sha, file: 'a.txt', quote: 'save the data first', evidence: looked })
  const fix = (cwd = wt('author')): string => {
    writeFileSync(join(cwd, 'a.txt'), 'total = one + two\nsave the data first\nname\n')
    commit(cwd, 'fix the findings')
    return head(cwd)
  }

  beforeEach(() => {
    db().exec('CREATE TABLE chat_events (seq INTEGER PRIMARY KEY, chatId TEXT, kind TEXT, ts INTEGER, data TEXT)')
    author = finished('author', (d) => {
      writeFileSync(join(d, 'a.txt'), 'total = one\nlose the data at once\nname\n')
      commit(d, 'the work')
    })
    other = finished('other', () => undefined)
    review = finished('review', (d) => void git(d, 'reset', '-q', '--hard', 'author'))
    db().prepare("UPDATE chats SET title = 'Review: the work', conductorReviewOf = ?, conductorStateWhy = 'verdict: fail' WHERE id = ?").run(author, review)
    db().prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
      JSON.stringify({ state: 'needs-fixes', verdict: 'fail', rounds: 1, reviewerChatId: review, target: 'branch', signature: '', at: 1 }),
      author
    )
    verdict(REPORT, Date.now() - 48 * 3_600_000)
    h.kv.set(`conductor.reviewedRev:${review}`, head(wt('author')))
    main.clear()
    tools.registerConductorTools({ registerTool: (n: string, _d: unknown, fn: never) => void main.set(n, fn) } as never, { chatId: 'main' })
  })

  it('lists the findings, then an agent that did not write the work resolves the card; the verdict is kept', async () => {
    const sha = fix()
    const check = agent(other)
    const list = (await check({ review: no(review) })).content[0].text
    expect(list).toMatch(/found 3 problems in [0-9a-f]{8}:\n1\. \[major\] a\.txt:1 the total is wrong/)
    expect(stateLabel(await card())).toBe('Reviewed · problems found')

    const out = await check({ review: no(review), revision: sha, findings: [major(sha), blocker(sha)] })
    expect(out.isError).toBeFalsy()
    const s = await card()
    // The minor point nobody settled is in the label itself: never a plain "resolved", never a pass's green.
    expect(stateLabel(s)).toBe('Reviewed · 1 minor point open')
    expect(stateTone(s)).toBe('done rv-replaced')
    expect(sentBackLine(s)).toBe(
      `2 of 3 fixed in ${sha.slice(0, 8)}, not on main yet · checked by #${no(other)}`
    )
    expect(db().prepare('SELECT conductorStateWhy AS w FROM chats WHERE id = ?').get(review)).toEqual({ w: 'verdict: fail' })
    // The author's card stops saying it owes fixes, and says why.
    const a = await card(author)
    expect(reviewChip(a.review)).toBe('1 minor open')
    expect(a.review).toMatchObject({ state: 'needs-fixes', verdict: 'fail' })
    // Not on main: neither the card nor the review goes away by itself.
    await tools.autoCloseSweep()
    expect(closed(review)).toBe(false)
  })

  it('one finding still open keeps the card red and says how many; Main finishes it later', async () => {
    const sha = fix()
    const checkMain = main.get('conductor_check_review')!
    const open = { n: 2, result: 'open', evidence: 'Killed the app while saving: the file was empty' }
    const out = await checkMain({ review: no(review), revision: sha, checked_by: no(other), findings: [major(sha), open] })
    expect(out.content[0].text).toMatch(/still open:\n2\. \[blocker\]/i)
    const s = await card()
    expect(stateLabel(s)).toBe('Reviewed · problems found')
    expect(sentBackLine(s)).toContain('1 fixed in')
    expect(sentBackLine(s)).toContain('1 of 3 still open')
    await checkMain({ review: no(review), revision: sha, findings: [blocker(sha)] })
    expect(stateLabel(await card())).toBe('Reviewed · 1 minor point open')
    expect(sentBackLine(await card())).toContain(`checked by #${no(other)} and the Conductor`)
    // Found again later: red again.
    await checkMain({ review: no(review), revision: sha, findings: [open] })
    expect(stateLabel(await card())).toBe('Reviewed · problems found')
  })

  it('refuses a claim without proof, and records nothing', async () => {
    const before = head(wt('author'))
    const sha = fix()
    const check = agent(other)
    const at = (findings: object[], revision = sha): Promise<Out> => check({ review: no(review), revision, findings })
    const cases: [Promise<Out>, RegExp][] = [
      [at([{ n: 1, result: 'fixed', evidence: 'The author says it is fixed' }]), /give the file and a quote/],
      [at([{ ...major(sha), fixed_in: 'deadbeef' }]), /is not a commit/],
      [at([major(before)]), /already there when the review/],
      [at([{ ...major(sha), quote: 'nothing like this line' }]), /neither added nor removed/],
      [at([major(sha)], before), /does not contain/],
      [at([{ n: 9, result: 'open', evidence: looked }]), /no finding 9/],
      [at([{ ...major(sha), result: 'not_a_problem', quote: 'never was in the file' }]), /does not contain that quote/],
      [at([major(sha)], 'HEAD'), /not a commit/],
      // One bad one: the good one is not recorded either.
      [at([major(sha), blocker(before)]), /already there/]
    ]
    for (const [p, why] of cases) {
      const out = await p
      expect(out.isError).toBe(true)
      expect(out.content[0].text).toMatch(why)
    }
    expect((await card()).reviewCheck).toBeUndefined()
    // A fix that was undone again is no fix.
    writeFileSync(join(wt('author'), 'a.txt'), 'total = one\nlose the data at once\nname\n')
    commit(wt('author'), 'back')
    expect((await at([major(sha)], head(wt('author')))).content[0].text).toMatch(/no longer in/)
  })

  it('neither the author nor the maker of the fix can clear it, by its own tool or through Main', async () => {
    const sha = fix()
    for (const out of [
      await agent(author)({ review: no(review), revision: sha, findings: [major(sha)] }),
      await main.get('conductor_check_review')!({ review: no(review), revision: sha, checked_by: no(author), findings: [major(sha)] })
    ])
      expect(out.content[0].text).toMatch(/cannot clear it/)
    const own = fix(wt('other'))
    const out = await agent(other)({ review: no(review), revision: own, findings: [major(own)] })
    expect(out.content[0].text).toMatch(/made [0-9a-f]{8} itself/)
    // It may say that something is still wrong.
    const open = await agent(author)({ review: no(review), revision: sha, findings: [{ n: 1, result: 'open', evidence: looked }] })
    expect(open.isError).toBeFalsy()
  })

  it('on main: the review closes by itself; failed again: it is red again', async () => {
    const sha = fix()
    const all = [major(sha), blocker(sha)]
    await agent(other)({ review: no(review), revision: sha, findings: all })
    verdict(REPORT.replace('Two real ones', 'Still there'), Date.now() - 60_000)
    // A second look at when it failed is kept for 30 s; a new check of it drops that.
    await agent(other)({ review: no(review), revision: sha, findings: [{ n: 1, result: 'open', evidence: looked }] })
    expect(stateLabel(await card())).toBe('Reviewed · problems found')
    git(h.proj, 'merge', '-q', '--ff-only', 'author')
    await agent(other)({ review: no(review), revision: sha, findings: all })
    expect(sentBackLine(await card())).toMatch(/2 of 3 fixed in [0-9a-f]{8} · checked/)
    // Landed, but one point is open: the card stays and says so, also once its author is closed, and Main
    // cannot tidy it away.
    await sweepTwice()
    await sweepTwice()
    db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(author)
    await sweepTwice()
    await tools.tidyProject('w1', { personAsked: true })
    const refused = await main.get('conductor_close_session')!({ ticket: no(review) })
    expect(refused.content[0].text).toMatch(/still has open findings: 2 of 3 fixed.*conductor_check_review/)
    expect(closed(review)).toBe(false)
    expect(stateLabel(await card())).toBe('Reviewed · 1 minor point open')
    // The last one settled: plainly resolved, and it closes by itself.
    await agent(other)({
      review: no(review),
      revision: sha,
      findings: [{ n: 3, result: 'not_a_problem', file: 'a.txt', quote: 'save the data first', evidence: 'The name is used the same way in the whole file' }]
    })
    expect(stateLabel(await card())).toBe('Reviewed · problems resolved')
    expect(stateTone(await card())).toBe('done')
    await tools.autoCloseSweep()
    expect(closed(review)).toBe(true)
  })

  it('a review with only minor points left does not hold its author open', async () => {
    const sha = fix()
    git(h.proj, 'merge', '-q', '--ff-only', 'author')
    await agent(other)({ review: no(review), revision: sha, findings: [major(sha), blocker(sha)] })
    await sweepTwice()
    await sweepTwice(Date.now() + 11 * 60_000)
    expect([closed(author), closed(review)]).toEqual([true, false])
  })
})
