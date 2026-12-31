import { generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * What a phone's call may change of a Conductor, through the real `handleRpc`, store and switch (#725's
 * review, 2026-12-28): the old unsigned Auto-allow call never allows more, a removed Conductor takes its
 * switch with it, and Pull waits for whoever works in the folder.
 */
const h = vi.hoisted(() => ({ dir: '', ipc: new Map<string, (...a: unknown[]) => unknown>(), working: new Set<string>() }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: () => h.dir,
      getVersion: () => '0.0.0',
      isPackaged: false,
      whenReady: () => new Promise(() => undefined)
    }),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (t: string) => Buffer.from(t, 'utf8'),
      decryptString: (b: Buffer) => b.toString('utf8')
    },
    ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void h.ipc.set(c, f), on: () => undefined },
    BrowserWindow: { getAllWindows: () => [] },
    nativeImage: {},
    shell: {},
    dialog: {},
    powerMonitor: new EventEmitter()
  }
})
// Its worker thread is a built file.
vi.mock('../transcripts', async (actual) => ({
  ...(await actual<object>()),
  initTranscripts: () => undefined,
  transcriptRequest: async () => undefined
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const store = await import('../store')
const { handleRpc } = await import('./rpc')
const { enrollApprovalKey, approvalKeyOf } = await import('./devices')
const tools = await import('../conductor-tools')
const { AUTO_ALLOW_KEEP_KEY } = await import('../../shared/auto-allow')

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' })
let n = 0
let ws = ''
let proj = ''
const state = (): object => tools.autoAllowState(ws)
const start = async (on: boolean, keep: boolean): Promise<void> => void (await tools.setAutoAllow(ws, on, keep))
const old = (p: object, phone: string): ReturnType<typeof handleRpc> =>
  handleRpc('conductor.autoAllow', { workspaceId: ws, ...p }, phone)
const project = (id: string, path: string): void => {
  const cols = store.getDb().prepare('PRAGMA table_info(workspaces)').all() as { name: string; notnull: number; dflt_value: unknown; type: string }[]
  const row: Record<string, unknown> = { id, path, name: id }
  for (const c of cols)
    if (!(c.name in row) && c.notnull && c.dflt_value === null) row[c.name] = /INT|REAL/i.test(c.type) ? 1 : c.name === 'groupId' ? group() : 'app'
  const k = Object.keys(row)
  store.getDb().prepare(`INSERT INTO workspaces (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((x) => row[x]))
}
const group = (): string => (store.getDb().prepare('SELECT id FROM groups LIMIT 1').get() as { id: string }).id

beforeAll(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'conductor-switches-')))
  await store.registerStoreIpc()
  store.ensureDesktopWorkspace()
  tools.registerConductorIpc()
  tools.setGeneratingProbe((id) => h.working.has(id))
  for (const id of ['no-key', 'has-key'])
    store.getDb().prepare("INSERT INTO devices (id, name, secret, tokenHash, createdAt) VALUES (?, ?, x'00', '', 1)").run(id, id)
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  enrollApprovalKey('has-key', (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-65).toString('base64'))
  expect([approvalKeyOf('no-key'), approvalKeyOf('has-key')]).toEqual([null, expect.any(String)])
})
afterAll(async () => {
  // A git read's news waits 200 ms: it must not look for its project in a closed database.
  ;(await import('../session-git')).setGitUpdateHandler(null)
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
beforeEach(async () => {
  h.working.clear()
  ws = `w${++n}`
  proj = join(h.dir, ws)
  mkdirSync(proj)
  project(ws, proj)
  expect(await handleRpc('conductor.enable', { workspaceId: ws }, 'has-key')).toMatchObject({ ok: true })
})

describe.each(['no-key', 'has-key'])('the old unsigned Auto-allow call, from a phone with %s', (phone) => {
  const refused = { ok: false, error: { code: 'unavailable', message: 'Update Superagent on this device, or turn it on at your Mac' } }
  it.each([
    ['on, while off', [false, false], { on: true }],
    ['on and kept, both at once', [false, false], { on: true, keep: true }],
    ['on without keeping, while off', [false, false], { on: true, keep: false }],
    ['kept, while on until a restart', [true, false], { on: true, keep: true }]
  ] as const)('refuses %s, and nothing changes', async (_w, [on, keep], call) => {
    await start(on, keep)
    expect(await old(call, phone)).toEqual(refused)
    expect(state()).toEqual({ on, keep })
  })
  it.each([
    ['off', [true, true], { on: false }, { on: false, keep: false }],
    ['off, with keep asked in the same call', [true, false], { on: false, keep: true }, { on: false, keep: false }],
    ['ending with a restart', [true, true], { on: true, keep: false }, { on: true, keep: false }],
    ['what is so already', [true, true], { on: true, keep: true }, { on: true, keep: true }],
    ['on again, which says nothing of keeping', [true, false], { on: true }, { on: true, keep: false }]
  ] as const)('lets %s through', async (_w, [on, keep], call, then) => {
    await start(on, keep)
    expect(await old(call, phone)).toEqual({ ok: true, result: then })
    expect(state()).toEqual(then)
  })
})

describe('the card of the signed call', () => {
  it('names the folder, which a project’s name cannot stand in for', async () => {
    store.getDb().prepare('UPDATE workspaces SET name = ? WHERE id = ?').run('api\n\nFolder: /elsewhere', ws)
    const r = (await handleRpc('agents.autoAllowRule' as never, { workspaceId: ws, on: true, keep: false }, 'has-key')) as {
      result: { ask: { title: string; command: string } }
    }
    expect(r.result.ask.command.split('\n')[0]).toBe(`Folder: ${proj}`)
    expect(r.result.ask.command.match(/^Folder:/gm)).toHaveLength(1)
    expect(r.result.ask.title).not.toContain('\n')
    expect(state()).toEqual({ on: false, keep: false })
  })
})

describe('a removed Conductor', () => {
  it('takes its kept Auto-allow with it: a new one there, and Undo, start with it off', async () => {
    await start(true, true)
    expect(await handleRpc('conductor.remove', { workspaceId: ws }, 'no-key')).toMatchObject({ ok: true })
    expect(state()).toEqual({ on: false, keep: false })
    expect(store.kvGet(AUTO_ALLOW_KEEP_KEY) ?? '').not.toContain(`"${ws}"`)
    expect(await handleRpc('conductor.restore', { workspaceId: ws }, 'no-key')).toMatchObject({ ok: true, result: { restored: true } })
    expect(state()).toEqual({ on: false, keep: false })
    await handleRpc('conductor.remove', { workspaceId: ws }, 'no-key')
    await handleRpc('conductor.enable', { workspaceId: ws }, 'no-key')
    expect(state()).toEqual({ on: false, keep: false })
  })
  it('one removed by an older Superagent is cleared at the next start, and the others stay', () => {
    store.kvSet(AUTO_ALLOW_KEEP_KEY, JSON.stringify(['gone', ws]))
    tools.registerConductorIpc()
    expect(tools.autoAllowState('gone')).toEqual({ on: false, keep: false })
    expect(state()).toEqual({ on: true, keep: true })
    expect(JSON.parse(store.kvGet(AUTO_ALLOW_KEEP_KEY)!)).toEqual([ws])
  })
})

describe('Pull', () => {
  it('waits, in words, while a chat works in that folder, and not for one in a copy of its own', async () => {
    const origin = join(h.dir, `${ws}-origin.git`)
    const other = join(h.dir, `${ws}-other`)
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    execFileSync('git', ['clone', '-q', origin, other])
    git(other, 'checkout', '-q', '-b', 'main')
    writeFileSync(join(other, 'a.txt'), 'a\n')
    git(other, 'add', '.')
    git(other, 'commit', '-qm', 'one')
    git(other, 'push', '-q', '-u', 'origin', 'main')
    execFileSync('git', ['clone', '-q', origin, proj])
    writeFileSync(join(other, 'a.txt'), 'b\n')
    git(other, 'commit', '-qam', 'two')
    git(other, 'push', '-q', 'origin', 'main')
    git(proj, 'fetch', '-q')
    const copy = join(h.dir, `${ws}-copy`)
    git(proj, 'worktree', 'add', '-q', '-b', 'side', copy)
    const main = tools.conductorChatOf(ws)!
    store.setChatCwd(main, proj)
    const { freshGit } = await import('../session-git')
    await vi.waitFor(async () => expect((await freshGit(proj)).behind).toBe(1), { timeout: 20_000 })

    const plain = store.createChat(ws)
    store.setChatTitle(plain, 'Tidy the header')
    store.getDb().prepare('UPDATE chats SET cwd = NULL WHERE id = ?').run(plain)
    h.working.add(plain)
    const pull = (): ReturnType<typeof handleRpc> => handleRpc('agents.pullMain' as never, { workspaceId: ws }, 'has-key')
    const words = expect.stringMatching(/^Tidy the header is working in this folder.*Nothing was changed\. Pull when it is finished\.$/)
    expect(await pull()).toEqual({ ok: false, error: { code: 'unavailable', message: words } })
    // The Mac's own button is the same call.
    expect(await h.ipc.get('conductor:pull-main')!({}, ws)).toEqual({ ok: false, error: words })
    expect(git(proj, 'log', '-1', '--format=%s').trim()).toBe('one')

    h.working.clear()
    const elsewhere = store.createChat(ws, copy)
    h.working.add(elsewhere)
    expect(await pull()).toEqual({ ok: true, result: {} })
    expect(git(proj, 'log', '-1', '--format=%s').trim()).toBe('two')
  })
})

describe('what waits for the person, on the phone (level 18)', () => {
  it('is all of it, the Conductor’s own request too, and only for a phone that asks for it', async () => {
    const { hookBus } = await import('../hooks')
    tools.watchConductor(new EventEmitter(), hookBus)
    const main = tools.conductorChatOf(ws)!
    const get = async (p: object = {}): Promise<{ decisions?: { v: number; open: { id: string; chatId: string; main?: true }[] } }> =>
      ((await handleRpc('conductor.get', { workspaceId: ws, ...p }, 'no-key')) as { result: object }).result
    expect(await get()).not.toHaveProperty('decisions')
    expect((await get({ decisions: 1 })).decisions).toEqual({ v: 1, open: [] })
    for (const requestId of ['gate-a', 'gate-b'])
      hookBus.emit('approval', { requestId, sessionId: main, preview: 'ls', toolName: 'Bash', workspaceId: ws, kind: 'permission' })
    expect((await get({ decisions: 1 })).decisions!.open.map((x) => [x.id, x.chatId, x.main])).toEqual([
      ['a:gate-a', main, true],
      ['a:gate-b', main, true]
    ])
    expect(await get()).not.toHaveProperty('decisions')
    hookBus.emit('approval-end', { requestId: 'gate-a', sessionId: main, outcome: 'denied', by: 'desktop' })
    expect((await get({ decisions: 1 })).decisions!.open.map((x) => x.id)).toEqual(['a:gate-b'])
  })
})
