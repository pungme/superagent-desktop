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
    // Cut on the author's branch, as the app does it.
    review = finished('review', (d) => {
      git(h.proj, 'worktree', 'remove', '--force', d)
      git(h.proj, 'branch', '-q', '-D', 'review')
      git(h.proj, 'worktree', 'add', '-q', '-b', 'review', d, 'author')
    })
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
    git(wt('review'), 'reset', '-q', '--hard', 'main')
    git(wt('review'), 'reset', '-q', '--hard', reviewed)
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
    expect(told).toMatch(/The author's own card still says "needs fixes": its branch \([0-9a-f]{8}\) does not have what was checked for finding 1 in a\.txt\./)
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

  // ---- the re-review of 45146a3d (#670) ----

  describe("the author's card after the check", () => {
    const why = 'Read every use of the name in this file and ran the import: it is the same one everywhere, so nothing is confusing here'
    const settle = async (sha: string): Promise<void> =>
      void expect(await say(other, sha, [major(sha), blocker(sha), { n: 3, result: 'not_a_problem', file: 'a.txt', quote: 'name of the row', evidence: why }])).toMatch(/^Recorded/)
    /** A minute later: the look at git runs beside the list, so give it time, also when nothing should change. */
    const chipLater = async (): Promise<string | null> => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
      await card(author)
      await new Promise((r) => setTimeout(r, 1_500))
      return reviewChip((await card(author)).review)
    }
    const mainMoves = (file: string, text = 'somebody else\n'): void => {
      writeFileSync(join(h.proj, file), text)
      commit(h.proj, `other work in ${file}`)
    }
    const write = (file: string, text: string): void => writeFileSync(join(wt('author'), file), text)

    for (const how of ['merge', 'rebase'] as const)
      for (const land of ['merge', 'squash'] as const)
        it(`stays cleared when main comes in by ${how}, and once all has landed by ${land}`, async () => {
          await settle(fix())
          expect(reviewChip((await card(author)).review)).toBe('fixes checked')
          mainMoves('b.txt')
          gitAs(wt('author'), how, '-q', ...(how === 'merge' ? ['--no-edit'] : []), 'main')
          expect(await chipLater()).toBe('fixes checked')
          if (land === 'squash') squash('author')
          else git(h.proj, 'merge', '-q', '--ff-only', 'author')
          // Main goes on, over the very lines; the author takes that in too.
          expect(await chipLater()).toBe('fixes checked')
          mainMoves('a.txt', 'sum = everything\nkeep it all\nname of the row\n')
          expect(await chipLater()).toBe('fixes checked')
          if (land === 'merge') {
            gitAs(wt('author'), 'merge', '-q', '--no-edit', 'main')
            expect(await chipLater()).toBe('fixes checked')
          }
          await sweepTwice()
          expect(closed(review)).toBe(true)
          expect(await chipLater()).toBe('fixes checked')
        })

    it('a new commit of its own keeps it from clearing, also under a merge of main, until that is on main too', async () => {
      await settle(fix())
      write('c.txt', 'nobody has looked at this\n')
      commit(wt('author'), 'one more thing')
      expect(await chipLater()).toBe('needs fixes')
      mainMoves('b.txt')
      gitAs(wt('author'), 'merge', '-q', '--no-edit', 'main')
      expect(await chipLater()).toBe('needs fixes')
      squash('author')
      expect(await chipLater()).toBe('fixes checked')
    })

    it('a merge of main that undoes the fix, or carries an edit of its own, does not clear it', async () => {
      const sha = fix()
      await settle(sha)
      mainMoves('b.txt')
      const merge = (file: string, text: string): void => {
        git(wt('author'), 'reset', '-q', '--hard', sha)
        gitAs(wt('author'), 'merge', '-q', '--no-commit', '--no-ff', 'main')
        write(file, text)
        commit(wt('author'), 'merge main')
      }
      merge('a.txt', 'total = one\nlose the data at once\nname of the row\n')
      expect(await chipLater()).toBe('needs fixes')
      merge('c.txt', 'slipped in\n')
      expect(await chipLater()).toBe('needs fixes')
      // A conflict settled the wrong way.
      git(wt('author'), 'reset', '-q', '--hard', sha)
      mainMoves('a.txt', 'total = none\nlose the data at once\nname of the row\n')
      expect(() => gitAs(wt('author'), 'merge', '-q', 'main')).toThrow()
      write('a.txt', 'total = none\nlose the data at once\nname of the row\n')
      commit(wt('author'), 'merge main')
      expect(await chipLater()).toBe('needs fixes')
      git(wt('author'), 'reset', '-q', '--hard', sha)
      expect(await chipLater()).toBe('fixes checked')
    })

    it('unsaved changes in its copy keep it from clearing', async () => {
      const sha = fix()
      await settle(sha)
      // Undone, not committed: the file reads like the project's own checkout again.
      write('a.txt', 'a\n')
      expect(await chipLater()).toBe('needs fixes')
      git(wt('author'), 'checkout', '-q', '--', 'a.txt')
      expect(await chipLater()).toBe('fixes checked')
      write('new.txt', 'not committed\n')
      expect(await chipLater()).toBe('needs fixes')
      expect(await say(other, sha, [major(sha)])).toContain('still says "needs fixes": its folder has unsaved changes in new.txt.')
    })

    /** What the six opencrew folders hold (2026-12-28, "you should be able to update the label now"): git ignores all of it. */
    const localFiles = (): void => {
      writeFileSync(join(h.proj, '.git', 'info', 'exclude'), '.worktrees/\n.superagent/\n.env.local\n*.xcconfig\n.e2e-firebase.json\nbacon/\npublic/\n*-debug.log\n')
      for (const d of ['.superagent', 'bacon', 'public', 'Config']) mkdirSync(join(wt('author'), d), { recursive: true })
      for (const f of ['.superagent/shot.png', '.env.local', 'Config/Secrets.xcconfig', '.e2e-firebase.json', 'bacon/chains.json', 'public/index.html', 'firestore-debug.log'])
        write(f, 'only here\n')
      // The project has one of them too, with other contents.
      mkdirSync(join(h.proj, 'bacon'), { recursive: true })
      writeFileSync(join(h.proj, 'bacon', 'chains.json'), 'the older one of the project\n')
      expect(git(wt('author'), 'status', '--porcelain')).toBe('')
    }
    const SIX: [string, () => void][] = [
      ['on main itself, nothing of its own (#424, #446, #465)', () => (squash('author'), void git(wt('author'), 'reset', '-q', '--hard', 'main'))],
      ['its own commits squashed, then main merged in (#444, #448)', () => {
        squash('author')
        mainMoves('b.txt')
        gitAs(wt('author'), 'merge', '-q', '--no-edit', 'main')
      }],
      ['no branch, standing on a commit of main (#442)', () => {
        squash('author')
        git(wt('author'), 'checkout', '-q', '--detach', 'main')
        mainMoves('b.txt')
      }]
    ]
    for (const [name, land] of SIX)
      it(`clears with ignored files in its folder: ${name}`, async () => {
        const sha = fix()
        land()
        localFiles()
        await settle(sha)
        expect(reviewChip((await card(author)).review)).toBe('fixes checked')
        expect(await chipLater()).toBe('fixes checked')
        // Real work beside them still holds it, and the answer names it.
        write('src.ts', 'not committed\n')
        expect(await chipLater()).toBe('needs fixes')
        expect((await agent(other)({ review: no(review) })).content[0].text).toMatch(/still says "needs fixes": its folder has unsaved changes in src\.ts\.$/)
        git(wt('author'), 'add', 'src.ts')
        expect(await chipLater()).toBe('needs fixes')
        commit(wt('author'), 'one more feature')
        expect(await chipLater()).toBe('needs fixes')
        const told = (await agent(other)({ review: no(review) })).content[0].text
        expect(told).toContain(`nobody looked at ${head(wt('author')).slice(0, 8)} "one more feature" on its branch.`)
      })

    it('a record from before, red because of ignored files, clears by itself without a new check', async () => {
      const sha = fix()
      squash('author')
      localFiles()
      await settle(sha)
      const key = `conductor.reviewChecks:${review}`
      const old = JSON.parse(h.kv.get(key)!) as { authorHas: boolean }[]
      h.kv.set(key, JSON.stringify([...old.slice(0, -1), { ...old.at(-1), authorHas: false }]))
      expect(reviewChip((await card(author)).review)).toBe('needs fixes')
      expect(await chipLater()).toBe('fixes checked')
    })

    it('an edit to a tracked file stays red beside ignored ones, and a half-done merge does too', async () => {
      const sha = fix()
      localFiles()
      await settle(sha)
      expect(await chipLater()).toBe('fixes checked')
      write('a.txt', 'total = one + two\nsave the data first\nname of the row\nand more\n')
      expect(await chipLater()).toBe('needs fixes')
      expect((await agent(other)({ review: no(review) })).content[0].text).toContain('its folder has unsaved changes in a.txt.')
      git(wt('author'), 'checkout', '-q', '--', 'a.txt')
      mainMoves('a.txt', 'main went another way\n')
      expect(() => gitAs(wt('author'), 'merge', '-q', 'main')).toThrow()
      expect(await chipLater()).toBe('needs fixes')
    })

    it('names only the commits nobody looked at: not the checked ones, not what main brought in', async () => {
      const sha = fix()
      await settle(sha)
      write('c.txt', 'one\n')
      commit(wt('author'), 'first new')
      mainMoves('b.txt')
      gitAs(wt('author'), 'merge', '-q', '--no-edit', 'main')
      write('d.txt', 'two\n')
      commit(wt('author'), 'second new')
      const told = (await agent(other)({ review: no(review) })).content[0].text
      expect(told).toMatch(/nobody looked at [0-9a-f]{8} "second new", [0-9a-f]{8} "first new" on its branch\.$/)
    })

    it('when the review is closed already, new work of its author can still be checked', async () => {
      const sha = fix()
      await settle(sha)
      write('c.txt', 'one more line\n')
      commit(wt('author'), 'more')
      expect(await chipLater()).toBe('needs fixes')
      db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(review)
      const now = head(wt('author'))
      const at = (f: object): object => ({ ...f, fixed_in: sha })
      expect(await say(other, now, [at(major(sha)), at(blocker(sha)), { n: 3, result: 'not_a_problem', file: 'a.txt', quote: 'name of the row', evidence: why }])).toMatch(/^Recorded/)
      expect(await chipLater()).toBe('fixes checked')
    })
  })

  describe('a failed review that lists no findings (#517: "FINDINGS: none", 2026-12-28)', () => {
    const NONE = 'VERDICT: fail\nSUMMARY: No defect shown, but saving on the live server was not tried.\nFINDINGS: none'
    const ran = 'Read all of the change, ran its tests and saved a row on the live server three times, also after a restart: every time the total was right and nothing was lost. Then took the network away while saving: it said so and saved later.'
    const whole = (o: object = {}): object => ({ n: 1, result: 'not_a_problem', file: 'a.txt', quote: 'lose the data at once', evidence: ran, ...o })
    beforeEach(() => {
      verdict(NONE, Date.now() - 3_600_000)
      db().prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
        JSON.stringify({ state: 'needs-fixes', verdict: 'fail', rounds: 2, reviewerChatId: review, target: 'branch', signature: '1|a.txt', at: 1 }),
        author
      )
    })

    it('one check of the whole work by somebody else settles it; the verdict stays', async () => {
      const at = head(wt('author'))
      const list = (await agent(other)({ review: no(review) })).content[0].text
      expect(list).toContain('saving on the live server was not tried')
      expect(list).toContain('ONE check of the whole work')
      expect(await say(other, at, [whole()])).toMatch(/^Recorded.*problems resolved/)
      expect(reviewChip((await card(author)).review)).toBe('fixes checked')
      expect(sentBackLine(await card())).toBe(`The review listed no findings · the whole work checked by #${no(other)} at ${at.slice(0, 8)}`)
      expect(db().prepare('SELECT conductorStateWhy AS w FROM chats WHERE id = ?').get(review)).toEqual({ w: 'verdict: fail' })
      expect(JSON.parse(h.kv.get(`conductor.reviewReport:${review}`)!).text).toContain('VERDICT: fail')
      // New work nobody looked at: red again.
      writeFileSync(join(wt('author'), 'c.txt'), 'new\n')
      commit(wt('author'), 'more')
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
      await card(author)
      await new Promise((r) => setTimeout(r, 1_500))
      expect(reviewChip((await card(author)).review)).toBe('needs fixes')
    })

    it('is no shortcut: not for the author, not for who changed the files, not without proof, not for another commit', async () => {
      const at = head(wt('author'))
      expect(await say(author, at, [whole()])).toMatch(/cannot clear it/)
      expect(await say(other, at, [whole({ evidence: 'Looks right to me, nothing is wrong here' })])).toMatch(/at least 200 characters/)
      expect(await say(other, at, [whole({ result: 'fixed', fixed_in: at })])).toMatch(/no single fix to name/)
      expect(await say(other, at, [whole({ quote: 'nothing like this' })])).toMatch(/does not contain that quote/)
      expect(await say(other, at, [whole({ file: 'b.txt' })])).toMatch(/not part of the reviewed work/)
      expect(await say(other, head(h.proj), [whole()])).toMatch(/does not hold all of the reviewed work/)
      fix(wt('other'))
      expect(await say(other, at, [whole()])).toMatch(/changed a\.txt itself/)
      expect(reviewChip((await card(author)).review)).toBe('needs fixes')
    })

    it('a look that finds something wrong is recorded as open and stays red', async () => {
      await say(other, head(wt('author')), [{ n: 1, result: 'open', evidence: 'Saving on the live server fails: the row is gone after a restart' }])
      expect(reviewChip((await card(author)).review)).toBe('needs fixes')
      expect(sentBackLine(await card())).toContain('The review listed no findings · still open, checked by')
    })

    it('a review with findings is never settled this way, also when its reviewer comes back with some', async () => {
      const at = head(wt('author'))
      await say(other, at, [whole()])
      verdict(REPORT, Date.now() - 60_000)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
      expect(reviewChip((await card(author)).review)).toBe('needs fixes')
      expect(await say(other, at, [whole()])).toMatch(/Still open:/)
      expect(reviewChip((await card(author)).review)).toBe('needs fixes')
    })
  })

  it('a number no card waits for says which review each red card has (#343 had #376, not #361)', async () => {
    db().prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
      JSON.stringify({ state: 'needs-fixes', verdict: 'fail', rounds: 2, reviewerChatId: review, reviewerTicket: no(review), target: 'branch', signature: '', at: 1 }),
      author
    )
    const out = await agent(other)({ review: 9_999 })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toContain(`#${no(author)} has #${no(review)}`)
  })

  it('says where to check a deletion that was squashed with the work, and takes the joined lines', async () => {
    writeFileSync(join(wt('author'), 'a.txt'), 'total = one\nname of the row\n')
    commit(wt('author'), 'take the line out')
    const landed = squash('author')
    expect(await say(other, landed, [asFix(landed, BUG)])).toMatch(/squashed together with the reviewed work: check it at the commit on the branch, or quote the lines around the gap/)
    expect(await say(other, landed, [asFix(landed, 'total = one\nname of the row')])).toMatch(/^Recorded/)
  })

  it('a checker that rebased did not make the commit it rebased onto', async () => {
    const sha = fix()
    git(h.proj, 'merge', '-q', '--ff-only', 'author')
    writeFileSync(join(wt('other'), 'd.txt'), 'its own work\n')
    commit(wt('other'), 'own')
    gitAs(wt('other'), 'rebase', '-q', 'main')
    expect(await say(other, sha, [blocker(sha)])).toMatch(/^Recorded/)
  })

  it('a major fixed in another file than the finding names takes a full reason', async () => {
    writeFileSync(join(wt('author'), 'c.txt'), 'data is saved before anything else\n')
    commit(wt('author'), 'fix it elsewhere')
    const sha = head(wt('author'))
    const f = { ...asFix(sha, 'data is saved before anything else'), file: 'c.txt' }
    expect(await say(other, sha, [f])).toMatch(/it is about a\.txt, not c\.txt; for a blocker fixed somewhere else, say in full/)
    expect(await say(other, sha, [{ ...f, evidence: 'The import now saves through c.txt first; killed the app in between twice and the row was there both times' }])).toMatch(/^Recorded/)
  })
})
