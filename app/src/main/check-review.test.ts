import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, closed, said, finished, sweepTwice } from '../test/close-paths-project'
import { sentBackLine, stateLabel, stateTone, type ConductorSession } from '../shared/conductor'
import { reviewChip } from '../shared/conductor-review'
import { addChecks } from './review-check'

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
    writeFileSync(join(cwd, 'a.txt'), 'total = one + two\nsave the data first\nname of the row\n')
    commit(cwd, 'fix the findings')
    return head(cwd)
  }

  beforeEach(() => {
    db().exec('CREATE TABLE chat_events (seq INTEGER PRIMARY KEY, chatId TEXT, kind TEXT, ts INTEGER, data TEXT)')
    author = finished('author', (d) => {
      writeFileSync(join(d, 'a.txt'), 'total = one\nlose the data at once\nname of the row\n')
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
    writeFileSync(join(wt('author'), 'a.txt'), 'total = one\nlose the data at once\nname of the row\n')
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
      findings: [{ n: 3, result: 'not_a_problem', file: 'a.txt', quote: 'name of the row', evidence: 'The name is used the same way in the whole file' }]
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

  // ---- the review of a761f832 (#670) ----

  const BUG = 'lose the data at once'
  const asFix = (sha: string, quote: string, n = 2): object => ({ n, result: 'fixed', fixed_in: sha, file: 'a.txt', quote, evidence: looked })
  const say = async (id: string, revision: string, findings: object[]): Promise<string> =>
    (await agent(id)({ review: no(review), revision, findings })).content[0].text
  const onMainFirst = (): void => {
    writeFileSync(join(h.proj, 'b.txt'), 'somebody else\n')
    commit(h.proj, 'other work')
  }
  const gitAs = (cwd: string, ...a: string[]): string => git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a)
  const squash = (branch: string): string => {
    git(h.proj, 'merge', '-q', '--squash', branch)
    commit(h.proj, `squash ${branch}`)
    return head(h.proj)
  }
  afterEach(() => void vi.useRealTimers())

  it('the reviewed work under a new commit id is no fix: rebased, squashed', async () => {
    onMainFirst()
    gitAs(wt('author'), 'rebase', '-q', 'main')
    const rebased = head(wt('author'))
    expect(await say(other, rebased, [asFix(rebased, BUG)])).toMatch(/already in a\.txt when it was reviewed/)
    const squashed = squash('author')
    expect(await say(other, squashed, [asFix(squashed, BUG)])).toMatch(/already in a\.txt when it was reviewed/)
    expect((await card()).reviewCheck).toBeUndefined()
  })

  it('a real fix still counts after a rebase and after a squash, but not for the one who made it', async () => {
    onMainFirst()
    fix()
    gitAs(wt('author'), 'rebase', '-q', 'main')
    const rebased = head(wt('author'))
    expect(await say(other, rebased, [blocker(rebased)])).toMatch(/^Recorded/)
    // #other makes the same fix on its own branch; it lands squashed, under an id its own log does not know.
    git(wt('other'), 'reset', '-q', '--hard', 'author~1')
    fix(wt('other'))
    const landed = squash('other')
    expect(await say(other, landed, [blocker(landed)])).toMatch(/made that change itself/)
    expect((await main.get('conductor_check_review')!({ review: no(review), revision: landed, findings: [blocker(landed)] })).isError).toBeFalsy()
  })

  it('refuses when git cannot say what was reviewed, or what was there before the fix', async () => {
    const reviewed = head(wt('author'))
    const sha = fix()
    h.kv.set(`conductor.reviewedRev:${review}`, 'd'.repeat(40))
    expect(await say(other, sha, [major(sha)])).toMatch(/not known or no longer in git/)
    // Never written down, and its copy moved since it was cut: not known.
    h.kv.delete(`conductor.reviewedRev:${review}`)
    expect(await say(other, sha, [major(sha)])).toMatch(/not known or no longer in git/)
    h.kv.set(`conductor.reviewedRev:${review}`, reviewed)
    git(wt('other'), 'checkout', '-q', '--orphan', 'alone')
    writeFileSync(join(wt('other'), 'a.txt'), 'total = one + two\nsave the data first\n')
    commit(wt('other'), 'no parent')
    const root = head(wt('other'))
    expect((await main.get('conductor_check_review')!({ review: no(review), revision: root, findings: [major(root)] })).content[0].text).toMatch(/no commit before it/)
    // Any one question git leaves open: nothing is recorded.
    const asked: string[] = []
    const real = async (a: string[]): Promise<string | null> => {
      try {
        return git(h.proj, ...a).trimEnd()
      } catch {
        return null
      }
    }
    const ask = (g: typeof real): ReturnType<typeof addChecks> =>
      addChecks({
        git: g,
        main: 'main',
        record: { verdictAt: 1, reviewed, findings: [{ n: 1, level: 'major', text: 'a.txt:1 wrong' }], checks: [], onMain: false, workOnMain: false, authorHas: false },
        reviewStartedAt: 0,
        revision: sha,
        by: '#9',
        isAuthor: false,
        ownCommits: new Set<string>(),
        author: null,
        items: [major(sha) as never],
        now: 1
      } as never)
    expect((await ask(async (a) => (asked.push(a.join(' ')), real(a)))).ok).toBe(true)
    const proof = asked.slice(0, asked.findIndex((a) => /\bmain\b/.test(a)))
    expect(proof.length).toBeGreaterThan(5)
    for (let n = 0; n < proof.length; n++) {
      let i = 0
      expect([proof[n], (await ask(async (a) => (i++ === n ? null : real(a)))).ok]).toEqual([proof[n], false])
    }
  })

  it('on main means main has the fixed content: a squash counts, a fix that main took back does not', async () => {
    onMainFirst()
    const sha = fix()
    squash('author')
    await say(other, sha, [major(sha), blocker(sha)])
    expect(sentBackLine(await card())).toMatch(/2 of 3 fixed in [0-9a-f]{8} · checked/)
    // Merged with its history, then undone on main.
    git(h.proj, 'reset', '-q', '--hard', 'author')
    writeFileSync(join(h.proj, 'a.txt'), 'total = one\nlose the data at once\nname of the row\n')
    commit(h.proj, 'take it back')
    await say(other, sha, [major(sha), blocker(sha)])
    expect(sentBackLine(await card())).toContain('not on main yet')
  })

  it('a review whose findings were only dismissed waits for the work to be on main', async () => {
    const reviewed = head(wt('author'))
    const why = 'Ran the import twice with the app killed in between: the row is written before the old one goes, so nothing is lost'
    const all = [1, 2, 3].map((n) => ({ n, result: 'not_a_problem', file: 'a.txt', quote: BUG, evidence: why }))
    expect(await say(other, reviewed, all)).toMatch(/^Recorded/)
    expect(stateLabel(await card())).toBe('Reviewed · problems resolved')
    await sweepTwice()
    expect(closed(review)).toBe(false)
    squash('author')
    await say(other, reviewed, all)
    await sweepTwice()
    expect(closed(review)).toBe(true)
  })

  it('dismissing takes a reason, the reviewed code, and somebody who did not change that file', async () => {
    const reviewed = head(wt('author'))
    const why = 'Ran the import twice with the app killed in between: the row is written before the old one goes, so nothing is lost'
    const no2 = { n: 2, result: 'not_a_problem', file: 'a.txt', quote: BUG, evidence: why }
    expect(await say(other, reviewed, [{ ...no2, evidence: 'Looks fine to me, honestly' }])).toMatch(/full reason/)
    writeFileSync(join(wt('author'), 'c.txt'), 'some other line of code\n')
    commit(wt('author'), 'more')
    const more = head(wt('author'))
    expect(await say(other, more, [{ ...no2, file: 'c.txt', quote: 'some other line of code' }])).toMatch(/was not in c\.txt when it was reviewed/)
    fix(wt('other'))
    expect(await say(other, reviewed, [no2])).toMatch(/changed a\.txt itself/)
  })

  it('a report with a blocker outside its list is refused whole; other ways to tag one are read', async () => {
    const sha = fix()
    const list = (await (async () => {
      verdict('### [blocker] a.txt:2 data is lost\n\nVERDICT: fail\nFINDINGS:\n[minor] a.txt:3 a name', Date.now() - 3_600_000)
      return agent(other)({ review: no(review) })
    })()).content[0].text
    expect(list).toMatch(/found 2 problems/)
    verdict('VERDICT: fail\nFINDINGS:\n**Blockers**\n- a.txt:2 data is lost\n\n[minor] a.txt:3 a name', Date.now() - 1_800_000)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    const out = await agent(other)({ review: no(review), revision: sha, findings: [asFix(sha, 'save the data first', 1)] })
    expect([out.isError, out.content[0].text]).toEqual([true, expect.stringMatching(/cannot be checked point by point.*\n> \*\*Blockers\*\*/)])
    expect(stateLabel(await card())).toBe('Reviewed · problems found')
  })

  it("the author's card is cleared only when its own branch has what was checked, and only as long", async () => {
    const chip = async (): Promise<string | null> => reviewChip((await card(author)).review)
    const later = async (ms: number, want: string): Promise<void> => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms })
      await vi.waitFor(async () => expect(await chip()).toBe(want), { timeout: 20_000, interval: 50 })
    }
    const third = finished('third', (d) => void git(d, 'reset', '-q', '--hard', 'author'))
    expect(third).toBeTruthy()
    const sha = fix(wt('third'))
    const told = await say(other, sha, [major(sha), blocker(sha)])
    expect(stateLabel(await card())).toBe('Reviewed · 1 minor point open')
    expect(await chip()).toBe('needs fixes')
    expect(told).toContain('its branch does not hold these fixes')
    // It takes the fix over: cleared at the next look. Then it writes on: nobody checked that.
    git(wt('author'), 'merge', '-q', '--ff-only', 'third')
    await later(61_000, '1 minor open')
    writeFileSync(join(wt('author'), 'a.txt'), 'total = one\nsave the data first\nname of the row\n')
    commit(wt('author'), 'one more change')
    await later(61_000, 'needs fixes')
  })

  it('a phone from before the check reads "verified" once nothing is open, and "needs fixes" until then', async () => {
    const sha = fix()
    await say(other, sha, [major(sha), blocker(sha)])
    expect((await card(author)).review).toMatchObject({ state: 'needs-fixes', minorOpen: 1 })
    await say(other, sha, [{ n: 3, result: 'not_a_problem', file: 'a.txt', quote: 'name of the row', evidence: looked }])
    const r = (await card(author)).review
    expect([r?.state, r?.verdict, reviewChip(r)]).toEqual(['verified', 'fail', 'fixes checked'])
  })

  it('a project of several repositories is told so', async () => {
    const one = h.proj
    h.proj = join(one, '..', 'several')
    for (const r of ['app', 'server']) {
      mkdirSync(join(h.proj, r), { recursive: true })
      git(join(h.proj, r), 'init', '-q', '-b', 'main')
      writeFileSync(join(h.proj, r, 'a.txt'), 'a\n')
      commit(join(h.proj, r), 'init')
    }
    const out = await agent(other)({ review: no(review) })
    h.proj = one
    expect([out.isError, out.content[0].text]).toEqual([true, expect.stringMatching(/one git repository, and this one holds several/)])
  })
})
