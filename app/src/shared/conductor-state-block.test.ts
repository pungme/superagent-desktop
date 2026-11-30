import { describe, it, expect } from 'vitest'
import { buildManifest, type ConductorSession } from './conductor'
import {
  buildStateBlock,
  matchMemory,
  REFRESH_EVERY,
  REFRESH_MS,
  type MemoryRow,
  type SentState
} from './conductor-state-block'

const session = (n: number, over: Partial<ConductorSession> = {}): ConductorSession =>
  ({
    chatId: `chat-${n}`,
    ticket: n,
    title: `Agent ${n} work`,
    summary: `Agent ${n} pushed the fix to main and checked it in the real app with screenshots.`,
    status: 'idle',
    state: 'done',
    updatedAt: n,
    images: [`/shots/${n}-a.png`, `/shots/${n}-b.png`],
    branch: `b-${n}`,
    unmerged: 0,
    ...over
  }) as ConductorSession

/** 17 agents: done ones, working ones, one asking the person, one marked by hand. */
function fleet(): ConductorSession[] {
  const out: ConductorSession[] = []
  for (let n = 101; n <= 117; n++) out.push(session(n))
  out[3] = session(104, { state: 'working', status: 'working', summary: '' })
  out[5] = session(106, {
    state: 'needs-you',
    status: 'needs-you',
    ask: {
      question: 'Release beta.87 now?',
      multiple: false,
      options: [{ label: 'Release' }, { label: 'Wait' }]
    }
  } as Partial<ConductorSession>)
  out[7] = session(108, {
    state: 'waiting',
    hand: { state: 'later', by: 'person', note: 'after the release', at: 1 }
  } as Partial<ConductorSession>)
  out[9] = session(110, { state: 'done', unmerged: 3 })
  return out
}

const memory: MemoryRow[] = [
  {
    key: 'session chat-101',
    kind: 'history',
    text: 'Title: Agent 101 work\nTask: fix',
    updatedAt: 9
  },
  {
    key: 'release rule',
    kind: 'decision',
    text: 'Betas only unless the person says stable',
    updatedAt: 8
  },
  { key: 'tone', kind: 'preference', text: 'Short answers, no option menus', updatedAt: 7 },
  { key: 'sidebar plan', kind: 'plan', text: 'Agents list gets its own section', updatedAt: 6 },
  {
    key: 'session old12345',
    kind: 'history',
    text: 'Title: Old landing fix\nTask: x',
    updatedAt: 5
  },
  {
    key: 'recent attachments',
    kind: 'fact',
    text: '2026-11-30 21:40 /p/one.png (no text)',
    updatedAt: 4
  },
  {
    key: 'campaign schema',
    kind: 'structure',
    text: 'campaigns table: id, status, budget',
    updatedAt: 3
  }
]

const promises =
  'Open promises (what you told the person you would do…):\n- Show the sidebar screenshots (waiting on: #104; done when: saved; 5m old)'
const watches = 'Open watches (Superagent checks these itself…):\n- ⏱ #104 idle 10 min → report'

function run(messages: string[], start = 0, stepMs = 60_000): string[] {
  const sessions = fleet()
  const seen = new Map<string, string>()
  let prev: SentState | null = null
  const out: string[] = []
  messages.forEach((message, i) => {
    const manifest = buildManifest({
      project: 'P',
      routing: 'confirm',
      sessions,
      unlinked: [],
      shortDone: (s) => s.state === 'done' && seen.get(s.chatId) === s.summary
    })
    for (const s of sessions) if (s.state === 'done') seen.set(s.chatId, s.summary)
    const { text, sent } = buildStateBlock({
      manifest,
      todos: ['Check X', 'Check Y'],
      message,
      memory,
      liveRecordKeys: new Set(sessions.map((s) => `session ${s.chatId}`)),
      promises,
      watches,
      pictures: [
        '2026-11-30 21:40 /p/one.png (no text)',
        '2026-11-30 21:42 /p/two.png (with: "this")'
      ],
      prev,
      session: 's1',
      now: start + i * stepMs
    })
    prev = sent
    out.push(text)
  })
  return out
}

