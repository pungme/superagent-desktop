import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { writeFileSync } from 'node:fs'
import { tidyDue } from '../shared/tidy'

/**
 * How fast a Conductor's conversation fills (2026-12-31, "the conductor compacts too often"): made-up agents,
 * promises and messages of the shape measured on a real one (50 agents, 35 promises, 64 messages, 8 starts and
 * 14 compactions in 3 h 48 min), through the real `conductorTurnPrefix`. ROOM_OUT writes the numbers
 * (ROOM_TURNS=640 for ten such mornings).
 */
const h = vi.hoisted(() => ({ db: null as unknown, session: 'conv-1', lines: 0 }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./session-git', () => ({
  cachedGit: () => ({ branch: 'b', unmerged: 2, files: [] }),
  freshGit: async () => ({}),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./companion/log', () => ({ record: () => void h.lines++ }))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: () => ({ cwd: '/tmp/wt', title: 'x', claudeSessionId: h.session }),
  getChatProvider: () => 'claude',
  getWorkspace: () => ({ name: 'proj', path: '' }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: () => [],
  openCards: () => [],
  kvGet: () => null,
  kvSet: () => undefined,
  kvDel: () => undefined
}))

const tools = await import('./conductor-tools')
const { conductorTurnPrefix, compactingBegan, forgetSentState } = tools
const { enableConductor, remember, connectChat } = await import('./conductor-store')
const { promiseKey, formatPromise } = await import('../shared/conductor-promises')
/** The wiring of index.ts; before 2026-12-31 a start and a compaction that gave up were a plain forget. */
const now = tools as unknown as Partial<Record<'stateRead' | 'backToRead' | 'compactingGaveUp', (c: string, r?: string | null) => void>>
const started = (): void => (now.backToRead ? now.backToRead('main', h.session) : forgetSentState('main'))
const read = (): void => now.stateRead?.('main')
const gaveUp = (): void => now.compactingGaveUp?.('main')
/**
 * It writes its line through a dynamic import nobody waits for. One at a time: of several that load at once, vitest
 * gives only the first the stand-in and the others the real companion/log, which fails on the stand-in store.
 */
const afterCompact = async (...a: Parameters<typeof tools.afterCompact>): Promise<void> => {
  const before = h.lines
  expect(tools.afterCompact(...a)).toBe(true)
  await vi.waitFor(() => expect(h.lines).toBe(before + 1), { timeout: 20_000, interval: 5 })
}

const db = (): Database.Database => h.db as Database.Database
const LONG = 'the screens are looked at in light and dark, the tests for the files it changed are green, the branch is pushed and the person was told in one line what they get and where to look at it'
const promise = (n: number): void => {
  const what = `Tell the person when the ${['import', 'export', 'search', 'billing', 'calendar'][n % 5]} work number ${n} is finished and checked`
  remember(h.db as never, 'w1', promiseKey(what), 'promise', formatPromise({ what, waitingOn: `#${101 + (n % 50)} (its report and the review after it)`, doneWhen: `${LONG}, part ${n}` }))
}
const agent = (n: number, state: string, words: string): void =>
  void db().prepare('UPDATE chats SET conductorSummary = ?, conductorState = ?, conductorStateBy = ?, conductorStateNote = ?, updatedAt = ? WHERE id = ?')
    .run(words, state, 'conductor', state === 'later' ? 'After the next release, the person said so; nothing to do before that' : null, Date.now(), `a${n}`)

