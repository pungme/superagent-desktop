import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, said, finished, closed, sweepTwice } from '../test/close-paths-project'
import { reviewChip, reviewNote, reviewerBrief, verdictMessage } from '../shared/conductor-review'
import { sentBackLine, stateLabel, stateTone, type ConductorSession } from '../shared/conductor'
import type { FollowCard } from '../shared/review-followup'

/**
 * "how do we fix this" (2026-12-31): three review cards were red although the reviews found nothing and only lacked a run
 * on a busy iPhone simulator, and a fourth stayed red because the check of its last point was refused.
 */
type Out = { content: { text: string }[]; isError?: boolean }
type Call = (i: unknown) => Promise<Out>
const HOUR = 3_600_000
const MISSING = 'iPhone unit and UI runs, German and English screens, because all simulators were occupied; the build for testing passed.'
/** The words of the three real reports, with other nouns. */
const OLD = [
  `VERDICT: fail\nSUMMARY: The web side passed my checks, both iPhone builds succeed, and I found no blocker or major problem. It fails only because the iPhone tests and screens could not be checked.\nNOT VERIFIED: ${MISSING}\nFINDINGS: none\n\nWAITING ON the iPhone simulator, for the iPhone tests and screens`,
  `Checks passed: 24 offline cases.\n\nVERDICT: fail\nSUMMARY: The web flows passed, including offline exits. No supported defect was found, but required native runtime verification remains incomplete.\nNOT VERIFIED: ${MISSING}\nFINDINGS: none\n\nDONE (agent_status)`,
  `Initial browser run: 60 passed, 3 failed, 1 skipped; all 6 focused reruns passed.\n\nVERDICT: fail\nSUMMARY: Build, typecheck and 900 unit tests passed. I read the later logs and completed cleanup without changing code.\nNOT VERIFIED: Native name-save recovery when the real operation never answers; the existing test bypasses it with a synthetic error, and all phone simulators were assigned elsewhere.\nFINDINGS: none`
]
/** The next reviewer: the missing part, then the whole report, then a verdict of its own on everything. */
const WHOLE = /Do that part first\. Then read its whole report below.*check every problem it describes anywhere.*your own verdict on ALL of the work/s
const looked = 'Read the function and ran its test: the call runs again now'