describe('the state block keeps what routing needs on every message', () => {
  const blocks = run([
    'status?',
    '[Superagent] heartbeat: #104 waits on the build',
    'cut beta please',
    'the screenshot I sent: fix that',
    '',
    '[Superagent] Finished: #110',
    'what about the sidebar plan',
    'release it'
  ])

  it('has every open agent, its state, branch, the ask and the hand note, every time', () => {
    for (const b of blocks) {
      for (let n = 101; n <= 117; n++) expect(b).toContain(`- #${n} · Agent ${n} work · `)
      expect(b).toContain('ASKS THE PERSON')
      expect(b).toContain('Release beta.87 now?')
      expect(b).toContain('their note: "after the release"')
      expect(b).toContain('branch b-110 (3 unmerged')
      expect(b).toContain('branch b-101 (on main)')
    }
  })

  it('has open promises, open watches and the recent decisions every time', () => {
    for (const b of blocks) {
      expect(b).toContain('Show the sidebar screenshots (waiting on: #104')
      expect(b).toContain('⏱ #104 idle 10 min')
      expect(b).toContain('- release rule: Betas only')
      expect(b).toContain('- tone: Short answers')
      expect(b).toContain('- sidebar plan: Agents list')
    }
  })

  it('shows a Done agent whole once, then one short line that keeps state and branch', () => {
    expect(blocks[0]).toContain('/shots/101-a.png')
    expect(blocks[1]).not.toContain('/shots/101-a.png')
    expect(blocks[1]).toMatch(
      /- #101 · Agent 101 work · Done[^\n]*branch b-101 \(on main\)[^\n]*\(reported\)/
    )
    // A working agent keeps its pictures.
    expect(blocks[1]).toContain('/shots/104-a.png')
  })

  it('lists each memory entry once', () => {
    for (const b of blocks) {
      expect(b.match(/release rule/g)?.length).toBe(1)
      expect(b).not.toContain('From your saved memory')
      // The live agent's record is covered by the list; a closed agent's shows as its title.
      expect(b).not.toContain('session chat-101')
    }
    expect(blocks[0]).toContain('- [history] session old12345: Old landing fix')
    // The pictures row is the picture list, not a memory line.
    expect(blocks[0].match(/one\.png/g)?.length).toBe(1)
  })

  it('says "unchanged" for to-dos, index and pictures, and keeps the newest picture path', () => {
    expect(blocks[0]).toContain('Open to-dos (2): Check X; Check Y')
    expect(blocks[1]).toContain('Open to-dos (2): unchanged since your last message.')
    expect(blocks[1]).toContain('Index: unchanged since your last message')
    expect(blocks[1]).toContain(
      'Pictures the person sent earlier: unchanged since your last message; newest: 2026-11-30 21:42 /p/two.png'
    )
    // A message with no words is about the pictures: the list goes whole.
    expect(blocks[4]).toContain('/p/one.png (no text)')
  })

  it('sends everything whole again after REFRESH_EVERY messages or REFRESH_MS', () => {
    const many = run(Array.from({ length: REFRESH_EVERY + 1 }, (_, i) => `status ${i}`))
    expect(many[REFRESH_EVERY]).toContain('Open to-dos (2): Check X; Check Y')
    const slow = run(['a', 'b'], 0, REFRESH_MS)
    expect(slow[1]).toContain('Open to-dos (2): Check X; Check Y')
  })

  it('a new agent conversation gets everything whole', () => {
    const first = buildStateBlock({ manifest: 'M', todos: ['A'], session: 's1', now: 0 })
    const again = buildStateBlock({
      manifest: 'M',
      todos: ['A'],
      session: 's1',
      prev: first.sent,
      now: 1
    })
    const other = buildStateBlock({
      manifest: 'M',
      todos: ['A'],
      session: 's2',
      prev: first.sent,
      now: 2
    })
    expect(again.text).toContain('unchanged')
    expect(other.text).toContain('Open to-dos (1): A')
  })
})

describe('matching memory', () => {
  it('needs two words in common or one in the key, not any short word', () => {
    expect(matchMemory(memory, 'is it ok?').map((r) => r.key)).toEqual([])
    expect(matchMemory(memory, 'what is the campaign table budget').map((r) => r.key)).toEqual([
      'campaign schema'
    ])
    expect(matchMemory(memory, 'the sidebar plan again')[0].key).toBe('sidebar plan')
  })
})
