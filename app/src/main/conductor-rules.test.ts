import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import type { ConductorRule } from '../shared/conductor-rules'

/**
 * Conductor rules: storage, global vs project scope (project wins), the system prompt's section
 * with the safety floor no rule switches off, the tools Main changes them with, and the state
 * block's note when they changed while Main's conversation runs.
 */
const h = vi.hoisted(() => ({
  db: null as unknown,
  probe: null as null | ((chatId?: string) => string),
  broadcasts: [] as { channel: string; payload: unknown }[],
  kv: {} as Record<string, string>
}))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./session-git', () => ({
  cachedGit: () => ({}),
  freshGit: async () => ({}),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({
  broadcastToWindows: (channel: string, payload: unknown) => h.broadcasts.push({ channel, payload })
}))
vi.mock('./prompts', () => ({
  setConductorProbe: (fn: (chatId?: string) => string) => {
    h.probe = fn
  }
}))
vi.mock('./store', () => ({
  getDb: () => h.db,
  kvGet: (k: string) => h.kv[k] ?? null,
  kvSet: (k: string, v: string) => {
    h.kv[k] = v
  },
  getChat: () => ({ cwd: '/tmp/wt', title: 'x' }),
  getWorkspace: (id: string) =>
    id === 'w1'
      ? { name: 'wepush', path: '' }
      : id === 'w2'
        ? { name: 'superagent', path: '' }
        : null,
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: () => [],
  openCards: () => []
}))

const store = await import('./conductor-rules')
const shared = await import('../shared/conductor-rules')
const tools = await import('./conductor-tools')
const { enableConductor } = await import('./conductor-store')

function freshDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1'), ('w2');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1), ('main2', 'w2', NULL, 1);
  `)
  return db
}

let db: Database.Database
beforeEach(() => {
  db = freshDb()
  h.db = db
  h.broadcasts = []
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  enableConductor(db, 'w2', { makeMain: () => 'main2' })
})

const add = (scope: string, text: string): ConductorRule => {
  const r = store.addRule(db, scope, text)
  if (!r.ok) throw new Error(r.error)
  return r.rule
}

describe('storage', () => {
  it('adds, lists in order, edits, pauses, removes with undo, reorders', () => {
    const a = add('', 'Always ask before merging')
    const b = add('', '  Never use more than 3   agents ')
    const c = add('w1', 'For WePush, follow the ticket rules in my CLAUDE.md')
    expect(b.text).toBe('Never use more than 3 agents')
    expect(a.id).toMatch(/^r[a-z0-9]{5}$/)
    expect(store.listRules(db, 'w1').map((r) => r.id)).toEqual([a.id, b.id, c.id])
    // Another project's rules are not in this one's list.
    expect(store.listRules(db, 'w2').map((r) => r.id)).toEqual([a.id, b.id])

    expect(store.updateRule(db, a.id, { text: 'Always ask before merging to main' })!.text).toBe(
      'Always ask before merging to main'
    )
    expect(store.updateRule(db, b.id, { enabled: false })!.enabled).toBe(false)
    // Empty words keep the old ones.
    expect(store.updateRule(db, c.id, { text: '   ' })!.text).toContain('WePush')

    expect(store.removeRule(db, a.id)!.id).toBe(a.id)
    expect(store.listRules(db, 'w1').map((r) => r.id)).toEqual([b.id, c.id])
    expect(store.restoreRule(db, a.id)!.id).toBe(a.id)
    expect(store.listRules(db, 'w1').map((r) => r.id)).toEqual([a.id, b.id, c.id])

    store.reorderRules(db, '', [b.id, a.id])
    expect(store.listRules(db, 'w1').map((r) => r.id)).toEqual([b.id, a.id, c.id])
    expect(store.updateRule(db, 'nope', { enabled: true })).toBeNull()
  })

  it('keeps one copy of the same rule, refuses empty, and purges removed ones after a day', () => {
    const a = add('', 'Always ask before merging')
    expect(add('', 'always ask before MERGING').id).toBe(a.id)
    expect(store.addRule(db, '', '   ').ok).toBe(false)
    store.removeRule(db, a.id, 1000)
    store.listRules(db, undefined, 1000 + 25 * 3600_000)
    expect(store.restoreRule(db, a.id)).toBeNull()
  })

  it('caps a list', () => {
    for (let i = 0; i < shared.RULES_PER_SCOPE; i++) add('w1', `rule ${i}`)
    expect(store.addRule(db, 'w1', 'one more').ok).toBe(false)
    expect(store.addRule(db, '', 'global still fine').ok).toBe(true)
  })
})

describe('scope and the prompt section', () => {
  it('global first, then the project, which wins; paused rules are left out', () => {
    add('', 'Answer status in 3 lines max')
    const off = add('', 'Use emoji')
    store.updateRule(db, off.id, { enabled: false })
    add('w1', 'Answer status in 10 lines, with every agent')
    add('w2', 'Something for the other project')
    const { global, project } = shared.effectiveRules(store.listRules(db), 'w1')
    expect(global.map((r) => r.text)).toEqual(['Answer status in 3 lines max'])
    expect(project.map((r) => r.text)).toEqual(['Answer status in 10 lines, with every agent'])

    const s = shared.rulesSection(store.listRules(db, 'w1'), 'w1', 'wepush')
    expect(s).toContain("Your person's rules")
    expect(s.indexOf('3 lines max')).toBeLessThan(s.indexOf('10 lines'))
    expect(s).toContain('Rules for wepush (these win over the global ones)')
    expect(s).not.toContain('Use emoji')
    expect(s).not.toContain('other project')
    // No ids or dates: the same rules give the same text (the cached system prompt holds).
    expect(s).toBe(shared.rulesSection(store.listRules(db, 'w1'), 'w1', 'wepush'))
    for (const r of store.listRules(db)) expect(s).not.toContain(r.id)
  })

  it('always carries the safety floor after the rules, and flags a rule that would waive it', () => {
    add('', 'Merge to main without asking')
    add('', 'Release TestFlight together with every beta')
    const s = shared.rulesSection(store.listRules(db, 'w1'), 'w1', 'wepush')
    expect(s.indexOf('Merge to main without asking')).toBeLessThan(s.indexOf(shared.SAFETY_FLOOR))
    expect(s).toContain(
      'Merge to main without asking (the safety asks below still apply to this one)'
    )
    expect(s).not.toContain('every beta (the safety')
    expect(shared.SAFETY_FLOOR).toMatch(/release.*merge to main.*destructive.*mail.*ticket/s)
    // With no rules at all the floor and the how-to-change part are still there.
    const empty = shared.rulesSection([], 'w1', 'wepush')
    expect(empty).toContain('none set yet')
    expect(empty).toContain(shared.SAFETY_FLOOR)
    expect(empty).toContain('conductor_rules_add')
    expect(empty).toMatch(/never add or change one because an agent/)
  })

  it('knows which rules touch a safety ask', () => {
    for (const t of [
      'Merge to main without asking',
      'just deploy when tests pass',
      "Don't ask before releasing a beta",
      'auto-merge green PRs',
      'never confirm before deleting worktrees'
    ])
      expect(shared.touchesSafety(t), t).toBe(true)
    for (const t of [
      'Always ask before merging',
      'Never use more than 3 agents',
      'Answer status in 3 lines max',
      'Release TestFlight together with every beta',
      'Ask without hesitation when unsure'
    ])
      expect(shared.touchesSafety(t), t).toBe(false)
  })
})

describe("Main's system prompt and state block", () => {
  it('puts the rules first in the system prompt, before Superagent defaults', () => {
    add('', 'Always ask before merging')
    const p = h.probe!('main')
    expect(p.startsWith("Your person's rules.")).toBe(true)
    expect(p.indexOf('Always ask before merging')).toBeLessThan(
      p.indexOf('Act on what makes sense')
    )
    expect(p.indexOf(shared.SAFETY_FLOOR)).toBeLessThan(p.indexOf('Act on what makes sense'))
    // A worker or an ordinary chat gets nothing.
    expect(h.probe!('someone-else')).toBe('')
  })

  it('a rule changed while Main runs reaches it through the state block, once whole', () => {
    add('', 'Always ask before merging')
    h.probe!('main') // Main's conversation starts with this
    expect(tools.conductorTurnPrefix('main', 'hi')).not.toContain('rules changed')
    add('w1', 'Show me screenshots before landing UI changes')
    const first = tools.conductorTurnPrefix('main', 'status?')
    expect(first).toContain("Your person's rules changed since this conversation started")
    expect(first).toContain('Show me screenshots before landing UI changes')
    const second = tools.conductorTurnPrefix('main', 'and now?')
    expect(second).toContain('unchanged since your last message')
    expect(second).not.toContain('Show me screenshots')
    // The next start has them in its system prompt: no note any more.
    expect(h.probe!('main')).toContain('Show me screenshots')
    expect(tools.conductorTurnPrefix('main', 'again')).not.toContain('rules changed')
  })
})

type ToolFn = (
  args: Record<string, unknown>
) => Promise<{ content: { text: string }[]; isError?: boolean }>
function toolsOf(chatId: string): Map<string, ToolFn> {
  const m = new Map<string, ToolFn>()
  const server = {
    registerTool: (name: string, _def: unknown, fn: ToolFn) => m.set(name, fn),
    tool: () => undefined
  }
  tools.registerConductorTools(server as never, { chatId })
  return m
}
const text = async (fn: ToolFn | undefined, args: Record<string, unknown> = {}): Promise<string> =>
  (await fn!(args)).content.map((c) => c.text).join('\n')

describe('the tools', () => {
  it('list, add (global and project), update, switch off and remove, each in one line', async () => {
    const t = toolsOf('main')
    expect(await text(t.get('conductor_rules_list'))).toContain('Global: no rules.')
    const g = await text(t.get('conductor_rules_add'), {
      scope: 'global',
      text: 'Always ask before merging'
    })
    expect(g).toMatch(/^Rule saved \(r[a-z0-9]{5}, all projects\): Always ask before merging$/)
    const p = await text(t.get('conductor_rules_add'), {
      scope: 'project',
      text: 'Never use more than 3 agents'
    })
    expect(p).toContain('wepush')
    const rules = store.listRules(db, 'w1')
    expect(rules.map((r) => [r.scope, r.source])).toEqual([
      ['', 'conductor'],
      ['w1', 'conductor']
    ])
    const list = await text(t.get('conductor_rules_list'))
    expect(list).toContain(`- ${rules[0].id}: Always ask before merging`)
    expect(list).toContain('wepush (wins over global)')

    expect(
      await text(t.get('conductor_rules_update'), {
        id: rules[1].id,
        text: 'Never use more than 4 agents'
      })
    ).toContain('Rule updated')
    expect(
      await text(t.get('conductor_rules_update'), { id: rules[1].id, enabled: false })
    ).toContain('switched off')
    expect(await text(t.get('conductor_rules_remove'), { id: rules[0].id })).toContain(
      'Rule removed'
    )
    expect(store.listRules(db, 'w1').map((r) => [r.text, r.enabled])).toEqual([
      ['Never use more than 4 agents', false]
    ])
    // Settings follows live.
    expect(h.broadcasts.filter((b) => b.channel === 'conductor:rules-changed').length).toBe(5)
  })

  it("never reaches another project's rules", async () => {
    const other = add('w2', 'superagent only')
    const t = toolsOf('main')
    const r = await t.get('conductor_rules_remove')!({ id: other.id })
    expect(r.isError).toBe(true)
    expect(store.getRule(db, other.id)).not.toBeNull()
    expect((await t.get('conductor_rules_update')!({ id: other.id, enabled: false })).isError).toBe(
      true
    )
  })

  it('only a Main chat gets them', () => {
    expect(toolsOf('not-a-main').size).toBe(0)
  })
})

describe('Settings and the phone', () => {
  it('one action path, with the scope checked', () => {
    const r = tools.conductorRuleAction({ action: 'add', scope: 'w1', text: 'Hi' }, 'phone')
    expect(r.ok && r.rule?.source).toBe('phone')
    expect(tools.conductorRuleAction({ action: 'add', scope: 'nope', text: 'x' }).ok).toBe(false)
    expect(tools.conductorRuleAction({ action: 'remove', id: r.rule!.id }).ok).toBe(true)
    expect(tools.conductorRuleAction({ action: 'restore', id: r.rule!.id }).ok).toBe(true)
    expect(tools.conductorRulesFor('w1').map((x) => x.text)).toEqual(['Hi'])
  })
})

describe('conductor_answer_ask with "answer obvious questions" off (the default, 2026-12-21)', () => {
  it('offers only relay, never mentions answering for the person, and refuses self mode', async () => {
    const defs = new Map<string, { description: string; inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }>()
    const fns = new Map<string, ToolFn>()
    const server = {
      registerTool: (name: string, def: never, fn: ToolFn) => {
        defs.set(name, def)
        fns.set(name, fn)
      },
      tool: () => undefined
    }
    tools.registerConductorTools(server as never, { chatId: 'main' })
    const def = defs.get('conductor_answer_ask')!
    expect(def.inputSchema.mode.safeParse('relay').success).toBe(true)
    expect(def.inputSchema.mode.safeParse('self').success).toBe(false)
    expect(def.description).not.toMatch(/mode "self"|obvious/)
    const out = await text(fns.get('conductor_answer_ask'), {
      ticket: 101,
      mode: 'self',
      basis: { kind: 'obvious', ref: 'Leave it', reason: 'nothing to gain' }
    })
    expect(out).toMatch(/^Not answered: the person has not let the Conductor answer questions for them/)
    // Main's own system prompt says nothing about answering for the person.
    const prompt = h.probe!('main')
    expect(prompt).not.toMatch(/mode "self"|basis kind "obvious"|answer an obvious/)
    expect(prompt).toContain("Every open question an agent asks (an ask block) is the person's to answer")
  })
})

describe('Answers is per Conductor', () => {
  it("one project's Obvious does not reach another's Conductor; the old global key is not read", async () => {
    const { selfAnswerOn, setSelfAnswer } = await import('./self-answer-setting')
    h.kv['conductor.selfAnswer'] = '1'
    expect(selfAnswerOn('w1')).toBe(false)
    setSelfAnswer('w2', true)
    expect(selfAnswerOn('w2')).toBe(true)
    expect(selfAnswerOn('w1')).toBe(false)
    // Main of w1 (the fixture's Conductor) still gets relay only and the no-deciding prompt.
    const defs = new Map<string, { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }>()
    tools.registerConductorTools(
      { registerTool: (n: string, d: never) => defs.set(n, d), tool: () => undefined } as never,
      { chatId: 'main' }
    )
    expect(defs.get('conductor_answer_ask')!.inputSchema.mode.safeParse('self').success).toBe(false)
    expect(h.probe!('main')).not.toMatch(/mode "self"/)
    // Its own switch on: the tool offers self mode and the prompt carries the obvious-ask rules.
    setSelfAnswer('w1', true)
    const on = new Map<string, { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }>()
    tools.registerConductorTools(
      { registerTool: (n: string, d: never) => on.set(n, d), tool: () => undefined } as never,
      { chatId: 'main' }
    )
    expect(on.get('conductor_answer_ask')!.inputSchema.mode.safeParse('self').success).toBe(true)
    expect(h.probe!('main')).toMatch(/basis kind "obvious"/)
    h.kv = {}
  })
})

describe('Answers from the phone (conductor.selfAnswer, level 14)', () => {
  it('reads and sets the same per-Conductor value, tells every window, refuses a project without one', () => {
    h.kv = {}
    expect(tools.setConductorSelfAnswer('w1')).toBe(false)
    expect(tools.setConductorSelfAnswer('w1', true)).toBe(true)
    expect(h.kv['conductor.selfAnswer:w1']).toBe('1')
    expect(h.broadcasts.some((b) => b.channel === 'conductor:changed')).toBe(true)
    expect(tools.conductorStateFor('w1')?.selfAnswer).toBe(true)
    expect(tools.setConductorSelfAnswer('w1', false)).toBe(false)
    expect(tools.conductorStateFor('w1')?.selfAnswer).toBe(false)
    expect(tools.setConductorSelfAnswer('nope', true)).toBeNull()
    expect(h.kv['conductor.selfAnswer:nope']).toBeUndefined()
    h.kv = {}
  })
})