beforeEach(() => {
  h.db = new Database(':memory:')
  db().exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1);
  `)
  enableConductor(h.db as never, 'w1', { makeMain: () => 'main' })
  for (let n = 1; n <= 50; n++) {
    db().prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES (?, 'w1', ?, 1)").run(`a${n}`, `Made-up job number ${n} on the sample app`)
    connectChat(h.db as never, 'w1', `a${n}`)
    agent(n, n <= 8 ? 'later' : n <= 14 ? 'done' : 'waiting', `Part ${n} is written and pushed to its branch. ${'It still needs the review and a look at the screens with real data. '.repeat(3)}`)
  }
  for (let n = 1; n <= 35; n++) promise(n)
  for (let n = 1; n <= 40; n++) remember(h.db as never, 'w1', `note ${n} about the sample app`, n % 4 ? 'fact' : 'decision', `The sample app keeps its part ${n} in its own file and nobody changes that without asking the person first`)
  forgetSentState('main')
})

const isWhole = (t: string): boolean => t.startsWith('[Conductor state, as of this message]')

describe('a Conductor keeps its room', () => {
  it('a new process of the same conversation gets what changed, another conversation everything', () => {
    expect(isWhole(conductorTurnPrefix('main', 'hello'))).toBe(true)
    read()
    promise(90)
    started()
    const b = conductorTurnPrefix('main', 'go on')
    expect(isWhole(b)).toBe(false)
    expect(b).toContain('work number 90')
    now.backToRead!('main', null)
    expect(isWhole(conductorTurnPrefix('main', 'go on'))).toBe(true)
    read()
    now.backToRead!('main', 'conv-2')
    expect(isWhole(conductorTurnPrefix('main', 'go on'))).toBe(true)
  })
  it('what was never read is said again', () => {
    conductorTurnPrefix('main', 'hello')
    started()
    expect(isWhole(conductorTurnPrefix('main', 'hello'))).toBe(true)
    read()
    promise(90)
    agent(20, 'waiting', 'Wants the key for the sample shop')
    expect(conductorTurnPrefix('main', 'one')).toContain('work number 90')
    now.backToRead!('main') // taken back unread, the same process
    const again = conductorTurnPrefix('main', 'one')
    expect(isWhole(again)).toBe(false)
    expect(again).toContain('work number 90')
    expect(again).toContain('Wants the key for the sample shop')
  })
  it('after a compaction everything once, also when a message was sent meanwhile', async () => {
    conductorTurnPrefix('main', 'hello')
    read()
    compactingBegan('main')
    expect(isWhole(conductorTurnPrefix('main', 'meanwhile'))).toBe(true)
    await afterCompact('main', 200_000, 18_000)
    expect(isWhole(conductorTurnPrefix('main', 'next'))).toBe(false)
    read()
    compactingBegan('main')
    await afterCompact('main', 200_000, 18_000)
    started()
    expect(isWhole(conductorTurnPrefix('main', 'next'))).toBe(true)
  })
  it('one that gives way leaves what was told; compacted after all, the next block is whole', async () => {
    conductorTurnPrefix('main', 'hello')
    read()
    compactingBegan('main')
    gaveUp()
    expect(isWhole(conductorTurnPrefix('main', 'I write'))).toBe(false)
    await afterCompact('main', 200_000, 18_000)
    expect(isWhole(conductorTurnPrefix('main', 'next'))).toBe(true)
  })
  it('a process that dies while it compacts: nobody knows, so everything', () => {
    conductorTurnPrefix('main', 'hello')
    read()
    compactingBegan('main')
    started()
    expect(isWhole(conductorTurnPrefix('main', 'next'))).toBe(true)
  })
  it('a whole block names every agent and promise, cuts only a long "done when", and not for who is named', () => {
    const b = conductorTurnPrefix('main', 'and #103?')
    for (let n = 101; n <= 150; n++) expect(b).toContain(`- #${n} · `)
    for (let n = 1; n <= 35; n++) expect(b).toContain(`work number ${n} is finished and checked (waiting on: #${101 + (n % 50)}`)
    expect(b).toContain(`${LONG}, part 2;`)
    expect(b).not.toContain(`${LONG}, part 3;`)
    expect(b).toContain('conductor_recall with its words has the rest')
  })

  it('"status?" has every waiting agent in full; any other whole block says where the rest of a cut one is', async () => {
    const END = 'the person must renew the certificate by Friday'
    const REST = 'conductor_list_sessions has the rest'
    agent(20, 'waiting', `The part is pushed. ${'It waits for the review of the other part. '.repeat(4)}${END}`)
    const first = conductorTurnPrefix('main', 'hello')
    expect(first).toContain(END)
    expect(first).not.toContain(REST)
    read()
    expect(conductorTurnPrefix('main', 'status?')).toContain(END)
    read()
    compactingBegan('main')
    await afterCompact('main', 200_000, 18_000)
    const whole = conductorTurnPrefix('main', 'go on')
    expect(isWhole(whole)).toBe(true)
    expect(whole).toContain('- #120 · ')
    expect(whole).not.toContain(END)
    expect(whole).toContain(REST)
    compactingBegan('main')
    await afterCompact('main', 200_000, 18_000)
    expect(conductorTurnPrefix('main', 'status?')).toContain(END)
  })
  it('the same made-up morning: how often it is compacted', async () => {
    // Per 1,000 characters of a block: 38 KB were about 17k tokens (interrupts.md).
    const tokens = (chars: number): number => chars / 2.24
    const FIXED = 60_000 // the system prompt, tools and project notes: what 97k after a compaction leaves
    const SUMMARY = 18_000
    const AUTO = 212_000 // the CLI's own
    let seed = 7
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647), seed / 2147483647)
    const MIN = 60_000
    const got = { compactions: 0, tidy: 0, auto: 0, gaveWay: 0, whole: 0, blockChars: 0, wholeChars: 0, firstWhole: 0 }
    let held = FIXED + SUMMARY
    let t = 0
    let personAt = 0
    let triedAt: number | undefined
    const block = (m: string): number => {
      const b = conductorTurnPrefix('main', m)
      got.blockChars += b.length
      if (isWhole(b)) {
        got.whole++
        got.wholeChars += b.length
        got.firstWhole ||= b.length
      }
      return tokens(b.length)
    }
    const compacted = async (): Promise<void> => {
      await afterCompact('main', held, SUMMARY)
      held = FIXED + SUMMARY
      got.compactions++
    }
    // One such morning; ten for the numbers, so that one compaction more or less is not the result.
    for (let i = 0; i < Number(process.env.ROOM_TURNS ?? 64); i++) {
      const gap = (rnd() < 0.6 ? 0.2 + rnd() : 2 + rnd() * 5) * MIN
      const person = rnd() < 0.4
      const work = Number(process.env.ROOM_WORK ?? 15_000) * (0.4 + rnd() * 1.2)
      // The quiet since the last turn: Superagent's own compaction, every five seconds a look.
      const end = t
      for (let at = end + 5000; at < end + gap; at += 5000) {
        if (!tidyDue({ tokens: held, window: 1_000_000, now: at, turnEndAt: end, personAt, newsAt: end - MIN, triedAt, failed: 0 })) continue
        triedAt = at
        compactingBegan('main')
        // A message within its 100 seconds ends it; else it makes room.
        if (end + gap - at < 100_000) {
          gaveUp()
          got.gaveWay++
        } else {
          await compacted()
          got.tidy++
        }
        break
      }
      t = end + gap
      // Out of sight it sleeps after a while: 8 starts for 64 messages.
      if (i % 8 === 7) started()
      const n = 15 + Math.floor(rnd() * 34)
      agent(n, 'waiting', `Report ${i}: the part is pushed. ${'One thing is open and it goes on with it. '.repeat(3)}`)
      if (i % 3 === 0) promise(200 + i)
      if (i % 3 === 2) db().prepare("DELETE FROM conductor_memory WHERE kind = 'promise' AND text LIKE ?").run(`%work number ${200 + i - 2} is%`)
      const m = person ? (rnd() < 0.15 ? 'status?' : 'please make the header smaller') : `[Superagent] Finished: #${100 + n}`
      if (person) personAt = t
      held += block(m) + 1000
      // The turn: its steps, and the CLI's own compaction in the middle of it.
      for (let s = 0; s < 4; s++) {
        held += work / 4
        if (held < AUTO) continue
        compactingBegan('main')
        await compacted()
        got.auto++
      }
      read()
      t += (0.5 + rnd() * 2) * MIN
    }
    const line = { ...got, hours: +(t / 3_600_000).toFixed(1), minutesBetween: +(t / MIN / got.compactions).toFixed(1) }
    if (process.env.ROOM_OUT) writeFileSync(process.env.ROOM_OUT, JSON.stringify(line))
    // The first one, and one after each compaction. Before the fix: 26 for 14.
    expect(got.whole).toBeLessThanOrEqual(got.compactions + 1)
  })
})
