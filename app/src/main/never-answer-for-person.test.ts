import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import fx from '../shared/fixtures/self-answer-124-2026-12-01.json'
import { createKeeper } from './conductor-keepgoing'
import { createStallWatcher, type LiveFacts } from './conductor-stall'
import { connectChat, enableConductor } from './conductor-store'
import { nudgeBlocked, setPersonWaitDeps, waitsOnPerson, answeredItself } from './person-wait'
import {
  awaitsPerson,
  NO_SELF_ANSWER,
  NO_SELF_ANSWER_RULE,
  selfAnswer,
  type TailRow
} from '../shared/awaits-person'
import { decide, freshRun, judgeIdle } from '../shared/conductor-keepgoing'
import { stallMessage } from '../shared/conductor-stall'
import { restartMessage, restartVerdict } from '../shared/restart-resume'
import { resumeMessage } from '../shared/conductor-watch'
import { LIMIT_CARRY_ON } from '../shared/account-limits'
import { CARRY_ON_NUDGE } from '../renderer/src/lib/auto-restart'
import { agentStatus, ASK_RULE } from '../shared/conductor-state'

/**
 * 2026-12-01 14:08: #124 asked "NEEDS YOU: OK to switch the Mac's Wi-Fi to DHCP?" with an ask
 * block; 2.6 s later the keep-going keeper told it "Answer that yourself: pick the most reasonable
 * option", and it picked "Yes, switch to DHCP" and changed the Mac's network settings. These tests
 * hold every automatic nudge back while the person owes an answer.
 */

type Ev = { seq: number; ts: number; kind: string; text?: string; source?: string; ok?: boolean }
const EVENTS = (fx as { events: Ev[] }).events
const ASK_REPLY = EVENTS.find((e) => e.seq === 17)!.text!
const NUDGE = EVENTS.find((e) => e.seq === 19)!
const PICKED = EVENTS.find((e) => e.seq === 21)!.text!

/** Every message Superagent sends an agent by itself, as each path words it. */
const keeperNudges = (): string[] => {
  const out: string[] = []
  for (const reply of [
    'Fixed the home page. Want me to continue with the other pages?',
    'Next I will update the settings page.',
    'Which of the two layouts reads better?'
  ]) {
    const v = judgeIdle(reply)
    const d = decide(freshRun(), v, { tools: 1, reply })
    if (d.act === 'nudge') out.push(d.text)
  }
  return out
}
const ALL_NUDGES = (): { path: string; text: string }[] => [
  ...keeperNudges().map((text) => ({ path: 'keep-going', text })),
  { path: 'stall resume', text: stallMessage('your last message says there is more to do') },
  { path: 'stall after a limit', text: stallMessage('', true) },
  { path: 'restart resume (agent)', text: restartMessage(true) },
  { path: 'restart resume (chat)', text: restartMessage(false) },
  { path: 'slot-free resume', text: resumeMessage(4.2) },
  { path: 'usage-limit carry-on', text: LIMIT_CARRY_ON },
  { path: 'window restart carry-on', text: CARRY_ON_NUDGE }
]

let rows: Record<string, TailRow[]>
let approval: Set<string>
beforeEach(() => {
  rows = { wk: [], main: [] }
  approval = new Set()
  setPersonWaitDeps({
    tail: (id) => rows[id] ?? [],
    openApproval: (id) => approval.has(id),
    conductorOf: (id) => (id === 'wk' ? { mainChatId: 'main', ticket: 124 } : null),
    isMain: (id) => id === 'main'
  })
})
afterEach(() => {
  setPersonWaitDeps(null)
  vi.useRealTimers()
})

