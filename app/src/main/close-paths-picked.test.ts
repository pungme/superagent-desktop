import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, closed, said, conflict, ahead, edits, reviewer, finished, sweepTwice } from '../test/close-paths-project'

const sessionGit = await import('./session-git')

/**
 * What the person's "Close anyway" closes, and what it does not (close-paths.test.ts has the other paths).
 */
describe('the person picked "Close anyway" for named agents (2026-12-25, asked twice, refused twice)', { timeout: 90_000 }, () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
  })
  const num = (id: string): number =>
    (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
  const close = async (id: string, extra = {}): Promise<{ text: string; isError?: boolean }> => {
    const r = await server.get('conductor_close_session')!({ ticket: num(id), ...extra })
    return { text: r.content[0].text, isError: r.isError }
  }
  /** What Main sent after the pick, word for word. */
  const asMain = { how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' }
  const ask = (question: string, ts: number, labels = ['Keep them open', 'Close anyway']): void =>
    said('main', `One thing:\n\n\`\`\`ask\n${JSON.stringify({ question, multiple: false, options: labels.map((label) => ({ label })) })}\n\`\`\``, ts)
  /** Post the question a refusal handed over, word for word, and tap "Close anyway". Returns the question. */
  let clock = 0
  const answer = (refusal: string): string => {
    expect(refusal).toMatch(/^Not closed/)
    const q = /\{[\s\S]*\}/.exec(refusal)![0]
    const at = Date.now() + ++clock
    said('main', `\`\`\`ask\n${q}\n\`\`\``, at)
    said('main', 'Close anyway', at, 'user')
    return (JSON.parse(q) as { question: string }).question
  }
  const kept = (name: string): void => {
    expect(git(h.proj, 'log', '-1', '--format=%s', name).trim()).toBe('work not on main')
    expect(existsSync(join(h.proj, '.worktrees', name, 'b.txt'))).toBe(true)
  }

  it('refused, asked, picked: the same call closes it the first time, and only the agents named', async () => {
    const [a, b, other] = ['pick-a', 'pick-b', 'pick-other'].map((n) => finished(n, ahead))
    const now = Date.now()
    said('main', 'close the finished ones', now - 60 * 60_000, 'user')
    for (const id of [a, b]) expect((await close(id, { how: 'keep' })).isError).toBe(true)
    ask(`Close both old agents (#${num(a)}, #${num(b)})? Their folders and branches stay.`, now - 9_000)
    said('main', 'Close anyway', now - 8_000, 'user')
    // What the person really wrote twelve seconds later: a question, not a change of mind.
    said('main', 'U sure no problems left to fix with all the agents?', now - 7_000, 'user')
    // It did not say what they hold: one recorded question for both, and its answer closes them.
    answer((await close(a, asMain)).text)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
    // Also without the flag, and `discard` never throws the work away on this answer.
    expect((await close(b, { how: 'discard' })).text).toMatch(/^Closed/)
    kept('pick-a')
    kept('pick-b')
    expect((await close(other, asMain)).text).toMatch(/^Not closed/)
    expect(closed(other)).toBe(false)
  })

  it('one pick covers all 12 agents of the question, reviewers and a range included', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => (i % 2 ? finished : reviewer)(`many-${i}`, i % 3 ? ahead : edits))
    const n = ids.map(num)
    const now = Date.now()
    ask(`Close all 12 (${n.slice(0, 8).map((x) => `#${x}`).join(', ')} and #${n[8]} to #${n[11]})?`, now - 9_000)
    said('main', 'Close anyway', now - 8_000, 'user')
    const q = answer((await close(ids[0], asMain)).text)
    for (const x of n) expect(q).toContain(`#${x} (`)
    const out: string[] = []
    for (const id of ids) out.push((await close(id, asMain)).text)
    expect(out.filter((t) => !/^Closed/.test(t))).toEqual([])
    expect(ids.every(closed)).toBe(true)
    kept('many-1')
    expect(readFileSync(join(h.proj, '.worktrees', 'many-0', 'a.txt'), 'utf8')).toBe('edited, never committed\n')
    expect(h.sent).toEqual([])
  })

  it('is no go after a new order to the agent, after "keep it open", or on "Keep them open"', async () => {
    const id = finished('pick-void', ahead)
    const now = Date.now()
    ask(`Close #${num(id)}?`, now - 9_000)
    said('main', 'Keep them open', now - 8_000, 'user')
    expect((await close(id, asMain)).isError).toBe(true)
    ask(`Close #${num(id)}?`, now - 7_000)
    said('main', 'Close anyway', now - 6_000, 'user')
    said('main', 'wait, keep it open', now - 5_000, 'user')
    expect((await close(id, asMain)).isError).toBe(true)
    ask(`Close #${num(id)}?`, now - 4_000)
    said('main', 'Close anyway', now - 3_000, 'user')
    said(id, 'Please also fix the footer', now - 2_000, 'user')
    expect((await close(id, asMain)).isError).toBe(true)
    expect(closed(id)).toBe(false)
  })

  type Opt = { label: string; hint?: string }
  const post = (spec: { question: string; multiple?: boolean; options: Opt[] }, ts: number): void =>
    said('main', `One thing:\n\n\`\`\`ask\n${JSON.stringify(spec)}\n\`\`\``, ts)
  const tap = (text: string, ts: number): void => said('main', text, ts, 'user')
  const specIn = (text: string): { question: string; options: Opt[] } => JSON.parse(/\{[\s\S]*\}/.exec(text)![0])

  // The independent review's table: #B holds an edit nobody saved, and nobody said to close it.
  it.each([
    ['#B is still working on the fixes. Close its old review #A?', 'Close anyway', true],
    ['Close #A anyway? #B still has unsaved work.', 'Close anyway', true],
    ["#B's work is merged. Close the review #A?", 'Close anyway', true],
    ['What should happen to #A and #B?', 'Close the others, keep #B', false],
    ['#A and #B are finished. When should they go?', 'Close after merging', false],
    ['Close #A and #B?', 'Close nothing', false],
    ['Close #A and #B?', 'Close later', false],
    ['Close #A and #B?', 'Close when released', false],
    ['Close #A and #B?', 'Close the passed ones', false],
    ['Close #A and #B?', 'Close them later', false]
  ])('"%s" / %s: #B stays open', async (question, pick, closesA) => {
    const [a, b] = [finished('tab-a', ahead), finished('tab-b', edits)]
    const w = (t: string): string => t.replace(/#A/g, `#${num(a)}`).replace(/#B/g, `#${num(b)}`)
    const now = Date.now()
    post({ question: w(question), options: [{ label: 'Keep both open' }, { label: w(pick) }] }, now - 9_000)
    tap(w(pick), now - 8_000)
    for (const extra of [{ ...asMain, person_quote: w(pick) }, { how: 'discard', unsaved_ok: true }])
      expect((await close(b, extra)).isError).toBe(true)
    expect(closed(b)).toBe(false)
    expect(git(join(h.proj, '.worktrees', 'tab-b'), 'status', '--porcelain')).toMatch(/a\.txt/)
    // #A holds commits the question did not mention: said first, for #A alone, then it closes.
    const first = (await close(a, asMain)).text
    expect(first).toMatch(/^Not closed/)
    if (!closesA) return
    expect(answer(first)).toMatch(new RegExp(`^Close #${num(a)} \\(unmerged work\\)\\?`))
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
    expect(closed(b)).toBe(false)
  })

  // The re-review's table: nobody told the person that #B holds an edit.
  it.each([
    ['Close #A and #B?', 'Close both'],
    ['Close #A and #B?', 'Close anyway'],
    ['Close all 2 finished agents #A, #B?', 'Close them']
  ])('not told: "%s" / %s does not close #B, the refusal says what it holds', async (question, pick) => {
    const [a, b] = [finished('un-a', ahead), finished('un-b', edits)]
    const w = question.replace('#A', `#${num(a)}`).replace('#B', `#${num(b)}`)
    const now = Date.now()
    post({ question: w, options: [{ label: 'Keep them open' }, { label: pick }] }, now - 9_000)
    tap(pick, now - 8_000)
    for (const extra of [{}, { how: 'keep' }, { ...asMain, person_quote: pick }]) {
      const out = await close(b, extra)
      expect(out.text).toMatch(/^Not closed: Not finished: unsaved work/)
      expect(specIn(out.text).question).toContain(`#${num(b)} (unsaved work)`)
      expect(specIn(out.text).question).toContain(`#${num(a)} (unmerged work)`)
    }
    expect(closed(b)).toBe(false)
  })

  it('not told: an out-of-date question (told about commits, then a new order and an unsaved edit)', async () => {
    const id = finished('stale', ahead)
    const text = (await close(id, { how: 'keep' })).text
    expect(text).toMatch(/unmerged work/)
    const at = Date.now()
    said(id, 'Please also change the footer', at + 5, 'user')
    edits(join(h.proj, '.worktrees', 'stale'))
    post(specIn(text), at + 1)
    tap('Close anyway', at + 10)
    const again = await close(id, asMain)
    expect(again.text).toMatch(/^Not closed/)
    expect(specIn(again.text).question).toMatch(/unsaved and unmerged work, new work since you were last asked/)
    expect(closed(id)).toBe(false)
    await new Promise((r) => setTimeout(r, 20))
    answer(again.text)
    expect((await close(id, asMain)).text).toMatch(/^Closed/)
  })

  it('not told: another kind of work since the question, without any order', async () => {
    const id = finished('other-kind', ahead)
    const text = (await close(id, { how: 'keep' })).text
    edits(join(h.proj, '.worktrees', 'other-kind'))
    answer(text)
    const again = await close(id, asMain)
    expect(again.text).toMatch(/^Not closed/)
    expect(specIn(again.text).question).toContain('unsaved and unmerged work')
  })

  it('the loop: "Close anyway" on any wording, then on the recorded question, closes all; no question comes twice', async () => {
    const ids = [finished('loop-a', ahead), finished('loop-b', edits), reviewer('loop-c', edits), finished('loop-d', () => undefined)]
    const now = Date.now()
    const own = `Close these 4 agents: ${ids.map((i) => `#${num(i)}`).join(', ')}?`
    post({ question: own, options: [{ label: 'Keep them open' }, { label: 'Close anyway' }] }, now - 9_000)
    tap('Close anyway', now - 8_000)
    const round = async (): Promise<string[]> => {
      const texts: string[] = []
      for (const id of ids) if (!closed(id)) texts.push((await close(id, asMain)).text)
      return texts.filter((t) => /^Not closed/.test(t))
    }
    const first = await round()
    // The clean one is gone; the three others are ONE question between them.
    expect(closed(ids[3])).toBe(true)
    const questions = new Set(first.map((t) => specIn(t).question))
    expect([first.length, questions.size]).toEqual([3, 1])
    expect(questions.has(own)).toBe(false)
    answer(first[0])
    expect(await round()).toEqual([])
    expect(ids.every(closed)).toBe(true)
  })

  it('conductor_ask_close: an agent it cannot read is asked about, a working one is said to work', async () => {
    const [stuck, busy, clean] = [finished('ask-stuck', conflict), finished('ask-busy', edits), finished('ask-clean', () => undefined)]
    tools.setGeneratingProbe((id) => id === busy)
    const q = specIn((await server.get('conductor_ask_close')!({ numbers: [stuck, busy, clean].map(num) })).content[0].text)
    expect(q.question).toContain(`#${num(stuck)} (stopped halfway through combining changes)`)
    expect(q.question).toContain(`#${num(busy)} (unsaved work, still working)`)
    expect(q.question).toContain('Closing stops the ones still working.')
    tools.setGeneratingProbe(() => false)
    post(q, Date.now() + 1)
    tap('Close anyway', Date.now() + 2)
    expect((await close(stuck, asMain)).text).toMatch(/^Closed/)
  })

  it('a reviewer stuck halfway through a merge is never put to the person', async () => {
    const id = reviewer('rev-stuck', conflict)
    await sweepTwice()
    await new Promise((r) => setTimeout(r, 50))
    expect(h.sent.length).toBe(1)
    expect(h.sent[0].text).toMatch(/Do not ask the person/)
    expect(h.sent[0].text).not.toMatch(/```ask/)
    expect((await close(id)).text).toMatch(/Do not ask the person/)
    expect(closed(id)).toBe(false)
  })

  it('the refusal\'s own question is written down: posted, tapped, closed the first time, for that agent only', async () => {
    const [a, b] = [finished('rec-a', ahead), finished('rec-b', edits)]
    const now = Date.now()
    const q = specIn((await close(a, { how: 'keep' })).text)
    post(q, now + 1_000)
    tap('Close anyway', now + 2_000)
    expect((await close(b, asMain)).isError).toBe(true)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
  })

  it('conductor_ask_close: one question for 12, reviewers and clean agents left out, exactly those close', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => finished(`set-${i}`, i % 2 ? ahead : edits))
    const [rev, clean, other] = [reviewer('set-rev', () => undefined), finished('set-clean', () => undefined), finished('set-other', edits)]
    const out = await server.get('conductor_ask_close')!({ numbers: [...ids, rev, clean].map(num) })
    expect(out.content[0].text).toMatch(new RegExp(`Left out: #${num(rev)} is a reviewer.*#${num(clean)} holds nothing`))
    const q = specIn(out.content[0].text)
    expect(q.question).toContain('these 12 agents')
    post(q, Date.now() + 1_000)
    tap('Close anyway', Date.now() + 2_000)
    expect((await close(other, asMain)).isError).toBe(true)
    const said12: string[] = []
    for (const id of ids) said12.push((await close(id, asMain)).text)
    expect(said12.filter((t) => !/^Closed/.test(t))).toEqual([])
    expect(readFileSync(join(h.proj, '.worktrees', 'set-0', 'a.txt'), 'utf8')).toBe('edited, never committed\n')
  })

  it('answered on the phone or a card: no quote, the click kept for its own question decides', async () => {
    const { ledger } = await import('./asks')
    const [a, b] = [finished('ph-a', edits), finished('ph-b', edits)]
    const now = Date.now()
    const q = (id: string): { question: string; options: Opt[] } => ({ question: `Close #${num(id)}?`, options: [{ label: 'Keep it open' }, { label: 'Close anyway' }] })
    post(q(a), now - 9_000)
    post(q(b), now - 8_000)
    // The older question is the one tapped on the phone.
    await ledger.answer({ chatId: 'main', at: now - 9_000, spec: q(a) }, 'Close anyway', { via: 'phone' })
    tap('Close anyway', Date.now() + 50)
    expect((await close(b, asMain)).isError).toBe(true)
    const q1 = answer((await close(a, asMain)).text)
    expect(q1).toContain(`#${num(a)} (`)
    expect(q1).not.toContain(`#${num(b)}`)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
  })

  it('tapped together with a second button: that other job changes nothing, "Keep" does', async () => {
    const [a, b] = [finished('two-a', ahead), finished('two-b', ahead)]
    const now = Date.now()
    const q = (id: string): { question: string; multiple: boolean; options: Opt[] } => ({
      question: `Close #${num(id)}, and release what's on main?`,
      multiple: true,
      options: [{ label: 'Close anyway' }, { label: 'Release to TestFlight' }, { label: 'Keep it open' }]
    })
    post(q(b), now - 9_000)
    tap('Close anyway, Keep it open', now - 8_000)
    expect((await close(b, asMain)).isError).toBe(true)
    post(q(a), now - 7_000)
    tap('Close anyway, Release to TestFlight', now - 6_000)
    answer((await close(a, asMain)).text)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
    expect((await close(b, asMain)).isError).toBe(true)
  })
})

// 2026-12-28: a folder is never removed while any other chat works in it (folder-use.ts).
describe('a close that takes the folder, with another chat in it', () => {
  afterEach(() => void vi.restoreAllMocks())
  it.each(['discard', 'merge'] as const)('how: %s closes the agent, keeps the folder and says so', async (how) => {
    const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[] }>>()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    const run = async (name: string, shared: boolean): Promise<string> => {
      const id = finished(name, () => undefined)
      if (shared)
        db()
          .prepare("INSERT INTO chats (id, workspaceId, title, updatedAt, cwd) VALUES (?, 'w1', 'Neighbour', 1, ?)")
          .run(`beside-${name}`, join(h.proj, '.worktrees', name))
      const t = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
      said('main', how === 'merge' ? `merge and close #${t}` : `close #${t}`, Date.now(), 'user')
      if (how === 'merge') {
        writeFileSync(join(h.proj, '.worktrees', name, `${name}.txt`), 'work')
        commit(join(h.proj, '.worktrees', name), 'work')
      }
      const r = await server.get('conductor_close_session')!({ ticket: t, how, unsaved_ok: true })
      expect(r.content[0].text).toMatch(/^Closed/)
      expect(closed(id)).toBe(true)
      return r.content[0].text
    }
    const kept = await run(`${how}-shared`, true)
    expect(kept).toContain('“Neighbour” works there too')
    expect(existsSync(join(h.proj, '.worktrees', `${how}-shared`, 'a.txt'))).toBe(true)
    // A merge commits the neighbour's edits too: said, not left to be found.
    expect(kept.includes('whichever chat did it')).toBe(how === 'merge')
    expect(await run(`${how}-alone`, false)).not.toContain('stays')
    expect(existsSync(join(h.proj, '.worktrees', `${how}-alone`))).toBe(false)
  })

  it.each(['conductor_merge_session', 'the phone'])('%s: says whose work came along, or nothing', async (by) => {
    const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[] }>>()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    const merge = async (name: string, shared: boolean): Promise<string> => {
      const id = finished(name, () => undefined)
      const at = join(h.proj, '.worktrees', name)
      if (shared)
        db()
          .prepare("INSERT INTO chats (id, workspaceId, title, updatedAt, cwd) VALUES (?, 'w1', 'Neighbour', 1, ?)")
          .run(`beside-${name}`, at)
      writeFileSync(join(at, `${name}.txt`), 'work')
      commit(at, 'work')
      vi.spyOn(sessionGit, 'freshGit').mockResolvedValue({ branch: name, unmerged: 1 })
      if (by === 'the phone') {
        const r = await tools.conductorMergeFor('w1', id)
        expect(r.ok).toBe(true)
        return r.stays ?? ''
      }
      const t = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
      said('main', `merge #${t}`, Date.now(), 'user')
      return (await server.get('conductor_merge_session')!({ ticket: t })).content[0].text
    }
    const tag = by === 'the phone' ? 'p' : 'm'
    expect(await merge(`${tag}-shared`, true)).toMatch(/“Neighbour” works there too\. Everything changed there was added, whichever chat did it\./)
    expect(existsSync(join(h.proj, '.worktrees', `${tag}-shared`, 'a.txt'))).toBe(true)
    expect(await merge(`${tag}-alone`, false)).not.toMatch(/stays,|whichever/)
  })
})
