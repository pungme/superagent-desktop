import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, expect, it, vi } from 'vitest'

/**
 * An incognito chat's name (often the person's first words) stays out of what a Conductor, another agent, git or
 * the project's memory gets, on the real store and real git. The ordinary chat beside it is named as before.
 */
const h = vi.hoisted(() => ({ dir: '', ipc: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.0', on: () => undefined, whenReady: () => new Promise(() => undefined) },
  ipcMain: { handle: (n: string, f: (...a: unknown[]) => unknown) => h.ipc.set(n, f), on: () => undefined },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  powerMonitor: { on: () => undefined }, shell: {}, nativeImage: {}, dialog: {}, webContents: {}
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined, workspaceIdFromPane: (p: string) => p.split('::')[0] }))
vi.mock('./transcripts', async (orig) => ({
  ...(await orig<typeof import('./transcripts')>()),
  initTranscripts: () => undefined, transcriptRequest: async () => undefined, readTranscript: () => '[]'
}))
h.dir = mkdtempSync(join(tmpdir(), 'cove-incog-names-'))
vi.stubEnv('HOME', join(h.dir, 'home'))
vi.stubEnv('COVE_USER_DATA', h.dir)

const store = await import('./store')
const { simWhose } = await import('./conductor-tools')
const { connectChat, enableConductor } = await import('./conductor-store')
const { registerChatCopyIpc } = await import('./chat-copy')
const { chatForOthers } = await import('./incognito-ids')
store.initStore()
afterAll(() => {
  store.getDb().close()
  vi.unstubAllEnvs()
  rmSync(h.dir, { recursive: true, force: true })
})

const proj = join(h.dir, 'proj')
mkdirSync(proj)
const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' })
git(proj, 'init', '-q', '-b', 'main')
git(proj, 'config', 'core.autocrlf', 'false')
git(proj, 'config', 'user.name', 't')
git(proj, 'config', 'user.email', 't@example.com')
writeFileSync(join(proj, '.gitignore'), '.worktrees\n')
git(proj, 'add', '.')
git(proj, 'commit', '-qm', 'first')

const ws = store.createWorkspace(store.createGroup('G'), 'Shop', proj)
enableConductor(store.getDb(), ws, { makeMain: () => store.createChat(ws) })
const plain = store.createChat(ws)
const secret = store.createChat(ws, undefined, true)
store.setChatTitle(plain, 'Garden plans')
store.setChatTitle(secret, 'Wexlobrand clinic')

it('a Conductor reads that an incognito chat holds the simulator, not its name', () => {
  expect(store.getChat(secret)?.title).toBe('Wexlobrand clinic')
  const whose = simWhose(ws)
  expect(whose(secret)).toEqual({ name: 'an incognito chat', own: false })
  expect(whose(plain)).toEqual({ name: 'the person\'s chat "Garden plans"', own: false })
})

it('it is never connected to a Conductor, which would write its name and task down', () => {
  expect(connectChat(store.getDb(), ws, secret)).toBeNull()
  expect(store.getDb().prepare('SELECT conductorParentId AS p FROM chats WHERE id = ?').get(secret)).toEqual({ p: null })
  expect(connectChat(store.getDb(), ws, plain)).toBeGreaterThan(0)
})

it('another chat’s agent gets the row without the name', () => {
  expect(chatForOthers(store.getChat(secret))?.title).toBe('An incognito chat')
  expect(chatForOthers(store.getChat(plain))).toEqual(store.getChat(plain))
  expect(chatForOthers(undefined)).toBeUndefined()
})

it('keeping its changes makes a commit without the name', async () => {
  registerChatCopyIpc()
  for (const [chat, name] of [[secret, 'Wexlobrand clinic'], [plain, 'Garden plans']]) {
    const wt = join(proj, '.worktrees', chat)
    git(proj, 'worktree', 'add', '-q', '-b', `superagent/${chat}`, wt)
    writeFileSync(join(wt, `${chat}.txt`), 'work\n')
    const r = (await h.ipc.get('worktree:merge')!({}, proj, wt, name, chat)) as { ok: boolean }
    expect(r).toMatchObject({ ok: true })
  }
  const log = git(proj, 'log', '--all', '--format=%B')
  expect(log).toContain('Garden plans')
  expect(log).toContain('Keep chat changes')
  expect(log).not.toContain('Wexlobrand')
  expect(readFileSync(join(proj, `${secret}.txt`), 'utf8')).toBe('work\n')
})