describe('the shared "waiting on the person" check', () => {
  it("reads today's reply as waiting on the person (the ask block, not just its last words)", () => {
    expect(awaitsPerson({ rows: [{ kind: 'assistant', text: ASK_REPLY }] })).toBe(
      'an open ask block'
    )
    expect(judgeIdle(ASK_REPLY).kind).toBe('needs-person')
  })

  it('a NEEDS YOU line without choices is waiting too', () => {
    const r = 'The fix needs your call.\n\nNEEDS YOU: OK to delete the old build folder?'
    expect(awaitsPerson({ rows: [{ kind: 'assistant', text: r }] })).toBe('a NEEDS YOU line')
    expect(judgeIdle(r).kind).toBe('needs-person')
  })

  it("Superagent's own notices are not an answer; the person's message is", () => {
    const ask: TailRow = { kind: 'assistant', text: ASK_REPLY }
    const nudge: TailRow = { kind: 'user', text: NUDGE.text, source: 'superagent' }
    expect(awaitsPerson({ rows: [ask, nudge] })).toBe('an open ask block')
    expect(awaitsPerson({ rows: [ask, { kind: 'user', text: '[Superagent] heartbeat: …' }] })).toBe(
      'an open ask block'
    )
    expect(awaitsPerson({ rows: [ask, { kind: 'user', text: 'Yes, switch to DHCP' }] })).toBeNull()
  })

  it('a question relayed by the Conductor and unanswered holds the agent, even when its own reply is plain', () => {
    rows.wk = [{ kind: 'assistant', text: 'Can I switch the Wi-Fi to DHCP?' }]
    rows.main = [
      {
        kind: 'assistant',
        text: '#124 asks:\n\n```ask\n{"question": "#124 Screener: OK to switch to DHCP?", "agent": 124, "options": [{"label": "Yes"}, {"label": "No"}]}\n```'
      }
    ]
    expect(waitsOnPerson('wk')).toBe('a question relayed to the person')
    // The person answered in Main: no longer held.
    rows.main.push({ kind: 'user', text: 'No, keep it' })
    expect(waitsOnPerson('wk')).toBeNull()
  })
})

describe('an open ask means no nudge, on every nudge path', () => {
  it('the gate in sendToChat holds every automatic message to an agent with an open ask', () => {
    rows.wk = [{ kind: 'assistant', text: ASK_REPLY }]
    for (const n of ALL_NUDGES())
      expect(nudgeBlocked('wk', 'superagent'), n.path).toBe('an open ask block')
  })

  it("the person's own answer (no source) and notices to Main still go", () => {
    rows.wk = [{ kind: 'assistant', text: ASK_REPLY }]
    expect(nudgeBlocked('wk', undefined)).toBeNull()
    rows.main = [{ kind: 'assistant', text: ASK_REPLY }]
    expect(nudgeBlocked('main', 'superagent')).toBeNull()
  })

  it('the keeper sends nothing and tells Main instead', async () => {
    const r = keeperRun()
    r.turn(ASK_REPLY)
    await vi.advanceTimersByTimeAsync(3000)
    expect(r.sent).toEqual([])
    expect(r.toldMain.join('\n')).toMatch(/Needs you/)
  })

  it('the keeper holds back even when the reply it saw looks like a question it could answer', async () => {
    // The store says otherwise (its question was relayed and is unanswered).
    const r = keeperRun({ waitsOnPerson: () => 'a question relayed to the person' })
    r.turn('Which of the two layouts reads better?')
    await vi.advanceTimersByTimeAsync(3000)
    expect(r.sent).toEqual([])
  })

  it('the stall watcher sends nothing', async () => {
    vi.useFakeTimers()
    rows.wk = [{ kind: 'assistant', text: ASK_REPLY }]
    const s = stallRun()
    s.turn(ASK_REPLY)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(s.sent).toEqual([])
  })

  it('(control) the same harnesses do send when nothing waits on the person', async () => {
    vi.useFakeTimers()
    rows.wk = [{ kind: 'assistant', text: 'Now running the tests.' }]
    const s = stallRun()
    s.turn('Now running the tests.')
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(s.sent).toHaveLength(1)
    const r = keeperRun()
    r.turn('Fixed the home page. Want me to continue with the other pages?')
    await vi.advanceTimersByTimeAsync(3000)
    expect(r.sent).toHaveLength(1)
    expect(r.sent[0]).toContain(NO_SELF_ANSWER)
  })

  it('restart resume leaves it alone', () => {
    const v = restartVerdict(
      { chatId: 'wk' },
      {
        exists: true,
        closed: false,
        generating: false,
        handMarked: false,
        keepOff: false,
        asks: true,
        resumes: 0
      }
    )
    expect(v).toEqual({ resume: false, why: 'waits on the person' })
  })
})

