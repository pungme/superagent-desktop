import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** What Auto picked, on the real store (only the transcripts, a worker of the build, are stood in for): kept when the chat goes to another agent and back, and copied. */
const h = vi.hoisted(() => ({ dir: '', items: new Map<string, unknown[]>() }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.0', on: () => undefined },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./transcripts', async (orig) => ({
  ...(await orig<typeof import('./transcripts')>()),
  initTranscripts: () => undefined,
  readTranscript: (id: string) => JSON.stringify(h.items.get(id) ?? [])
}))
vi.mock('./claude/models', () => ({
  cachedClaudeModels: () => [
    { id: '', label: 'Default', hint: '' },
    { id: 'opus', label: 'Opus 5.6', hint: '' },
    { id: 'sonnet', label: 'Sonnet 5.6', hint: '' },
    { id: 'haiku', label: 'Haiku 5.5', hint: '' }
  ]
}))
h.dir = mkdtempSync(join(tmpdir(), 'cove-auto-switch-'))

const store = await import('./store')
const { autoPickOf, noteAutoMessage, resolveAuto } = await import('./auto-model')

const said = (role: string, text: string): unknown => ({ kind: 'msg', msg: { id: text, role, text } })
let chat = ''
/** As the pickers do it: the thread and pick swap, then the chat's agent is written. */
const moveTo = (to: 'claude' | 'codex'): void => {
  store.swapAgentSession(chat, to)
  store.setChatProvider(chat, to)
}

describe('Auto across agents and copies', () => {
  let project = ''
  beforeAll(() => {
    store.initStore()
    project = store.createWorkspace(store.createGroup('Work'), 'demo', h.dir)
  })
  afterAll(() => {
    store.getDb().close()
    rmSync(h.dir, { recursive: true, force: true })
  })
  beforeEach(() => {
    chat = store.createChat(project)
    store.setChatProvider(chat, 'claude')
    store.setChatModel(chat, 'auto')
    h.items.set(chat, [said('user', 'Add a filter to the list')])
    expect(resolveAuto(chat)).toMatchObject({ id: 'sonnet', level: 'normal' })
    h.items.get(chat)!.push(said('assistant', 'Done'))
  })

  it.each([
    ['with a model picked there', 'gpt-5.6-codex'],
    ['with none picked there', null]
  ])('goes to Codex and back, %s', (_name, codexModel) => {
    moveTo('codex')
    expect(store.getChatModel(chat)).toBeNull()
    if (codexModel) store.setChatModel(chat, codexModel)
    moveTo('claude')
    expect(store.getChatModel(chat)).toBe('auto')
    expect(resolveAuto(chat)).toMatchObject({ id: 'sonnet', label: 'Sonnet 5.6', level: 'normal' })
    // And it still moves up when the work is stuck.
    noteAutoMessage(chat, 'it is still broken')
    noteAutoMessage(chat, 'same error again')
    expect(autoPickOf(chat)?.id).toBe('opus')
    moveTo('codex')
    moveTo('claude')
    expect(resolveAuto(chat)?.id).toBe('opus')
  })

  it('a duplicate goes on with the pick, and then has its own', () => {
    const copy = store.createChat(project)
    store.copyChatModel(chat, copy)
    expect(store.getChatModel(copy)).toBe('auto')
    expect(resolveAuto(copy)).toMatchObject({ id: 'sonnet', level: 'normal' })
    store.setChatModel(copy, 'opus')
    expect(autoPickOf(copy)).toBeNull()
    expect(autoPickOf(chat)?.id).toBe('sonnet')
  })

  it('a Codex model left as the pick by 2.1.37-beta.18 is ignored and the task judged again', () => {
    store.kvSet(
      `model.auto.pick:${chat}`,
      JSON.stringify({ id: 'gpt-5.6-codex', label: 'gpt-5.6-codex', level: null, why: 'kept' })
    )
    store.kvSet(`model.auto.from:${chat}`, 'gpt-5.6-codex')
    expect(autoPickOf(chat)).toBeNull()
    expect(resolveAuto(chat)).toMatchObject({ id: 'sonnet', level: 'normal' })
  })

  it('a pick by hand on Claude still forgets Auto', () => {
    store.setChatModel(chat, 'opus')
    moveTo('codex')
    moveTo('claude')
    expect(store.getChatModel(chat)).toBe('opus')
    expect(autoPickOf(chat)).toBeNull()
  })
})
