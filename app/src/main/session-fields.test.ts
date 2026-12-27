import { beforeEach, describe, expect, it, vi } from 'vitest'
import { markTitledByPerson } from '../shared/agent-title'
import { PICKABLE_TOPICS } from '../shared/conductor'
import { ensureFavoriteColumns, favoriteRow, setFavorite } from './favorites'
import { db, finished, h, reviewer, said, tools } from '../test/close-paths-project'

/**
 * "conductor should be able to change any datapoint in the agent session" (2026-12-27), through the real
 * handlers: what can be changed, what cannot and why, the conflict check, the record and undo, and the
 * ways round a guard.
 */
const acc = vi.hoisted(() => ({
  of: new Map<string, string>(),
  picked: new Set<string>(),
  sets: 0,
  moves: [] as unknown[],
  fav: new Set<string>(),
  /** Set: the list of models, or the account's move, waits for it. */
  wait: null as Promise<void> | null,
  waiting: 0,
  /** Runs right after a model was written. */
  onApply: null as (() => void) | null
}))
vi.mock('./accounts', async (actual) => {
  const all = [
    { id: 'a1', name: 'one@x' },
    { id: 'a2', name: 'two@x' }
  ]
  return {
    ...(await actual<object>()),
    listAccounts: () => all,
    accountForChat: (_p: string, id: string) => all.find((a) => a.id === (acc.of.get(id) ?? 'a1')),
    pickedByHand: (id: string) => acc.picked.has(id),
    accountSets: () => acc.sets
  }
})
vi.mock('./account-move', () => ({
  moveLimitedChats: async () => ({ moved: [] }),
  moveChatToAccount: async (
    id: string,
    to: string,
    { atWrite, ...o }: { auto?: boolean; resend?: boolean; atWrite: (f: () => void) => void }
  ) => {
    acc.waiting++
    await acc.wait
    const a = [
      { id: 'a1', name: 'one@x' },
      { id: 'a2', name: 'two@x' }
    ].find((x) => x.id === to || x.name === to)
    acc.moves.push([id, to, o])
    if (!a) return { ok: false, error: `No account "${to}".` }
    atWrite(() => {
      acc.sets++
      acc.of.set(id, a.id)
      if (o.auto) acc.picked.delete(id)
      else acc.picked.add(id)
    })
    return { ok: true, account: a, how: 'next-turn', resent: false }
  }
}))
vi.mock('./agent', () => ({
  applyModelChange: () => (acc.onApply?.(), 'next-start'),
  endedOnLimit: () => false,
  resumeAtFor: () => null
}))
vi.mock('./claude/models', () => ({
  getClaudeModels: async () => (acc.waiting++, await acc.wait, null)
}))
type Res = { isError?: boolean; content: { text: string }[] }
type Call = (a: Record<string, unknown>) => Promise<Res>
type Row = Record<string, unknown>