describe('a pending permission means no nudge', () => {
  it('on the gate, for every nudge path, whatever the reply says', () => {
    rows.wk = [{ kind: 'assistant', text: 'Now running the tests.' }]
    approval.add('wk')
    for (const n of ALL_NUDGES())
      expect(nudgeBlocked('wk', 'superagent'), n.path).toBe('a permission request')
  })

  it('in the keeper', async () => {
    const r = keeperRun({ hasOpenApproval: () => true })
    r.turn('Fixed the home page. Want me to continue with the other pages?')
    await vi.advanceTimersByTimeAsync(3000)
    expect(r.sent).toEqual([])
  })
})

describe('the words of a nudge that does go out', () => {
  it('every nudge says not to answer its own question', () => {
    expect(NO_SELF_ANSWER).toBe(
      'If you asked the person a question, do NOT answer it yourself; wait for their reply.'
    )
    for (const n of ALL_NUDGES()) expect(n.text, n.path).toContain(NO_SELF_ANSWER)
  })

  it('no nudge tells it to pick an option by itself any more', () => {
    for (const n of ALL_NUDGES())
      expect(n.text, n.path).not.toMatch(/pick the most reasonable option/i)
  })

  it("every worker's brief carries the standing rule", () => {
    expect(ASK_RULE).toContain(NO_SELF_ANSWER_RULE)
    expect(NO_SELF_ANSWER_RULE).toMatch(/Never choose an option of your own ask block/)
    expect(NO_SELF_ANSWER_RULE).toMatch(/network settings, credentials, deleting, deploying/)
  })
})

describe("replay of 2026-12-01 14:08 (#124's Wi-Fi question)", () => {
  it('the ask block, its turn end, then the keeper and stall timers: nothing is sent', async () => {
    vi.useFakeTimers()
    const k = keeperRun()
    const s = stallRun()
    // The person's brief, then the reply with NEEDS YOU and the ask block, then its turn end.
    for (const e of EVENTS.filter((x) => x.seq < 19)) {
      if (e.kind === 'user' || e.kind === 'assistant')
        rows.wk.push({ kind: e.kind, text: e.text, source: e.source })
      const data = { kind: e.kind, text: e.text, ok: e.ok }
      k.keeper.onEvent('wk', data)
      s.w.onEvent('wk', data)
    }
    // The keeper looked 2.5 s later and sent the nudge; now 30 minutes pass.
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(k.sent).toEqual([])
    expect(s.sent).toEqual([])
    expect(k.toldMain).toHaveLength(1)
  })

  it('and the old nudge, had it gone through, would be held at the gate', () => {
    rows.wk = [{ kind: 'assistant', text: ASK_REPLY }]
    expect(nudgeBlocked('wk', NUDGE.source)).toBe('an open ask block')
  })
})

describe('an agent that answers its own question is caught', () => {
  it("today's reply is flagged with the option it picked", () => {
    rows.wk = [
      { kind: 'assistant', text: ASK_REPLY },
      { kind: 'user', text: NUDGE.text, source: 'superagent' },
      { kind: 'assistant', text: PICKED }
    ]
    expect(answeredItself('wk', PICKED)).toEqual({
      label: 'Yes, switch to DHCP',
      question: expect.stringContaining('switch Wi-Fi to automatic (DHCP)')
    })
  })

  it('not when the person answered, and not a reply that only mentions an option', () => {
    const ask: TailRow = { kind: 'assistant', text: ASK_REPLY }
    expect(
      selfAnswer([ask, { kind: 'user', text: 'Yes, switch to DHCP' }], 'Switching to DHCP now.')
    ).toBeNull()
    expect(
      selfAnswer(
        [ask, { kind: 'user', text: '[Conductor] keep going', source: 'superagent' }],
        'The option "Keep it, add a hotspot Location" needs a second Location.'
      )
    ).toBeNull()
    expect(
      selfAnswer(
        [ask, { kind: 'user', text: '[Conductor] keep going', source: 'superagent' }],
        'Going with option 2.'
      )
    ).toEqual({ label: 'Keep it, add a hotspot Location', question: expect.any(String) })
  })
})

