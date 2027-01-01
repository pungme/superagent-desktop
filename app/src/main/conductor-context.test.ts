import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What survives compaction: decisions in the state block, and the pictures the person sent. */
const h = vi.hoisted(() => ({ db: null as unknown, said: [] as (string | { kind?: string; text: string; source?: string; replyTo?: { role: string; text: string } })[] }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
const git = vi.hoisted(() => ({
  facts: { branch: 'b', unmerged: 2, files: ['a.ts'] } as {
    branch?: string
    unmerged?: number
    files?: string[]
  }
}))
vi.mock('./session-git', () => ({
  cachedGit: () => git.facts,
  freshGit: async () => git.facts,
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: () => ({ cwd: '/tmp/wt', title: 'x' }),
  getWorkspace: () => ({ name: 'proj', path: '' }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: () =>
    h.said.map((m) => ({
      data: JSON.stringify({ kind: 'user', ...(typeof m === 'string' ? { text: m } : m) })
    })),
  openCards: () => []
}))

const { conductorTurnPrefix, remindOfPromises, guardDelegation, noteRelayed, considerLanding, RULES_REMINDER, workerProtocol, registerWorkerTools } =
  await import('./conductor-tools')
const { noteAttachments } = await import('./attachment-log')
const { enableConductor, remember, connectChat } = await import('./conductor-store')
const { promiseKey, formatPromise } = await import('../shared/conductor-promises')
const { conductorPrompt } = await import('../shared/conductor')
const { NO_SELF_ANSWER_RULE } = await import('../shared/awaits-person')

beforeEach(() => {
  h.said = []
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1);
  `)
  h.db = db
  enableConductor(db, 'w1', { makeMain: () => 'main' })
})

describe('Main keeps its context', () => {
  it('a message Superagent passes on after it cut a turn is not the person asking again', () => {
    const ask = 'make the timeline taller on the phone'
    conductorTurnPrefix('main', ask)
    expect(conductorTurnPrefix('main', `[Sent before you were interrupted, not answered yet. A later message may replace it.]\n\n${ask}`)).not.toContain('ASKING THIS AGAIN')
    expect(conductorTurnPrefix('main', ask)).toContain('ASKING THIS AGAIN (2 times')
  })
  it('puts the newest decisions and preferences in the state block', () => {
    remember(
      h.db as never,
      'w1',
      'sidebar',
      'decision',
      'Agents list gets its own section, no tabs'
    )
    remember(h.db as never, 'w1', 'tone', 'preference', 'Short answers, no option menus')
    remember(h.db as never, 'w1', 'schema', 'structure', 'campaigns table has id, status')
    const p = conductorTurnPrefix('main', 'hello')
    expect(p).toContain('Recent decisions and directions')
    expect(p).toContain('- sidebar: Agents list gets its own section')
    expect(p).toContain('- tone: Short answers')
    expect(p).not.toContain('- schema:') // a structure is in the index, not in the digest
  })

  it('lists a picture sent on its own, so Main can Read it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cond-att-'))
    const file = join(dir, 'paste-1.png')
    writeFileSync(file, 'x')
    noteAttachments('main', '', [file])
    const p = conductorTurnPrefix('main', '')
    expect(p).toContain('Pictures the person sent earlier')
    expect(p).toContain(`${file} (no text)`)
  })

  it('drops a picture whose file is gone, and ignores chats that are not a Main', () => {
    noteAttachments('main', 'look', ['/nonexistent/paste-9.png'])
    noteAttachments('other', 'x', ['/tmp/x.png'])
    expect(conductorTurnPrefix('main', '')).not.toContain('Pictures the person sent earlier')
  })

  it('shows open promises on every message, and a finished session reminds Main of its own', async () => {
    const db = h.db as Database.Database
    db.prepare(
      "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('wk', 'w1', 'Sidebar shots', 2)"
    ).run()
    connectChat(db as never, 'w1', 'wk') // becomes #101
    const what = 'Show the sidebar screenshots'
    remember(
      db as never,
      'w1',
      promiseKey(what),
      'promise',
      formatPromise({
        what,
        waitingOn: '#101',
        doneWhen: 'the screenshots are saved in its folder'
      })
    )
    const p = conductorTurnPrefix('main', 'where is the screenshot?')
    expect(p).toContain('Open promises')
    expect(p).toContain('Show the sidebar screenshots (waiting on: #101')

    const said: { chat: string; text: string }[] = []
    await remindOfPromises('wk', async (chat, text) => (said.push({ chat, text }), { ok: true }))
    expect(said).toHaveLength(1)
    expect(said[0].chat).toBe('main')
    expect(said[0].text).toContain('You promised: "Show the sidebar screenshots"')
    expect(said[0].text).toContain('close the promise')

    // A session nothing waits on says nothing.
    db.prepare(
      "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('wk2', 'w1', 'Other', 3)"
    ).run()
    connectChat(db as never, 'w1', 'wk2')
    await remindOfPromises('wk2', async (chat, text) => (said.push({ chat, text }), { ok: true }))
    expect(said).toHaveLength(1)
  })

  it('teaches Main to follow through', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain('Follow through without being asked')
    expect(p).toContain('conductor_promise')
    expect(p).toContain('conductor_close_promise')
    expect(p).toContain('show screenshots inline as markdown images')
    expect(p).toContain('answer from the promise list first')
    expect(p).toContain('A promise marked STALE gets a one-line status')
  })

  it('tells Main to open attachments, save decisions at once and recall before answering', () => {
    const p = conductorPrompt('confirm')
    expect(p).toContain('Read the saved image path before you answer')
    expect(p).toContain('never say there is no attachment')
    expect(p).toContain('conductor_remember the moment you hear it')
    expect(p).toContain('conductor_recall it')
  })
})

describe('a go given by answering an ask block counts for the send guard', () => {
  const brief = 'Release 1.0.6: build it and upload it to TestFlight, then submit it to the App Store.'
  it('a tapped option label is the person\'s go', () => {
    h.said = ['Yes, build and submit 1.0.6']
    expect(guardDelegation('main', brief).ok).toBe(true)
  })
  it('a bare yes to the quoted question is the go', () => {
    h.said = [
      {
        text: 'Yes',
        replyTo: { role: 'assistant', text: 'Shall I build 1.0.6 and submit it for review?' }
      }
    ]
    expect(guardDelegation('main', brief).ok).toBe(true)
  })
  it('not in a turn an Apple Watch message started: that go was for something else', async () => {
    h.said = ['Yes, build and submit 1.0.6']
    const { noteSend, forgetWatchTurnsForTests } = await import('./watch-turn')
    noteSend('main', { watch: true })
    try {
      const r = guardDelegation('main', brief)
      expect(!r.ok && r.why).toContain('A Watch message is never a go')
      for (const t of ['put it live', 'Take the site live now.', 'delete the old branch'])
        expect([t, guardDelegation('main', t).ok]).toEqual([t, false])
      expect(guardDelegation('main', 'Fix the header. Do not delete the old branch.').ok).toBe(true)
      expect(guardDelegation('main', 'Carry on with the header and run its tests.').ok).toBe(true)
    } finally {
      forgetWatchTurnsForTests()
    }
  })
  it('the same words written by the agent or a notice are refused, with what was compared', () => {
    h.said = [{ text: 'Yes, build and submit 1.0.6', source: 'superagent' }, '[Conductor] submit 1.0.6']
    const r = guardDelegation('main', brief)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.why).toContain('no message of their own')
  })
})

describe('"dont do it yourself" is said to the Conductor', () => {
  const brief = 'Build the invoice export and its totals.'
  it.each([['a new agent', undefined], ['an agent that has work', 'wk']])('and does not reach %s', (_, target) => {
    h.said = ['dont do it yourself']
    const r = guardDelegation('main', brief, target, target ? '#254' : '')
    expect(r).toMatchObject({ ok: true, text: brief })
    expect(r.ok && r.leftOut).toBeFalsy()
  })
  it('while other words of the same turn do', () => {
    h.said = ['add the totals per month', 'dont do it yourself']
    const r = guardDelegation('main', brief)
    expect(r.ok && r.text).toContain('> add the totals per month')
    expect(r.ok && r.text).not.toContain('yourself')
  })
})

describe('delegating never smuggles in state changes the person did not ask for', () => {
  it('refuses a brief that moves a ticket when the person only asked for a status', () => {
    h.said = ['status of 231']
    const r = guardDelegation(
      'main',
      'Plan WD-231, and move WD-231 from doing back to todo because nothing is built.'
    )
    expect(r.ok).toBe(false)
    expect(!r.ok && r.why).toContain('a ticket or board change')
    expect(!r.ok && r.why).toContain('offer the change as an ask option')
  })

  it('allows it when the person asked for that change, in Main', () => {
    h.said = ['move 231 to todo please']
    const r = guardDelegation('main', 'Move WD-231 to todo.')
    expect(r.ok).toBe(true)
  })

  it('does not count its own [Superagent] notices as the person asking', () => {
    h.said = ['[Superagent] The session finished. Move WD-231 to todo if you like.']
    expect(guardDelegation('main', 'Move WD-231 to todo.').ok).toBe(false)
  })

  it('keeps the hands-off line out of the visible brief: it goes hidden, once', () => {
    h.said = ['look at 231']
    const r = guardDelegation('main', 'Check what is built for WD-231.')
    // The person's own words lead the brief, verbatim; the hands-off line stays out of it.
    expect(r.ok && r.text).toBe(
      "The person's own words (verbatim). If this brief and their words differ, their words win:\n> look at 231\n\nCheck what is built for WD-231."
    )
    expect(r.ok && r.hidden).toContain(
      "Do not change the ticket's status, tags, assignee, dates or description."
    )
    const again = guardDelegation('main', "Check WD-231. Do not change the ticket's status.")
    expect(again.ok && again.hidden).not.toContain('Do not change the ticket')
    expect(guardDelegation('main', 'Fix the header').ok && true).toBe(true)
  })

  it('a priority change leads the brief and a release carries its acceptance check (wepush 2026-12-10)', () => {
    h.said = ['PRIORITY, drop the log analysis. remove the cover gate so every harvester creator shows, then release it']
    const r = guardDelegation('main', 'Remove the cover gate and release v8.13.17 to prod.')
    expect(r.ok && r.text.split('\n')[0]).toMatch(/^PRIORITY CHANGE from the person: "PRIORITY, drop the log analysis/)
    expect(r.ok && r.text).toContain('> PRIORITY, drop the log analysis')
    expect(r.ok && r.hidden).toContain('Acceptance check (required before you report success)')
  })

  // 2026-12-31, 11:44 to 11:54 in the superagent Conductor: the pick is stored bare, as it answered the newest message.
  const ask720 = {
    kind: 'assistant',
    text:
      'Those fixes are only on their branches, not on main.\n\n```ask\n' +
      JSON.stringify({
        question: '#720 Silent replies and repeated "Got it": merge the fix into main? This does not release anything.',
        multiple: false,
        agent: 720,
        options: [{ label: 'Merge into main' }, { label: 'Not yet', hint: 'It stays on its branch' }]
      }) +
      '\n```'
  }
  const watch = "#818's look is in: pass with notes. Fix X1 to X3 on your own branch, merge origin/main into it. Nothing goes onto main, no release."
  it('a pick on one agent’s question is no order for the others (#720 to #796 and #841)', () => {
    h.said = [ask720, 'Merge into main']
    const other = guardDelegation('main', watch, 'watch-1', '#796 #796')
    expect(other.ok && other.text).not.toContain('their words win')
    expect(other.ok && other.text).toContain('> Merge into main\n> (This was said to #720, not to you)')
    const plain = guardDelegation('main', 'Fix X1 to X3 of the Watch guard on your own branch.', 'watch-3', '#796 #796')
    expect(plain.ok && plain.hidden).not.toContain('Acceptance check')
    const fresh = guardDelegation('main', 'ROLE: reviewer. Read the diff of the fix. Merge nothing into main.')
    expect(fresh.ok && fresh.text).toBe('ROLE: reviewer. Read the diff of the fix. Merge nothing into main.')
    expect(fresh.ok && fresh.leftOut).toContain('"Merge into main"')
    const own = guardDelegation('main', 'You have the go: join main.', 'silent-1', '#720 #720')
    expect(own.ok && own.text).toContain('their words win:')
  })

  it('nor is it a go for the Conductor to have another agent merge', () => {
    h.said = [ask720, 'Merge into main']
    const text = 'The review passed. Merge your branch into main.'
    for (const r of [guardDelegation('main', text, 'watch-4', '#796 #796'), guardDelegation('main', text)]) {
      expect(r.ok).toBe(false)
      expect(!r.ok && r.why).toContain("answered #720's question and is a go for #720 only")
    }
    expect(guardDelegation('main', text, 'silent-2', '#720 #720').ok).toBe(true)
    h.said = [ask720, 'Merge into main', 'and merge the watch app as well']
    expect(guardDelegation('main', text, 'watch-4', '#796 #796').ok).toBe(true)
  })

  it('a release agent does the step for the agent the go was for; naming it widens nothing', () => {
    h.said = [ask720, 'Merge into main']
    for (const ref of [['hand-1', '#745 #745'], []] as const) {
      expect(guardDelegation('main', 'The person gave the go for #720: merge it into main.', ...ref).ok).toBe(true)
      expect(guardDelegation('main', '#720 is on main now. Merge your branch into main.', ...ref).ok).toBe(false)
    }
  })
  it('words relayed to two agents are a go for both', () => {
    h.said = [{ text: 'merge it', ts: 1 } as never]
    for (const agent of ['#756', '#819']) noteRelayed('main', { quote: 'merge it', agent, question: `${agent}: merge?`, at: Date.now() })
    const text = 'Merge your branch into main.'
    for (const n of ['#756', '#819']) expect(guardDelegation('main', text, `r${n}`, `${n} ${n}`).ok).toBe(true)
    expect(guardDelegation('main', text, 'r-900', '#900 #900').ok).toBe(false)
  })

  it('words relayed as an agent’s answer stay that agent’s', () => {
    h.said = [{ text: 'the second one', ts: 1 } as never]
    noteRelayed('main', { quote: 'the second one', agent: '#720', question: 'Which spacing?', at: Date.now() })
    const r = guardDelegation('main', 'Set the header spacing.', 'watch-2', '#796')
    expect(r.ok && r.text).toContain('> the second one\n> (This was said to #720, not to you)')
  })

  it('a merge answered about another agent brings no release instructions (#236 and #254, 2026-12-22)', () => {
    const about236 = '#236 Space lag and late sound: merge it into main?'
    h.said = [{ text: 'Merge into main', replyTo: { role: 'assistant', text: about236 } }]
    const r = guardDelegation('main', 'The sidebar rows jump on hover. Fix it and push your branch.', 'wk', '#254')
    expect(r.ok && r.text).toContain(`is a go only if this brief gives you that step:\n> (in reply to: "${about236}")\n> Merge into main`)
    expect(r.ok && r.hidden).not.toContain('Acceptance check')
    const own = guardDelegation('main', 'Go ahead with the space lag fix.', 'wk', '#236')
    expect(own.ok && own.hidden).toContain('Acceptance check')
  })

  it('an unrelated question to the Conductor does not ride on a send to an agent (#593, 2026-12-25)', () => {
    h.said = ['What use so much cpu right now?']
    const note = 'Merge main into your branch, run your targeted tests, push.'
    const r = guardDelegation('main', note, 'wk', '#593')
    expect(r.ok && r.text).toBe(note)
    expect(r.ok && r.leftOut).toContain('was not passed along')
    const about = guardDelegation('main', 'Look at what uses the CPU on this Mac.', 'wk', '#593')
    expect(about.ok && about.text).toContain('> What use so much cpu right now?')
    expect(about.ok && about.leftOut).toBeUndefined()
  })

  it('gives UI work the real-data verification brief hidden, never in the visible text', () => {
    h.said = ['redesign the sidebar']
    const r = guardDelegation('main', 'Redesign the sidebar rows.')
    expect(r.ok && r.text).toBe('Redesign the sidebar rows.')
    expect(r.ok && r.hidden).toContain('REAL-shaped data')
    const plain = guardDelegation('main', 'Rotate the keys.')
    expect(plain.ok && plain.hidden).toBe('')
  })

  it('never puts the status-line or ask rules in a message the person sees (2026-12-01)', () => {
    h.said = ['fix the header']
    for (const target of [undefined, 'wk', 'other']) {
      const r = guardDelegation('main', 'Fix the header spacing.', target)
      expect(r.ok && r.text).toBe('Fix the header spacing.')
      expect(r.ok && r.text).not.toContain(RULES_REMINDER)
      expect(r.ok && r.hidden).not.toContain('one status line of its own')
    }
  })

  it('a worker gets the standing rules once, from its system prompt or else its first hidden prefix', () => {
    const p = workerProtocol()
    expect(p).toContain('one status line of its own')
    expect(p).toContain('Only an ask block reaches the person')
    expect(p).toContain('call the agent_status tool')
    expect(p).toContain('Keep a to-do list with the agent_todos tool')
    // One rule per subject: the to-do list once, the status once (the line only without the tool).
    expect(p).not.toContain('TodoWrite')
    expect(p.match(/nothing is left to do at all/g)).toHaveLength(1)
    expect(p).toContain('Only if you have no agent_status tool, end your report with one status line')
    expect(p.split(NO_SELF_ANSWER_RULE)).toHaveLength(2)
    expect(p).toContain('Checks: keep them light')
    // A worker whose running agent started without them (connected after it started): the next
    // message carries them in its hidden prefix, once.
    ;(h.db as Database.Database).prepare("INSERT INTO chats (id, workspaceId, updatedAt) VALUES ('wk2', 'w1', 1)").run()
    connectChat(h.db as never, 'w1', 'wk2')
    const first = conductorTurnPrefix('wk2', 'go on')
    expect(first).toContain('call the agent_status tool')
    expect(first).toContain('the person does not see this')
    expect(conductorTurnPrefix('wk2', 'and more')).not.toContain('agent_status')
  })

  it('gives agent_status to a worker only, and answers a call', async () => {
    const tools = new Map<string, (input: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
    const server = { registerTool: (name: string, _def: unknown, fn: never) => void tools.set(name, fn) }
    registerWorkerTools(server as never, { chatId: 'main' })
    expect(tools.has('agent_status')).toBe(false)
    ;(h.db as Database.Database).prepare("INSERT INTO chats (id, workspaceId, updatedAt) VALUES ('wk3', 'w1', 1)").run()
    connectChat(h.db as never, 'w1', 'wk3')
    registerWorkerTools(server as never, { chatId: 'wk3' })
    const call = tools.get('agent_status')!
    expect((await call({ state: 'done', summary: 'shipped' })).content[0].text).toMatch(/^Recorded: done/)
    expect((await call({ state: 'needs_you', summary: 'a go' })).content[0].text).toMatch(/no ask the person has nothing to click/)
    expect((await call({ state: 'bogus', summary: 'x' })).isError).toBe(true)
  })

  it('refuses deploys, releases, mail and merges to main the person did not ask for', () => {
    h.said = ['fix the header']
    for (const t of [
      'Fix it and then deploy to production.',
      'Cut the beta when done.',
      'Send an email to the customer.',
      'Merge the branch into main.',
      'Delete the production database table.'
    ])
      expect(guardDelegation('main', t).ok, t).toBe(false)
  })

  it('the prompt draws the boundary and carries the real example', () => {
    const p = conductorPrompt('auto')
    expect(p).not.toContain('move a board ticket')
    expect(p).toContain('Acting automatically covers only managing agents and your own bookkeeping')
    expect(p).toContain("a ticket's status, tags, assignee, dates or description")
    expect(p).toContain('gets a read-only answer, never an action')
    expect(p).toContain('report it and offer the fix as an option in an ask block')
    expect(p).toContain('do not change the ticket')
    expect(p).toContain('move WD-231 from doing back to todo')
  })
})

describe('Main proposes landing finished work once', () => {
  const setup = (): {
    said: string[]
    send: (c: string, t: string) => Promise<{ ok: boolean }>
  } => {
    const db = h.db as Database.Database
    db.prepare(
      "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('wk', 'w1', 'Agents list redesign', 2)"
    ).run()
    connectChat(db as never, 'w1', 'wk')
    const said: string[] = []
    return { said, send: async (_c, t) => (said.push(t), { ok: true }) }
  }

  it('sends one ask-block brief for finished work with unmerged commits, and not a second time', async () => {
    git.facts = { branch: 'b', unmerged: 2, files: ['notes.md'] }
    const { said, send } = setup()
    const first = await considerLanding('wk', 'Done. Tests pass.', send)
    expect(first?.ask).toBe(true)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(
      '"Agents list redesign" (#101) finished and is ready to land: 2 commits'
    )
    await considerLanding('wk', 'Done. Tests pass.', send)
    expect(said).toHaveLength(1)
    // More commits since: worth asking again.
    git.facts = { branch: 'b', unmerged: 3, files: ['notes.md'] }
    await considerLanding('wk', 'Done again. Tests pass.', send)
    expect(said).toHaveLength(2)
  })

  it('asks for a review first when the work is not trivial, once, and never a landing ask before it passes', async () => {
    git.facts = { branch: 'b', unmerged: 2, files: ['a.ts'] }
    const { said, send } = setup()
    const first = await considerLanding('wk', 'Done. Tests pass.', send)
    expect(first?.ask).toBe(false)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('conductor_review')
    expect(said[0]).not.toContain('ready to land')
    await considerLanding('wk', 'Done. Tests pass.', send)
    expect(said).toHaveLength(1)
  })

  it('says nothing for unfinished work, no unmerged commits, or a project that pushes to main itself', async () => {
    git.facts = { branch: 'b', unmerged: 2, files: ['a.ts'] }
    const { said, send } = setup()
    await considerLanding('wk', 'Want me to continue with the rest?', send)
    git.facts = { branch: 'b', unmerged: 0, files: [] }
    await considerLanding('wk', 'Done. Tests pass.', send)
    expect(said).toEqual([])
  })

  it('the prompt puts merging in the ask-first class', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain('Merging into main is in the ask-first class')
    expect(p).toContain('"Merge into main" (hint: the commits, the files, any overlap')
    expect(p).toContain('"Merge and close the agent", "Keep branch, not yet"')
    expect(p).toContain('one at a time, the one the others build on first')
    expect(p).toContain('Never ask twice for the same session unless something changed')
    expect(p).toContain('if its CLAUDE.md has agents push to main themselves')
  })
})