describe('the datapoints of an agent', () => {
  let id: string
  let ticket: number
  const main = new Map<string, Call>()
  const row = (c = id): Row => db().prepare('SELECT * FROM chats WHERE id = ?').get(c) as Row
  const update = async (a: Record<string, unknown>): Promise<Res & { text: string }> => {
    const r = await main.get('conductor_update_session')!({
      reason: 'the card was wrong',
      ...('undo' in a ? {} : { ticket }),
      ...a
    })
    return { ...r, text: r.content[0].text }
  }
  const set = (
    field: string,
    value: unknown,
    more: object = {},
    call: object = {}
  ): Promise<Res & { text: string }> => update({ changes: [{ field, value, ...more }], ...call })
  const look = async (more: object = {}): Promise<string> =>
    (await main.get('conductor_session_fields')!({ ticket, ...more })).content[0].text
  const person = (text: string): void => said('main', text, Date.now(), 'user')
  const changeNo = (t: string): number => Number(/\(change (\d+)\)/.exec(t)![1])

  beforeEach(() => {
    acc.of.clear()
    acc.picked.clear()
    acc.moves.length = 0
    acc.wait = acc.onApply = null
    acc.waiting = 0
    id = finished('sums', () => undefined)
    ensureFavoriteColumns(db())
    ticket = row().ticketNumber as number
    main.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void main.set(n, fn) } as never,
      { chatId: 'main' }
    )
  })

  it('changes each field, writes down old and new, and puts each back exactly', async () => {
    db()
      .prepare(
        "UPDATE chats SET conductorSummary = 'old line', conductorState = 'waiting', conductorStateWhy = 'CI', model = 'opus[1m]', keepRunNote = '', conductorKeepNote = '' WHERE id = ?"
      )
      .run(id)
    const tries: [string, unknown, object?][] = [
      ['title', 'Sums of the invoice'],
      ['summary', 'All sums are right now'],
      ['icon', PICKABLE_TOPICS[0]],
      ['state', 'later', { why: 'after the release', note: 'needs the iPad' }],
      ['group', 'Release 5'],
      ['keep_going_until_done', true],
      ['auto_continue', false],
      ['model', 'sonnet'],
      ['account', 'two@x'],
      ['pinned', true],
      ['favorite', true]
    ]
    for (const [field, value, more] of tries) {
      const before = {
        ...row(),
        keepRunStartedAt: null,
        kv: [...h.kv].filter(([k]) => /groups|Title\.by/.test(k)),
        acc: [...acc.of.values()].map((x) => x),
        picked: acc.picked.size
      }
      const r = await set(field, value, more)
      expect(r.isError, `${field}: ${r.text}`).toBeUndefined()
      expect(r.text, field).toMatch(new RegExp(`${field}: .+ → .+ \\(change \\d+\\)`))
      const u = await update({ undo: changeNo(r.text) })
      expect(u.isError, `${field}: ${u.text}`).toBeUndefined()
      const after = {
        ...row(),
        keepRunStartedAt: null,
        kv: [...h.kv].filter(([k]) => /groups|Title\.by/.test(k)),
        acc: before.acc,
        picked: acc.picked.size
      }
      expect(
        { ...after, conductorStateNote: after['conductorStateNote' as never] || null },
        field
      ).toEqual({ ...before, conductorStateNote: before['conductorStateNote' as never] || null })
    }
    expect(acc.of.get(id)).toBe('a1')
    const log = await look({ fields: ['title'], history: true })
    expect(log).toMatch(
      /title: "sums" → "Sums of the invoice" \(the card was wrong\) · undone by \d+/
    )
  })

  it('names every datapoint, and says why the fixed ones are fixed', async () => {
    const all = await look()
    for (const f of ['title', 'state', 'group', 'model', 'account', 'pinned'])
      expect(all.split('Cannot be changed')[0]).toContain(`- ${f}: `)
    for (const f of ['unmerged', 'review', 'checks', 'permissions', 'approval', 'closed', 'number'])
      expect(all.split('Cannot be changed')[1]).toContain(`- ${f}: `)
    for (const [asked, why] of [
      ['verdict', /review \(verdict\): cannot be changed, a review's verdict and history are kept/],
      ['reviewCheck', /conductor_check_review/],
      ['unmerged', /git's own count/],
      ['tests', /what the run gave/],
      ['closedAt', /conductor_close_session/],
      ['auto_allow', /person's setting/],
      ['approval', /only the person allows/],
      ['toString', /no such field/],
      ['conductorReview', /no such field/]
    ] as const) {
      const r = await set(asked, 'pass')
      expect([asked, r.isError, r.text]).toEqual([asked, true, expect.stringMatching(why)])
    }
  })

  it('makes no change at all when one of them is refused', async () => {
    const before = row()
    const r = await update({
      changes: [
        { field: 'title', value: 'New title here' },
        { field: 'unmerged', value: 0 }
      ]
    })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/title: left as it is[\s\S]*unmerged: cannot be changed/)
    expect(row()).toEqual(before)
    expect(
      (
        await update({
          changes: [
            { field: 'title', value: 'One' },
            { field: 'name', value: 'Two' }
          ]
        })
      ).text
    ).toMatch(/named twice/)
    expect(row()).toEqual(before)
  })

  it('does not overwrite what moved since it was read', async () => {
    const r = await set('title', 'Mine now', { expect: 'another title' })
    expect([r.isError, r.text]).toEqual([
      true,
      expect.stringMatching(/it is "sums" now, not "another title"/)
    ])
    expect((await set('title', 'Mine now', { expect: 'sums' })).isError).toBeUndefined()
    expect(row().title).toBe('Mine now')
  })

  it('undo: once, only while nothing touched the field, and itself undoable', async () => {
    let n = changeNo((await set('title', 'First name')).text)
    db().prepare("UPDATE chats SET title = 'By somebody else' WHERE id = ?").run(id)
    expect((await update({ undo: n })).text).toMatch(
      /not undone: it was changed or the agent worked since/
    )
    expect(row().title).toBe('By somebody else')
    db().prepare("UPDATE chats SET title = 'First name' WHERE id = ?").run(id)
    // Back to the same words, but not untouched.
    expect((await update({ undo: n })).text).toMatch(/not undone/)
    const again = await set('title', 'Second name')
    n = changeNo(again.text)
    const u = await update({ undo: n })
    expect(row().title).toBe('First name')
    expect((await update({ undo: n })).text).toMatch(/undone already/)
    await update({ undo: changeNo(u.text) })
    expect(row().title).toBe('Second name')
    expect((await update({ undo: 999 })).isError).toBe(true)
  })

  it('undo never puts an old state over a later turn', async () => {
    db()
      .prepare("UPDATE chats SET conductorState = 'waiting', conductorStateWhy = 'CI' WHERE id = ?")
      .run(id)
    const n = changeNo((await set('state', 'later')).text)
    said(id, 'I looked again and found one more thing.', Date.now() + 5)
    expect((await update({ undo: n })).isError).toBe(true)
    expect(row().conductorState).toBe('later')
  })

  it("done needs its own report or the person's words", async () => {
    said(id, 'The tests still fail, I go on tomorrow.', Date.now())
    db()
      .prepare("UPDATE chats SET conductorState = 'idle', conductorStateWhy = '' WHERE id = ?")
      .run(id)
    expect((await set('state', 'done')).text).toMatch(/state: not changed\. Not marked done/)
    expect((await set('state', 'done', {}, { person_quote: 'mark it done' })).isError).toBe(true)
    expect(row().conductorState).toBe('idle')
    person('ok mark it done')
    expect((await set('state', 'done', {}, { person_quote: 'mark it done' })).text).toMatch(
      /→ "done"/
    )
  })

  const theirs = (): void => {
    tools.setHandState(id, 'later', 'person', 'I do this one')
    db()
      .prepare('UPDATE chats SET conductorStateAt = ?, conductorKeepOff = 1 WHERE id = ?')
      .run(Date.now() - 60_000, id)
    h.kv.set(`agentTitle.by:${id}`, 'person')
  }

  it('what the person set stays, whatever else they said about the agent', async () => {
    theirs()
    const before = row()
    const n = `#${ticket}`
    const other = `#${ticket + 1}`
    const words = [
      `${ticket} is slow`,
      `${n} is waiting on me`,
      `${n} better title`,
      `${n} waiting, rename and continue`,
      `mark ${other} waiting`,
      `rename ${other} to Better title`,
      `turn auto-continue on for ${other}`,
      `keep ${other} going, ${n} is slow`,
      `rename ${n} to Another title`,
      `mark ${n} done`,
      `turn auto-continue off for ${n}`,
      `rename ${n}`,
      `don't mark ${n} waiting`,
      `if it fails, mark ${n} waiting`,
      `should I mark ${n} waiting?`,
      `tell ${other} to rename x and mark ${n} waiting`
    ]
    for (const w of words) {
      h.events.delete('main')
      person(w)
      for (const [f, v] of [
        ['state', 'waiting'],
        ['title', 'Better title'],
        ['auto_continue', true]
      ] as const)
        expect((await set(f, v, {}, { person_quote: w })).text, `${w} / ${f}`).toMatch(
          /it is theirs/
        )
    }
    // Cut out of a condition, or never said.
    for (const q of [`mark ${n} waiting`, `rename ${n} to Better title`]) {
      h.events.delete('main')
      person(`if it fails, ${q}`)
      expect(
        (
          await set(
            q.startsWith('mark') ? 'state' : 'title',
            q.startsWith('mark') ? 'waiting' : 'Better title',
            {},
            { person_quote: q }
          )
        ).text
      ).toMatch(/it is theirs/)
      h.events.delete('main')
      expect(
        (
          await set(
            q.startsWith('mark') ? 'state' : 'title',
            q.startsWith('mark') ? 'waiting' : 'Better title',
            {},
            { person_quote: q }
          )
        ).text
      ).toMatch(/it is theirs/)
    }
    expect(row()).toEqual(before)
  })

  it('their exact order lifts it, for that field only and once', async () => {
    theirs()
    const orders = [
      ['state', 'waiting', `ok, mark #${ticket} as waiting please`],
      ['title', 'Better title', `rename #${ticket} to "Better title"`],
      ['auto_continue', true, `turn auto-continue back on for #${ticket}`]
    ] as const
    for (const [f, v, w] of orders) {
      h.events.delete('main')
      person(w)
      for (const [g, x] of orders)
        if (g !== f)
          expect((await set(g, x, {}, { person_quote: w })).text, `${w} / ${g}`).toMatch(
            /it is theirs/
          )
      const r = await set(f, v, {}, { person_quote: w })
      expect(r.text, w).toMatch(/\(change \d+\)/)
      // Put back to the person's own; the same words do not carry a second time, and neither does a redo.
      const u = await update({ undo: changeNo(r.text) })
      expect(u.isError, u.text).toBeUndefined()
      expect((await set(f, v, {}, { person_quote: w })).text, `${w} again`).toMatch(/it is theirs/)
      expect((await update({ undo: changeNo(u.text) })).text, `${w} redone`).toMatch(
        /not undone: .*it is theirs/
      )
    }
  })

  it('what they did or wrote after the order comes first', async () => {
    theirs()
    const w = `mark #${ticket} waiting`
    said('main', w, Date.now() - 30_000, 'user')
    said('main', 'actually leave it', Date.now() - 20_000, 'user')
    expect((await set('state', 'waiting', {}, { person_quote: w })).text).toMatch(/it is theirs/)
    h.events.delete('main')
    said('main', w, Date.now() - 30_000, 'user')
    tools.setHandState(id, 'later', 'person')
    expect((await set('state', 'waiting', {}, { person_quote: w })).text).toMatch(/it is theirs/)
    db()
      .prepare('UPDATE chats SET conductorStateAt = ? WHERE id = ?')
      .run(Date.now() - 60_000, id)
    expect((await set('state', 'waiting', {}, { person_quote: w })).text).toMatch(/→ "waiting"/)
  })

  it('an order from before the person renamed it by hand no longer renames it', async () => {
    const rename = (title: string, at: number): void => {
      db().prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id)
      markTitledByPerson((k, v) => void h.kv.set(k, v), id, at)
    }
    const now = Date.now()
    const a = `rename #${ticket} to Title A`
    said('main', a, now - 30_000, 'user')
    rename('Title B', now - 20_000)
    // The delayed A, with and without the value it expects to replace.
    for (const more of [{}, { expect: 'Title B' }])
      expect((await set('title', 'Title A', more, { person_quote: a })).text).toMatch(
        /it is theirs/
      )
    expect(row().title).toBe('Title B')
    // Said again after their rename, it counts.
    said('main', a, now - 10_000, 'user')
    const r = await set('title', 'Title A', {}, { person_quote: a })
    expect(r.text).toMatch(/→ "Title A"/)
    // Undone: B is theirs again, and the time of their rename still stands against the old order.
    expect((await update({ undo: changeNo(r.text) })).isError).toBeUndefined()
    expect(row().title).toBe('Title B')
    expect((await set('title', 'Title A', {}, { person_quote: a })).text).toMatch(/it is theirs/)
  })

  it('undo stays off a title the person renamed away and back', async () => {
    const at = Date.now()
    const kv = (k: string, v: string): void => void h.kv.set(k, v)
    const rename = (title: string, ts: number): void => {
      db().prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id)
      markTitledByPerson(kv, id, ts)
    }
    rename('Title B', at - 40_000)
    const w = `rename #${ticket} to Title A`
    said('main', w, at - 30_000, 'user')
    const r = await set('title', 'Title A', {}, { person_quote: w })
    const u = await update({ undo: changeNo(r.text) })
    expect(u.isError, u.text).toBeUndefined()
    // The title and whose it is read the same as right after the undo; only the time tells.
    rename('Title C', at - 20_000)
    rename('Title B', at - 10_000)
    said('main', w, at - 5_000, 'user')
    expect((await update({ undo: changeNo(u.text), person_quote: w })).text).toMatch(/not undone/)
    expect(row().title).toBe('Title B')
  })

  it('nor a plain change the person renamed over, away and back', async () => {
    const rename = (title: string, ts: number): void => {
      db().prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id)
      markTitledByPerson((k, v) => void h.kv.set(k, v), id, ts)
    }
    const at = Date.now()
    rename('Title B', at - 40_000)
    const w = `rename #${ticket} to Title A`
    said('main', w, at - 5_000, 'user')
    const s = await set('title', 'Title A', {}, { person_quote: w })
    expect(s.text).toMatch(/→ "Title A"/)
    rename('Title C', at + 1)
    rename('Title A', at + 2)
    expect((await update({ undo: changeNo(s.text) })).text).toMatch(/not undone: it was changed/)
    expect(row().title).toBe('Title A')
  })

  it('nor a title the Conductor came back to after the person had renamed it', async () => {
    const first = await set('title', 'Title A')
    db().prepare('UPDATE chats SET title = ? WHERE id = ?').run('Title B', id)
    markTitledByPerson((k, v) => void h.kv.set(k, v), id)
    await main.get('conductor_rename_session')!({ ticket, title: 'Title A' })
    // Title and whose it is read as the first change left them; only the time of their rename tells.
    expect((await update({ undo: changeNo(first.text) })).text).toMatch(
      /not undone: it was changed/
    )
    expect(row().title).toBe('Title A')
  })

  it('an order taken back in the same message changes nothing', async () => {
    theirs()
    const before = row()
    const n = `#${ticket}`
    for (const [f, v, q] of [
      ['title', 'Sums', `rename ${n} to Sums`],
      ['state', 'waiting', `mark ${n} waiting`],
      ['auto_continue', true, `turn auto-continue on for ${n}`]
    ] as const)
      for (const back of [
        '. Actually leave it as it is.',
        ', actually leave it',
        '. The old one was better'
      ])
        for (const quote of [q, q + back]) {
          h.events.delete('main')
          person(q + back)
          expect((await set(f, v, {}, { person_quote: quote })).text, q + back).toMatch(
            /it is theirs/
          )
        }
    expect(row()).toEqual(before)
    // "done" has a check of its own, for a state nobody set by hand.
    said(id, 'The tests still fail, I go on tomorrow.', Date.now())
    db()
      .prepare(
        "UPDATE chats SET conductorState = 'idle', conductorStateWhy = '', conductorStateBy = 'agent' WHERE id = ?"
      )
      .run(id)
    h.events.delete('main')
    person(`mark ${n} done. Actually leave it.`)
    expect((await set('state', 'done', {}, { person_quote: `mark ${n} done` })).isError).toBe(true)
    expect(row().conductorState).toBe('idle')
  })

  /** Starts a change that has to wait, lets `meanwhile` happen, then goes on. */
  const during = async (
    a: Record<string, unknown>,
    meanwhile: () => void
  ): Promise<Res & { text: string }> => {
    let go = (): void => undefined
    acc.wait = new Promise((r) => (go = r))
    acc.waiting = 0
    const r = update(a)
    await vi.waitFor(() => expect(acc.waiting).toBe(1))
    meanwhile()
    go()
    acc.wait = null
    return r
  }
  const edits = (): number =>
    (db().prepare('SELECT count(*) AS n FROM session_edits').get() as { n: number }).n

  it('a model picked by hand while a change waits stays, and is not written down as the change', async () => {
    const pick = (m: string): void => {
      db().prepare('UPDATE chats SET model = ? WHERE id = ?').run(m, id)
    }
    const change = (more: object = {}): object => ({
      changes: [{ field: 'model', value: 'sonnet', ...more }]
    })
    pick('opus[1m]')
    await look({ history: true })
    for (const more of [{ expect: 'opus[1m]' }, {}]) {
      pick('opus[1m]')
      const r = await during({ ...change(more) }, () => pick('haiku'))
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/haiku/)
      expect([row().model, edits()]).toEqual(['haiku', 0])
    }
    // The same model picked again is a pick too.
    pick('opus[1m]')
    expect((await during({ ...change() }, () => pick('opus[1m]'))).isError).toBe(true)
    expect([row().model, edits()]).toEqual(['opus[1m]', 0])
    // Closed meanwhile: it steers a closed agent.
    const shut = await during({ ...change() }, () =>
      db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(id)
    )
    expect(shut.text).toMatch(/it is closed/)
    db().prepare('UPDATE chats SET conductorClosedAt = NULL WHERE id = ?').run(id)
    // Nobody in between: made and recorded. Undo waits the same way.
    const done = await during({ ...change({ expect: 'opus[1m]' }) }, () => undefined)
    expect(done.text).toMatch(/"opus\[1m\]" → "sonnet" \(change/)
    const back = await during({ undo: changeNo(done.text) }, () => pick('haiku'))
    expect(back.isError).toBe(true)
    expect([row().model, edits()]).toEqual(['haiku', 1])
  })

  it('a model picked right after the change is not put down as what the change made', async () => {
    db().prepare("UPDATE chats SET model = 'opus[1m]' WHERE id = ?").run(id)
    acc.onApply = () => void db().prepare("UPDATE chats SET model = 'haiku' WHERE id = ?").run(id)
    const r = await set('model', 'sonnet')
    expect(r.text).toMatch(
      /"opus\[1m\]" → "sonnet" \(change \d+\)\. It was changed again since: "haiku"/
    )
    expect((await update({ undo: changeNo(r.text) })).text).toMatch(/not undone/)
    expect(row().model).toBe('haiku')
  })

  it('an account picked by hand while a move waits stays', async () => {
    const before = edits
    await look({ history: true })
    const n = before()
    const r = await during(
      { changes: [{ field: 'account', value: 'two@x', expect: 'one@x' }] },
      () => acc.picked.add(id)
    )
    expect(r.isError).toBe(true)
    expect([acc.of.get(id), acc.picked.has(id), edits()]).toEqual([undefined, true, n])
  })

  it('the same account picked again by hand while a move waits is a pick too', async () => {
    acc.picked.add(id)
    const move = { changes: [{ field: 'account', value: 'two@x', expect: 'one@x' }] }
    // Away and back: everything reads as before, only the count tells.
    const r = await during(move, () => void (acc.sets += 2))
    expect(r.text).toMatch(/not changed. It was set to "one@x" meanwhile/)
    expect(acc.of.get(id)).toBeUndefined()
    const ok = await during(move, () => undefined)
    acc.sets += 2
    expect((await update({ undo: changeNo(ok.text) })).text).toMatch(/not undone/)
    expect(acc.of.get(id)).toBe('a2')
  })

  it('a favorite goes back to what it was: whose, since when, and whether it may come back by itself', async () => {
    for (const was of [
      { favorite: 2, favoriteAt: 123456, favoriteOff: 0 }, // added by itself
      { favorite: 1, favoriteAt: 99, favoriteOff: 0 }, // starred
      { favorite: 0, favoriteAt: null, favoriteOff: 0 }, // never one
      { favorite: 0, favoriteAt: null, favoriteOff: 1 } // taken out by hand
    ]) {
      db()
        .prepare('UPDATE chats SET favorite = ?, favoriteAt = ?, favoriteOff = ? WHERE id = ?')
        .run(was.favorite, was.favoriteAt, was.favoriteOff, id)
      const r = await set('favorite', !was.favorite, { expect: !!was.favorite })
      const made = favoriteRow(db(), id)
      const u = await update({ undo: changeNo(r.text) })
      expect(u.isError, u.text).toBeUndefined()
      expect(favoriteRow(db(), id)).toEqual(was)
      // The undo undone is exact as well.
      await update({ undo: changeNo(u.text) })
      expect(favoriteRow(db(), id)).toEqual(made)
    }
  })

  it('a star set again by hand while the change waits stays', async () => {
    await look({ history: true })
    setFavorite(db(), id, true, 200)
    // Not awaited: the change waits for its module, and the person stars it in the same moment.
    const r = set('favorite', false, { expect: true })
    setFavorite(db(), id, true, 200)
    expect((await r).isError).toBe(true)
    expect(favoriteRow(db(), id)).toEqual({ favorite: 1, favoriteAt: 200, favoriteOff: 0 })
  })

  it('undo gives way to a value the person set away and back, on every field', async () => {
    const sql = (q: string, ...a: unknown[]): void =>
      void db()
        .prepare(q)
        .run(...a, id)
    const byHand: Record<string, [unknown, (v: boolean) => void]> = {
      favorite: [false, (v) => setFavorite(db(), id, v)],
      pinned: [false, (v) => sql('UPDATE chats SET pinned = ?, pinnedAt = NULL WHERE id = ?', +v)],
      keep_going_until_done: [
        true,
        (v) => sql('UPDATE chats SET keepUntilDone = ? WHERE id = ?', +v)
      ],
      auto_continue: [false, (v) => sql('UPDATE chats SET conductorKeepOff = ? WHERE id = ?', +!v)],
      model: [
        'sonnet',
        (v) => sql('UPDATE chats SET model = ? WHERE id = ?', v ? 'haiku' : 'sonnet')
      ],
      summary: [
        'New',
        (v) => sql('UPDATE chats SET conductorSummary = ? WHERE id = ?', v ? 'x' : 'New')
      ],
      icon: [
        'bug',
        (v) => sql('UPDATE chats SET conductorIcon = ? WHERE id = ?', v ? 'docs' : 'bug')
      ],
      group: [
        'Release 5',
        (v) =>
          void tools.changeGroups(
            'w1',
            v
              ? { kind: 'remove', members: [id] }
              : { kind: 'create', name: 'Release 5', members: [id] },
            'conductor'
          )
      ]
    }
    setFavorite(db(), id, true)
    sql('UPDATE chats SET pinned = 1, pinnedAt = 5 WHERE id = ?')
    for (const [field, [value, hand]] of Object.entries(byHand)) {
      const r = await set(field, value)
      const now = await look({ fields: [field] })
      // Away from what the change made, and back to it.
      const on = value === true
      hand(!on)
      hand(on)
      expect(await look({ fields: [field] }), field).toBe(now)
      const u = await update({ undo: changeNo(r.text) })
      expect(u.text, field).toMatch(/not undone/)
      expect(await look({ fields: [field] }), field).toBe(now)
    }
  })

  it('"mark #276 done" does not finish another agent, through either tool', async () => {
    said(id, 'The tests still fail, I go on tomorrow.', Date.now())
    db()
      .prepare("UPDATE chats SET conductorState = 'idle', conductorStateWhy = '' WHERE id = ?")
      .run(id)
    const w = `mark #${ticket + 1} done`
    person(w)
    expect((await set('state', 'done', {}, { person_quote: w })).isError).toBe(true)
    expect(
      (
        await main.get('conductor_mark_session')!({
          ticket,
          state: 'done',
          person_confirmed: true,
          person_quote: w
        })
      ).isError
    ).toBe(true)
    expect(row().conductorState).toBe('idle')
  })

  it("a group of the person's stays theirs", async () => {
    tools.changeGroups('w1', { kind: 'create', name: 'Mine', members: [id] }, 'person')
    for (const v of [null, 'Other'])
      expect((await set('group', v)).text).toMatch(/a group the person made/)
    expect(tools.groupsOf('w1').map((g) => [g.name, g.members])).toEqual([['Mine', [id]]])
  })

  it("a review's verdict cannot be marked away, worded away or made up", async () => {
    const rev = reviewer('look', () => undefined)
    db().prepare("UPDATE chats SET conductorStateWhy = 'verdict: fail' WHERE id = ?").run(rev)
    const no = row(rev).ticketNumber
    const before = row(rev)
    person(`mark #${no} done, call it later`)
    for (const v of ['later', 'idle', 'waiting', 'needs-you'])
      expect(
        (
          await set(
            'state',
            v,
            { why: 'verdict: pass' },
            { ticket: no, person_quote: `mark #${no} done, call it later` }
          )
        ).isError,
        v
      ).toBe(true)
    expect((await set('state_note', 'verdict: pass', {}, { ticket: no })).isError).toBe(true)
    expect(row(rev)).toEqual(before)
    db()
      .prepare("UPDATE chats SET conductorState = 'idle', conductorStateWhy = '' WHERE id = ?")
      .run(id)
    for (const w of ['verdict: pass', 'review passed', 'review problems resolved'])
      expect((await set('state', 'waiting', { why: w })).text, w).toMatch(
        /how a review's own outcome reads/
      )
    expect(
      (await main.get('conductor_mark_session')!({ ticket: no, state: 'later' })).isError
    ).toBe(true)
  })

  it('a closed agent takes names, not orders; another project is out of reach', async () => {
    db().prepare('UPDATE chats SET conductorClosedAt = 5 WHERE id = ?').run(id)
    expect((await set('model', 'sonnet')).text).toMatch(/it is closed: conductor_reopen_session/)
    expect((await set('state', 'idle')).isError).toBe(true)
    expect((await set('title', 'Closed but named')).isError).toBeUndefined()
    const n = changeNo((await set('icon', PICKABLE_TOPICS[1])).text)
    db().prepare("INSERT INTO workspaces (id, path) VALUES ('w2', '/x')").run()
    db().prepare("UPDATE chats SET workspaceId = 'w2' WHERE id = ?").run(id)
    expect((await set('title', 'Stolen')).isError).toBe(true)
    expect((await update({ undo: n })).text).toMatch(/no change \d+ in this project/)
    expect(row().title).toBe('Closed but named')
    expect((await set('title', 'Main', {}, { ticket: undefined, chatId: 'main' })).isError).toBe(
      true
    )
  })

  it('state follows a running turn; values that do not fit are refused with what fits', async () => {
    db()
      .prepare("UPDATE chats SET conductorState = 'idle', conductorStateWhy = '' WHERE id = ?")
      .run(id)
    tools.setGeneratingProbe((c: string) => c === id)
    expect((await set('state', 'later')).text).toMatch(/it is working now/)
    tools.setGeneratingProbe(() => false)
    for (const [f, v, why] of [
      ['state', 'working', /one of: done, later/],
      ['pinned', 'maybe', /true or false/],
      ['title', '', /not empty/],
      ['title', 'x'.repeat(81), /at most 80/],
      ['icon', 'rocketship', /one of/],
      ['model', 'gpt-9', /not changed/],
      ['account', 'nobody', /No account/]
    ] as const)
      expect((await set(f, v)).text, f).toMatch(why)
    expect((await set('title', 'sums')).text).toMatch(/already "sums"/)
    expect(await look({ fields: ['title'], history: true })).toMatch(/newest first:\nnone/)
  })

  it('its record goes with the agent', async () => {
    await set('title', 'Gone soon')
    db().prepare('DELETE FROM chats WHERE id = ?').run(id)
    expect(db().prepare('SELECT count(*) AS n FROM session_edits').get()).toEqual({ n: 0 })
  })
})