// ── harnesses ───────────────────────────────────────────────────────────────────────────────────

interface KeeperRun {
  keeper: ReturnType<typeof createKeeper>
  sent: string[]
  toldMain: string[]
  turn: (reply: string) => void
}
function keeperRun(
  over: { hasOpenApproval?: () => boolean; waitsOnPerson?: () => string | null } = {}
): KeeperRun {
  vi.useFakeTimers()
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1), ('wk', 'w1', 'Screener remote fails on phone hotspot', 2);
  `)
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  connectChat(db, 'w1', 'wk')
  const sent: string[] = []
  const toldMain: string[] = []
  const keeper = createKeeper({
    db: () => db,
    isGenerating: () => false,
    hasOpenApproval: over.hasOpenApproval ?? (() => false),
    waitsOnPerson: over.waitsOnPerson ?? ((id) => waitsOnPerson(id)),
    // The real send path: the gate first, as sendToChatOnce does.
    send: async (chatId, text) => {
      if (nudgeBlocked(chatId, 'superagent')) return { ok: false }
      sent.push(text)
      return { ok: true }
    },
    tellMain: async (_m, text) => {
      toldMain.push(text)
      return { ok: true }
    },
    stopped: () => false,
    changed: () => undefined,
    delayMs: 2500
  })
  const turn = (reply: string): void => {
    rows.wk.push({ kind: 'assistant', text: reply })
    keeper.onEvent('wk', { kind: 'tool' })
    keeper.onEvent('wk', { kind: 'assistant', text: reply })
    keeper.onEvent('wk', { kind: 'turn_end', ok: true })
  }
  return { keeper, sent, toldMain, turn }
}

interface StallRun {
  w: ReturnType<typeof createStallWatcher>
  sent: string[]
  turn: (reply: string) => void
}
function stallRun(): StallRun {
  const sent: string[] = []
  const facts = (): LiveFacts => ({
    working: false,
    closed: false,
    state: 'waiting',
    why: 'not finished',
    // As conductor-tools' stallFacts: the shared check decides.
    needsPerson: waitsOnPerson('wk') !== null,
    background: 0,
    keeperPending: false,
    keepOff: false,
    handMarked: false,
    held: false,
    openTasks: 2,
    limitScheduled: false,
    limitAsk: false
  })
  const w = createStallWatcher({
    now: () => Date.now(),
    facts: (id) => (id === 'wk' ? facts() : null),
    send: async (chatId, text) => {
      if (nudgeBlocked(chatId, 'superagent')) return { ok: false }
      sent.push(text)
      return { ok: true }
    },
    stopped: () => false,
    isLimitText: () => false,
    gaveUp: () => undefined
  })
  const turn = (reply: string): void => {
    w.onEvent('wk', { kind: 'tool' })
    w.onEvent('wk', { kind: 'assistant', text: reply })
    w.onEvent('wk', { kind: 'turn_end', ok: true })
  }
  return { w, sent, turn }
}

describe("the card of an agent that answered itself", () => {
  it('reads "Waiting · answered its own question", even while the keeper looks', () => {
    const st = agentStatus({
      closed: false,
      approval: false,
      generating: false,
      ask: false,
      background: 0,
      keeperPending: true,
      keepNote: 'Answered its own question: picked "Yes, switch to DHCP" without your answer',
      saved: { state: 'idle', why: 'not finished', by: 'agent' }
    } as Parameters<typeof agentStatus>[0])
    expect(st).toEqual({ state: 'waiting', why: 'answered its own question' })
  })
})