let nth = 0
const no = (id: string): number => (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
const own = (id: string): string => {
  const now = `${id}-nt${++nth}`
  db().prepare('UPDATE chats SET id = ? WHERE id = ?').run(now, id)
  h.events.set(now, h.events.get(id) ?? [])
  return now
}
const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD').trim()
const event = (id: string, kind: string, text: string, ts: number): void =>
  void db().prepare('INSERT INTO chat_events (chatId, kind, ts, data) VALUES (?, ?, ?, ?)').run(id, kind, ts, JSON.stringify({ text }))
const card = (id: string): ConductorSession => tools.sessionsOf({ workspaceId: 'w1', chatId: 'main' } as never, true).find((s) => s.chatId === id)!
const main = new Map<string, Call>()
const check = async (i: object): Promise<Out> => main.get('conductor_check_review')!(i)
const agentChecks = (id: string): Call => {
  const got = new Map<string, Call>()
  tools.registerWorkerTools({ registerTool: (n: string, _d: unknown, fn: never) => void got.set(n, fn) } as never, { chatId: id })
  return got.get('agent_check_review')!
}

beforeEach(() => {
  db().exec('CREATE TABLE chat_events (seq INTEGER PRIMARY KEY, chatId TEXT, kind TEXT, ts INTEGER, data TEXT)')
  main.clear()
  tools.registerConductorTools({ registerTool: (n: string, _d: unknown, fn: never) => void main.set(n, fn) } as never, { chatId: 'main' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('a review that found nothing and could not do one run', { timeout: 90_000 }, () => {
  let author: string
  let review: string
  const wt = (n: string): string => join(h.proj, '.worktrees', n)
  const kept = (): { state: string; rounds: number; reviewerChatId: string } =>
    JSON.parse((db().prepare('SELECT conductorReview AS r FROM chats WHERE id = ?').get(author) as { r: string }).r)
  const report = (text: string, o: object = {}): void => {
    db().prepare("DELETE FROM chat_events WHERE chatId = ? AND kind = 'assistant'").run(review)
    event(review, 'assistant', text, Date.now() - 5 * HOUR)
    h.kv.set(`conductor.reviewedRev:${review}`, head(wt('author')))
    db().prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
      JSON.stringify({ state: 'needs-fixes', verdict: 'fail', summary: text.split(/VERDICT: .*\n/)[1], rounds: 2, reviewerChatId: review, reviewerTicket: no(review), target: 'branch', signature: '1|a.ts', at: Date.now() - 6 * HOUR, ...o }),
      author
    )
  }
  /** The verdict of whoever reviews now, as the app hears it. */
  const verdict = async (text: string, id = kept().reviewerChatId): Promise<string[]> => {
    const out: string[] = []
    event(id, 'assistant', text, Date.now())
    await tools.handleReviewTurn(id, text, async (_c, t) => (out.push(t), { ok: true }))
    return out
  }
  beforeEach(() => {
    const load = join(h.proj, '..', `load-${++nth}`)
    writeFileSync(load, '1 8')
    vi.stubEnv('COVE_E2E_LOAD', load)
    author = own(finished('author', (d) => {
      writeFileSync(join(d, 'a.ts'), 'const total = one\n')
      commit(d, 'the work')
    }))
    review = own(finished('review', () => undefined))
    db().prepare("UPDATE chats SET title = 'Review: the work', conductorReviewOf = ?, conductorStateWhy = 'verdict: fail' WHERE id = ?").run(author, review)
    event(review, 'user', reviewerBrief({ asked: 'make the join screen nicer', claims: 'all works', criteria: 'It works on the iPhone', target: 'branch', ui: true, title: 'the work' }), Date.now() - 6 * HOUR)
  })

  beforeEach(() => db().exec("ALTER TABLE workspaces ADD COLUMN name TEXT NOT NULL DEFAULT 'proj'; ALTER TABLE workspaces ADD COLUMN archivedAt INTEGER; ALTER TABLE workspaces ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0"))

  it.each(OLD)('says so, never "problems found", also for a card from before (%#)', async (text) => {
    report(text)
    const s = card(review)
    expect(stateLabel(s)).toBe('Not tested yet: iPhone run')
    expect(stateTone(s)).toBe('done rv-untested')
    expect(sentBackLine(s)).toMatch(/^No problem found · still to test: .*simulators were/)
    const a = card(author)
    expect(reviewChip(a.review)).toBe('not tested yet')
    expect(reviewNote(a.review)).toMatch(/^No problem found\. Still to test: /)
    // An iPhone app from before reads only the state: "review unclear", neither "needs fixes" nor "verified".
    expect(a.review!.state).toBe('inconclusive')
    expect(stateLabel(a)).toBe('Waiting · not tested yet')
    expect(tools.conductorOverview().find((p) => p.workspaceId === 'w1')!.needsFixes ?? 0).toBe(0)
  })

  it('counts as no pass: neither card closes, on main or not, and the store keeps the fail', async () => {
    report(OLD[0])
    git(h.proj, 'merge', '-q', '--ff-only', 'author')
    await sweepTwice(Date.now() + 48 * HOUR)
    await tools.tidyProject('w1', { personAsked: true })
    expect([closed(author), closed(review)]).toEqual([false, false])
    expect(kept().state).toBe('needs-fixes')
    expect(db().prepare('SELECT conductorStateWhy AS w FROM chats WHERE id = ?').get(review)).toEqual({ w: 'verdict: fail' })
    const no1 = await main.get('conductor_close_session')!({ ticket: no(review) })
    expect(no1.content[0].text).toMatch(/Not closed: .*found no problem and could not test this.*rereview_of/)
    expect(closed(review)).toBe(false)
    // Nobody's word stands in for the run.
    const out = await check({ review: no(review), revision: head(h.proj), findings: [{ n: 1, result: 'not_a_problem', file: 'a.ts', quote: 'const total = one', evidence: looked }] })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toMatch(/found no problem.*nobody's word settles it.*Next: conductor_review with rereview_of/s)
  })

  it('stays "problems found" whenever the words leave a doubt', async () => {
    const doubt = [
      OLD[0].replace('I found no blocker or major problem', 'The import loses the last row'),
      OLD[1].replace('No supported defect was found', 'The offline exit is broken'),
      OLD[2].replace('FINDINGS: none', 'FINDINGS:\n[major] a.ts:1 the total is wrong — ran it — add them'),
      OLD[2].replace('FINDINGS: none', 'FINDINGS:\n[minor] a.ts:1 a name — read it — rename'),
      OLD[2].replace(/\nFINDINGS: none/, ''),
      OLD[2].replace(/NOT VERIFIED: .*\n/, ''),
      OLD[2].replace(/NOT VERIFIED: .*\n/, 'NOT VERIFIED: the iPhone app, it crashes at the start\n'),
      `One major problem is left, see above.\n${OLD[2]}`
    ]
    for (const [i, text] of doubt.entries()) {
      report(text)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + (i + 1) * 31_000 })
      expect([i, stateLabel(card(review))]).toEqual([i, 'Reviewed · problems found'])
    }
  })

  it('a reviewer can say it with a verdict of its own; minor points beside it fail nothing', async () => {
    report(OLD[0], { state: 'reviewing', verdict: undefined, rounds: 1 })
    const out = await verdict('VERDICT: not tested\nSUMMARY: Everything else is checked and fine.\nNOT VERIFIED: iPad run: no simulator was free\nFINDINGS:\n[minor] a.ts:1 a name — read it — rename')
    expect(stateLabel(card(review))).toBe('Not tested yet: iPad run')
    expect(kept().state).toBe('needs-fixes')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/NOT TESTED YET: it found only minor points.*send nothing to the author.*do not propose landing.*minor points stay on the card/s)
    expect(out[0]).toContain('Superagent starts one more review')
    expect(out[0]).not.toMatch(/This is a FAIL/)
  })

  it('its minor points stay on both cards and can be checked off, and that settles nothing while the run is missing', async () => {
    const text = 'VERDICT: not tested\nSUMMARY: Everything else is checked and fine.\nNOT VERIFIED: iPhone run: no simulator was free\nFINDINGS:\n[minor] a.ts:1 a name — read it — rename\n[minor] a.ts:1 the date is cut off at 390 px — picture — two lines'
    report(text)
    git(h.proj, 'merge', '-q', '--ff-only', 'author')
    expect(sentBackLine(card(review))).toBe('2 minor points open · still to test: iPhone run: no simulator was free')
    expect(reviewNote(card(author).review)).toBe('2 minor points open. Still to test: iPhone run: no simulator was free')
    expect((await check({ review: no(review) })).content[0].text).toMatch(/found 2 problems.*does not settle it.*rereview_of/s)

    const off = (n: number): object => ({ n, result: 'not_a_problem', file: 'a.ts', quote: 'const total = one', evidence: `${looked}, and nothing is wrong with it for the person who uses it` })
    const one = await check({ review: no(review), revision: head(h.proj), findings: [off(1)] })
    expect(one.content[0].text).toMatch(/^Recorded.*still says "not tested yet".*Still open:\n2\./s)
    const two = await check({ review: no(review), revision: head(h.proj), findings: [off(2)] })
    expect(two.content[0].text).toMatch(/^Recorded.*still says "not tested yet"/)
    expect(two.content[0].text).not.toContain('Still open')

    expect(stateLabel(card(review))).toBe('Not tested yet: iPhone run')
    expect(sentBackLine(card(review))).toMatch(/^2 not a problem · checked by the Conductor · still to test: iPhone run/)
    expect(reviewChip(card(author).review)).toBe('not tested yet')
    // On main and every point checked off: still neither closes, by itself or by the Conductor.
    await sweepTwice(Date.now() + 48 * HOUR)
    await tools.tidyProject('w1', { personAsked: true })
    const no1 = await main.get('conductor_close_session')!({ ticket: no(review) })
    expect(no1.content[0].text).toMatch(/Not closed: .*only minor points and could not test this/)
    expect([closed(author), closed(review)]).toEqual([false, false])
    // And the missing run still starts by itself.
    const [c] = (await tools.followCards('w1', Date.now() + 49 * HOUR)) as FollowCard[]
    expect(c).toMatchObject({ kind: 'rereview', nothingListed: true, untested: true })
    expect(await tools.reviewAgain('w1', c)).toBe(true)
  })

  it('a reviewer in line for a simulator is not pushed into a verdict', async () => {
    report(OLD[0], { state: 'reviewing', verdict: undefined, rounds: 1 })
    tools.setReclaimInfo({ waitsForSim: (id: string) => id === review } as never)
    try {
      expect(await verdict('The web side is checked. WAITING ON the iPhone simulator')).toEqual([])
      expect(kept()).toMatchObject({ state: 'reviewing' })
      expect(kept()).not.toHaveProperty('asked')
    } finally {
      tools.setReclaimInfo({ waitsForSim: () => false, simHoldLines: () => [], freedOf: () => null, held: () => [], simsHeldAll: () => new Map() } as never)
    }
    expect((await verdict('The web side is checked.'))[0]).toMatch(/ended without a verdict line/)
  })

  describe('the missing run', () => {
    let clock = 0
    const start = async (): Promise<string> => {
      const [c] = (await tools.followCards('w1', Date.now() + (clock += 10 * 60_000))) as FollowCard[]
      expect(c).toMatchObject({ kind: 'rereview', nothingListed: true, untested: true })
      expect(await tools.reviewAgain('w1', c)).toBe(true)
      return kept().reviewerChatId
    }
    beforeEach(() => {
      clock = 0
      report(OLD[1])
    })

    it('is started without waiting for the author, asks for that run first, and its pass settles the card', async () => {
      const again = await start()
      const brief = h.sent.find((x) => x.chatId === again)!.text
      expect(brief).toContain(`It could not check: ${MISSING}`)
      expect(brief).toMatch(WHOLE)
      expect(stateLabel(card(review)), 'visible until it is done').toBe('Not tested yet: iPhone run')
      await verdict('VERDICT: pass\nSUMMARY: The iPhone run passed.\nNOT VERIFIED: none\nFINDINGS: none')
      expect(reviewChip(card(author).review)).toBe('verified')
    })
    it('that fails is a real problem', async () => {
      await start()
      await verdict('VERDICT: fail\nSUMMARY: The app closes on save.\nNOT VERIFIED: none\nFINDINGS:\n[blocker] a.ts:1 the app closes on save — log — keep the reference')
      expect(reviewChip(card(author).review)).toBe('needs fixes')
    })
    it('that could not be done again leaves the card as it was, and none starts by itself after that', async () => {
      await start()
      await verdict(OLD[0])
      expect(reviewChip(card(author).review)).toBe('not tested yet')
      expect(await tools.followCards('w1', Date.now() + (clock += 24 * HOUR))).toEqual([])
    })
    it('work changed since: all of it is looked at', async () => {
      writeFileSync(join(wt('author'), 'a.ts'), 'const total = one + two\n')
      commit(wt('author'), 'more')
      const again = await start()
      const brief = h.sent.find((x) => x.chatId === again)!.text
      expect(brief).toContain('The work has changed since')
      expect(brief).toMatch(WHOLE)
    })
    it.each([
      ['before its verdict', 0],
      ['far down a long report', 9000]
    ])('a problem it only tells of in its text (%s) is put before the next reviewer, who judges all of the work', async (_n, before) => {
      const told = 'I saved with a full disk: the draft is gone, and the Save button is broken.'
      report(`${'Checked one more page, fine.\n'.repeat(before / 29)}${told}\n\nVERDICT: fail\nSUMMARY: The pages were read.\nNOT VERIFIED: iPhone run: no simulator was free\nFINDINGS: none`)
      const again = await start()
      const brief = h.sent.find((x) => x.chatId === again)!.text
      expect(brief).toMatch(WHOLE)
      expect(brief).toContain(told)
      expect(brief).toContain('NOT VERIFIED: iPhone run: no simulator was free')
      expect(brief).not.toMatch(/found no problem|exactly that part|counts? what #\d+ checked as checked/)
      expect(reviewChip(card(author).review), 'no pass before that verdict').not.toBe('verified')
      await verdict('VERDICT: fail\nSUMMARY: The iPhone run passed, but the draft is lost.\nNOT VERIFIED: none\nFINDINGS:\n[blocker] a.ts:1 a full disk loses the draft — ran it — keep it until saved')
      expect(reviewChip(card(author).review)).toBe('needs fixes')
    })
    it('a report too long to hand over whole says what is left out, and keeps its end', async () => {
      report(`${'Checked one more page, fine.\n'.repeat(1500)}${OLD[1]}`)
      const again = await start()
      const brief = h.sent.find((x) => x.chatId === again)!.text
      expect(brief).toMatch(/\d+ characters of it are left out here/)
      expect(brief).toContain('No supported defect was found')
    })
    it('started by hand, it is asked for the same', async () => {
      const whole = /that run first, then .*verdict on all of the work/
      expect((await main.get('conductor_close_session')!({ ticket: no(review) })).content[0].text).toMatch(whole)
      expect((await check({ review: no(review) })).content[0].text).toMatch(whole)
      expect(verdictMessage({ title: 'x', ticket: 1, target: 'branch', verdict: 'fail', summary: '', round: 1, authorAlive: true, untested: 'iPhone run', review: 2 } as never)).toMatch(whole)
    })
  })

  describe('recording the check of its last point', () => {
    const SWALLOWED = "  expect(width).toBe(wide); // the ring stands in for the words await snap(page, 'sending')\n  await done()\n"
    const FIXED = "  expect(width).toBe(wide);\n  // the ring stands in for the words\n  await snap(page, 'sending')\n  await done()\n"
    const FAIL = (level: string): string => `VERDICT: fail\nSUMMARY: One point is left.\nNOT VERIFIED: the iPhone app was only built\nFINDINGS:\n[${level}] a.ts:1 the comment swallows the snap call — read it — own line`
    const fix = (): string => {
      writeFileSync(join(wt('author'), 'a.ts'), SWALLOWED)
      commit(wt('author'), 'reviewed work')
      h.kv.set(`conductor.reviewedRev:${review}`, head(wt('author')))
      writeFileSync(join(wt('author'), 'a.ts'), FIXED)
      commit(wt('author'), 'the call runs again')
      return head(wt('author'))
    }
    const one = (sha: string, quote: string, evidence = looked): object => ({ review: no(review), revision: sha, findings: [{ n: 1, result: 'fixed', fixed_in: sha, file: 'a.ts', quote, evidence }] })

    it.each([
      ['the swallowed line, gone', "expect(width).toBe(wide); // the ring stands in for the words await snap(page, 'sending')"],
      ['the line of its own', "  await snap(page, 'sending')"],
      ['the three lines as they stand now', "expect(width).toBe(wide);\n  // the ring stands in for the words\n  await snap(page, 'sending')"]
    ])('a fix that is only a line break counts: %s', async (_n, quote) => {
      report(FAIL('minor'))
      const sha = fix()
      const out = await check(one(sha, quote))
      expect(out.content[0].text).toMatch(/^Recorded.*problems resolved/)
      const s = card(review)
      expect(stateLabel(s)).toBe('Reviewed · problems resolved')
      // What the review never tested stays in sight.
      expect(sentBackLine(s)).toContain('the review did not test: the iPhone app was only built')
      expect(reviewChip(card(author).review)).toBe('fixes checked')
      git(h.proj, 'merge', '-q', '--ff-only', 'author')
      await check(one(sha, quote))
      await sweepTwice()
      expect(closed(review)).toBe(true)
    })

    it('a major one needs the reason in full, and new indentation alone is still no fix', async () => {
      report(FAIL('major'))
      const sha = fix()
      expect((await check(one(sha, "  await snap(page, 'sending')"))).content[0].text).toMatch(/only laid the line out anew.*at least 80/)
      writeFileSync(join(wt('author'), 'a.ts'), FIXED.replace('  await done', '      await done'))
      commit(wt('author'), 'indent')
      const indent = head(wt('author'))
      expect((await check(one(indent, 'await done()'))).content[0].text).toMatch(/neither added nor removed/)
      expect(stateLabel(card(review))).toBe('Reviewed · problems found')
    })

    it('a refusal says what to do next', async () => {
      report(FAIL('minor'))
      const sha = fix()
      const text = (await check(one(sha, 'await done()\nnever there at all'))).content[0].text
      expect(text).toContain(`copy a line it added or removed out of git show ${sha.slice(0, 8)} -- a.ts`)
      writeFileSync(join(wt('author'), 'b.ts'), 'something else entirely\n')
      commit(wt('author'), 'other')
      const other = (await check(one(head(wt('author')), "await snap(page, 'sending')"))).content[0].text
      expect(other).toMatch(new RegExp(`commits that changed that file since the review: ${sha.slice(0, 8)}`))
      expect(other).toMatch(/Next: correct that and call this again/)
    })
  })
})

describe('a project that is a folder of several repositories', { timeout: 90_000 }, () => {
  let api: string
  let review: string
  let sha: { base: string; work: string; fix: string }
  const REPORT = (work: string): string =>
    `Reviewed ${work.slice(0, 8)}.\n\nVERDICT: fail\nSUMMARY: One real one.\nNOT VERIFIED: none\nFINDINGS:\n[major] src/total.ts:1 the total is wrong — ran it — add them`
  const fixed = (o: object = {}): object => ({ n: 1, result: 'fixed', fixed_in: sha.fix, file: 'api/src/total.ts', quote: 'total = one + two', evidence: looked, ...o })
  const later = async (): Promise<void> => void (await new Promise((r) => setTimeout(r, 1_100)))
  const verdict = async (text: string): Promise<void> => {
    event(review, 'assistant', text, Date.now())
    said(review, text, Date.now())
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
  }
  beforeEach(async () => {
    rmSync(join(h.proj, '.git'), { recursive: true, force: true })
    ;[api] = ['api', 'app'].map((n) => {
      const d = join(h.proj, n)
      mkdirSync(join(d, 'src'), { recursive: true })
      git(d, 'init', '-q', '-b', 'main')
      writeFileSync(join(d, 'src', 'total.ts'), `// ${n}\n`)
      commit(d, `init ${n}`)
      return d
    })
    const base = head(api)
    git(api, 'checkout', '-q', '-b', 'work')
    writeFileSync(join(api, 'src', 'total.ts'), '// api\ntotal = one\n')
    commit(api, 'the work')
    const work = head(api)
    // Started like any other agent: nothing links it to an author, and Superagent wrote down no version.
    review = `loose-${++nth}`
    db().prepare("INSERT INTO chats (id, workspaceId, title, updatedAt, conductorState, conductorStateWhy, conductorStateBy, conductorStateVersion) VALUES (?, 'w1', 'Totals independent review', 1, 'done', 'verdict: fail', 'agent', 999)").run(review)
    const { connectChat } = await import('./conductor-store')
    connectChat(db() as never, 'w1', review)
    event(review, 'user', `Independent review: api, commit ${work.slice(0, 8)} on top of ${base.slice(0, 8)}. Author: #777.`, Date.now() - 60_000)
    await verdict(REPORT(work))
    vi.useRealTimers()
    await later()
    writeFileSync(join(api, 'src', 'total.ts'), '// api\ntotal = one + two\n')
    commit(api, 'add them')
    sha = { base, work, fix: head(api) }
    git(api, 'checkout', '-q', 'main')
  })
  it('a check is recorded in the repository that has the commit, and the card clears', async () => {
    const list = await check({ review: no(review) })
    expect(list.content[0].text).toMatch(/found 1 problem.*\n1\. \[major\]/)
    const out = await check({ review: no(review), revision: sha.fix, findings: [fixed()] })
    expect(out.content[0].text).toMatch(/^Recorded.*problems resolved.*not on main yet/)
    expect(stateLabel(card(review))).toBe('Reviewed · problems resolved')
    git(api, 'merge', '-q', '--ff-only', 'work')
    await check({ review: no(review), revision: sha.fix, findings: [fixed({ file: 'src/total.ts' })] })
    expect(sentBackLine(card(review))).toMatch(/^Fixed in [0-9a-f]{8} · checked by the Conductor$/)
  })
  it('says what to do when the commit is in none of them, or the proof is not there', async () => {
    const none = await check({ review: no(review), revision: 'deadbeef1', findings: [fixed()] })
    expect(none.content[0].text).toMatch(/not a commit in any repository of this project \((api, app|app, api)[^)]*\).*call this again/)
    // Made before the verdict, and the review names it nowhere: whatever the reviewer saw, this is no fix of it.
    git(api, 'checkout', '-q', 'work')
    writeFileSync(join(api, 'src', 'total.ts'), '// api\ntotal = one + two + three\n')
    git(api, 'add', '-A')
    vi.stubEnv('GIT_COMMITTER_DATE', new Date(Date.now() - HOUR).toISOString())
    git(api, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'earlier')
    const early = head(api)
    const old = await check({ review: no(review), revision: early, findings: [fixed({ fixed_in: early, quote: 'total = one + two + three' })] })
    expect(old.content[0].text).toMatch(/older than the review/)
    expect(stateLabel(card(review))).toBe('Reviewed · problems found')
  })
  it('refuses the author, also when only the brief names it', async () => {
    const id = `maker-${++nth}`
    db().prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES (?, 'w1', 'Totals', 1)").run(id)
    const { connectChat } = await import('./conductor-store')
    connectChat(db() as never, 'w1', id)
    db().prepare('UPDATE chats SET ticketNumber = 777 WHERE id = ?').run(id)
    const out = await agentChecks(id)({ review: no(review), revision: sha.fix, findings: [fixed()] })
    expect(out.content[0].text).toMatch(/cannot clear it/)
  })
  it('a version nobody can name for certain is not guessed', async () => {
    git(api, 'checkout', '-q', '-b', 'side', sha.base)
    writeFileSync(join(api, 'other.ts'), 'something else\n')
    commit(api, 'side')
    await verdict(`${REPORT(sha.work)}\n\nAlso looked at ${head(api)}.`)
    const out = await check({ review: no(review), revision: sha.fix, findings: [fixed()] })
    expect(out.content[0].text).toMatch(/not known.*conductor_send_to_session to #/s)
  })
})
