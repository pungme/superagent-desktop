import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * conductor_hand_to_project: the person's message (and pictures) in one Conductor goes to another
 * project's Conductor as their own words, at once, with no card; refused for no such project, a
 * project with no Conductor, this project, no recent person message, or one that was handed over.
 */
const h = vi.hoisted(() => ({
  db: null as unknown,
  events: new Map<string, { ts: number; data: string }[]>(),
  sends: [] as { chatId: string; text: string; images: { mediaType: string; data: string }[] }[]
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  app: { getPath: () => tmpdir() }
}))
vi.mock('./session-git', () => ({
  cachedGit: () => ({}),
  freshGit: async () => ({}),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./dot-projects', () => ({
  allProjects: () => [
    { id: 'w1', name: 'superagent', kind: 'local', path: '' },
    { id: 'w2', name: 'opencrew', kind: 'local', path: '' },
    { id: 'w3', name: 'notes', kind: 'local', path: '' },
    { id: 'w4', name: 'opencrew-old', kind: 'local', path: '' }
  ]
}))
vi.mock('./companion/rpc', () => ({
  askFromDot: async (chatId: string, text: string) => {
    h.sends.push({ chatId, text, images: [] })
    return { ok: true }
  },
  sendFromCard: async (
    chatId: string,
    text: string,
    images: { mediaType: string; data: string }[]
  ) => {
    h.sends.push({ chatId, text, images })
    return { ok: true }
  }
}))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: () => ({ cwd: '/tmp/wt', title: 'x' }),
  getWorkspace: (id: string) =>
    ({ w1: { name: 'superagent', path: '' }, w2: { name: 'opencrew', path: '' } })[id] ?? null,
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: (chatId: string) => h.events.get(chatId) ?? [],
  openCards: () => []
}))

const tools = await import('./conductor-tools')
const { enableConductor } = await import('./conductor-store')

type ToolFn = (
  args: Record<string, unknown>
) => Promise<{ content: { text: string }[]; isError?: boolean }>
function hand(): ToolFn {
  const m = new Map<string, ToolFn>()
  tools.registerConductorTools(
    {
      registerTool: (name: string, _d: unknown, fn: ToolFn) => m.set(name, fn),
      tool: () => undefined
    } as never,
    { chatId: 'main1' }
  )
  return m.get('conductor_hand_to_project')!
}
const call = async (args: Record<string, unknown>): Promise<{ text: string; error: boolean }> => {
  const r = await hand()(args)
  return { text: r.content.map((c) => c.text).join('\n'), error: !!r.isError }
}
const person = (text: string, ago = 30_000): void => {
  h.events.set('main1', [{ ts: Date.now() - ago, data: JSON.stringify({ kind: 'user', text }) }])
}

beforeEach(() => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1'), ('w2'), ('w3'), ('w4');
    INSERT INTO chats (id, workspaceId, updatedAt) VALUES ('main1', 'w1', 1), ('main2', 'w2', 1), ('main4', 'w4', 1);
  `)
  h.db = db
  enableConductor(db, 'w1', { makeMain: () => 'main1' })
  enableConductor(db, 'w2', { makeMain: () => 'main2' })
  enableConductor(db, 'w4', { makeMain: () => 'main4' })
  h.sends = []
  h.events.clear()
})

describe('conductor_hand_to_project', () => {
  it("hands the person's words and picture to the other project's Main, marked, with no card", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superagent-pasted-'))
    const pic = join(dir, 'superagent-pasted', 'paste-1.png')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'superagent-pasted'))
    writeFileSync(pic, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    person(`why is this not centered\n[The user attached an image: ${pic}]`)
    const r = await call({
      project: 'opencrew',
      text: 'why is this not centered',
      images: [pic, '/etc/secret.png']
    })
    expect(r.error).toBe(false)
    expect(r.text).toMatch(/^Handed to opencrew's Conductor with the picture\./)
    expect(r.text).toContain('Not attached: /etc/secret.png')
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0].chatId).toBe('main2')
    expect(h.sends[0].text).toBe('[From the superagent Conductor]\n\nwhy is this not centered')
    expect(h.sends[0].images).toHaveLength(1)
    expect(h.sends[0].images[0].mediaType).toBe('image/png')
  })

  it('finds the project loosely and refuses clearly otherwise', async () => {
    person('the site is old')
    expect((await call({ project: 'Open Crew', text: 'the site is old' })).error).toBe(false)
    expect(h.sends[0].chatId).toBe('main2')
    const none = await call({ project: 'wepush', text: 'x' })
    expect(none.error).toBe(true)
    expect(none.text).toMatch(/No project is called "wepush"/)
    const noConductor = await call({ project: 'notes', text: 'x' })
    expect(noConductor.text).toMatch(/notes has no Conductor/)
    const self = await call({ project: 'superagent', text: 'x' })
    expect(self.text).toMatch(/That is this project/)
    const two = await call({ project: 'open', text: 'x' })
    expect(two.text).toMatch(/More than one project fits/)
    expect(h.sends).toHaveLength(1)
  })

  it('needs the person behind it, and never sends a handed-over message on', async () => {
    const quiet = await call({ project: 'opencrew', text: 'x' })
    expect(quiet.error).toBe(true)
    person('[From the opencrew Conductor]\n\nfix the header')
    const back = await call({ project: 'opencrew', text: 'fix the header' })
    expect(back.error).toBe(true)
    expect(back.text).toMatch(/Do not send it back/)
    expect(h.sends).toHaveLength(0)
  })
})
