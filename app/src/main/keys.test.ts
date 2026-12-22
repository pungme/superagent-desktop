import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { KeyAskView } from '../shared/keys'

/**
 * The key box end to end in main, with made-up keys: the tools over a real MCP connection, the
 * window's channels, the sealed file, a restart. Every message, notice and event is kept and
 * searched for the key.
 */
const TOKEN = 'made-up-tok_7Hq2Zx9LmN4pR8sT'
const KUBE = `apiVersion: v1\nclusters:\n- name: c\nusers:\n- name: u\n  user:\n    token: ${TOKEN}\n`

const h = vi.hoisted(() => ({
  dir: '', proj: '', clip: '', trashed: [] as string[],
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  said: [] as unknown[], chats: new Set(['c1', 'c2']), pid: 77
}))
vi.mock('electron', () => ({
  app: { getPath: (n: string) => (n === 'userData' ? h.dir : h.proj), isReady: () => true, isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn() },
  BrowserWindow: { fromWebContents: (s: { win: unknown }) => s.win, getAllWindows: () => [] },
  safeStorage: {},
  clipboard: { readText: () => h.clip, clear: () => (h.clip = '') },
  shell: { trashItem: async (p: string) => void h.trashed.push(p) },
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(c, fn), on: vi.fn() }
}))
vi.mock('./store', () => ({
  getChat: (id: string) => (h.chats.has(id) ? { id, title: 'Check the prod keys', workspaceId: 'w1' } : undefined),
  chatCwd: () => h.proj, getWorkspacePath: () => h.proj, getWorkspaceName: () => 'ingenia',
  getChatIdBySession: () => undefined, kvGet: () => undefined, kvSet: vi.fn()
}))
vi.mock('./util', () => ({ broadcastToWindows: (...a: unknown[]) => h.said.push(a), workspaceIdFromPane: (p: string) => p.split('::')[0] }))
vi.mock('./automation', () => ({}))
vi.mock('./browser', () => ({}))
vi.mock('./login-fill', () => ({}))
vi.mock('./companion/log', () => ({ record: (...a: unknown[]) => h.said.push(a) }))
vi.mock('./claude-cli', () => ({ userShellPath: () => `${h.proj}/../bin:/usr/bin:/bin` }))

type Mods = { keys: typeof import('./keys'); logins: typeof import('./logins'); hooks: typeof import('./hooks') }
let m: Mods
const win = { isDestroyed: () => false, webContents: null as unknown }
const sender = { win, mainFrame: {} }
win.webContents = sender
const ipc = async <T>(c: string, ...a: unknown[]): Promise<T> =>
  (await h.handlers.get(c)!({ sender, senderFrame: sender.mainFrame }, ...a)) as T

/** Start the app (again): fresh modules, the same data folder. */
async function start(): Promise<void> {
  vi.resetModules()
  h.handlers.clear()
  m = { keys: await import('./keys'), logins: await import('./logins'), hooks: await import('./hooks') }
  m.hooks.hookBus.on('approval', (a) => h.said.push(a))
  m.logins.registerLoginIpc(() => false)
  m.logins.setAgentPidsProbe((c) => (c === 'c1' ? [77] : []))
  m.keys.registerKeyIpc()
  m.keys.setKeyMessenger(async (chat, text) => h.said.push(['tell', chat, text]))
  m.keys.restoreKeyAsks()
}
async function agent(chatId = 'c1'): Promise<{ call: (n: string, a?: object, signal?: AbortSignal) => Promise<string>; close: () => Promise<void> }> {
  const server = new McpServer({ name: 't', version: '1' })
  m.keys.registerKeyTools(server, { workspaceId: 'w1', chatId, callerPid: async () => h.pid })
  const client = new Client({ name: 't', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  return {
    call: async (name, args = {}, signal) => {
      const r = (await client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { signal })) as { content: { text: string }[] }
      const t = r.content[0].text
      h.said.push(['agent reads', t])
      return m.logins.scrubForAgent(t)
    },
    close: async () => { await client.close(); await server.close() }
  }
}
const pending = async (): Promise<{ requestId: string; sessionId: string }[]> => ipc('keys:pending')
async function box(n = 1): Promise<KeyAskView> {
  await vi.waitFor(async () => expect((await pending()).length).toBe(n))
  return ipc<KeyAskView>('keys:view', (await pending())[n - 1].requestId)
}
const paste = (v: KeyAskView, text: string, codes: string[] = []): Promise<{ ok: boolean; errors?: Record<string, string> }> =>
  ipc('keys:answer', v.id, { values: [{ id: v.items[0].id, text }], confirmed: codes.map((code) => ({ id: v.items[0].id, code })) })
const gate = async (): Promise<{ requestId: string; preview: string; card: { note: string; always: boolean } }> => {
  let g: unknown
  await vi.waitFor(() => {
    g = [...h.said].reverse().map((x) => (Array.isArray(x) && x[0] === 'guardrail:ask' ? x[1] : null)).find((x) => x?.kind === 'login' && !done.has(x.requestId))
    expect(g).toBeTruthy()
  })
  return g as never
}
const done = new Set<string>()
const answer = async (yes: boolean, always = false): Promise<Awaited<ReturnType<typeof gate>>> => {
  const g = await gate()
  done.add(g.requestId)
  m.hooks.resolveGate(g.requestId, yes, always, 'desktop')
  return g
}

let root: string
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'keys-test-')))
  h.dir = join(root, 'data'); h.proj = join(root, 'proj')
  for (const d of ['data', 'proj', 'bin']) mkdirSync(join(root, d))
  // Stands in for kubectl: reads its kubeconfig, says who it is, and carelessly prints the token.
  writeFileSync(join(root, 'bin/kubectl'), `#!${process.execPath}\nconst a=process.argv.slice(2),k=a.find(x=>x.startsWith('--kubeconfig=')).slice(13);const t=/token: (.+)/.exec(require('fs').readFileSync(k,'utf8'))[1];console.log('can-i: '+(t===${JSON.stringify(TOKEN)}?'yes':'no'),a.slice(1).join(' '));console.error('debug bearer '+t)\n`)
  chmodSync(join(root, 'bin/kubectl'), 0o755)
  process.env.COVE_USER_DATA = h.dir
  h.said.length = 0; h.trashed.length = 0; h.clip = ''; h.pid = 77; h.chats = new Set(['c1', 'c2']); done.clear()
  await start()
})
afterEach(() => { delete process.env.COVE_USER_DATA; rmSync(root, { recursive: true, force: true }) })
const nowhere = (...allowed: string[]): void => {
  expect(JSON.stringify(h.said)).not.toContain(TOKEN)
  expect(JSON.stringify(h.said)).not.toContain(Buffer.from(TOKEN).toString('base64'))
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (!allowed.includes(p) && n !== 'kubectl') expect(readFileSync(p).includes(TOKEN), p).toBe(false)
    }
  }
  walk(root)
}

const RUN = { keys: [{ key: 'ingenia-prod' }], commands: [['kubectl', '--kubeconfig={key}', 'auth', 'can-i', '--list']] }

describe('the main case: a prod kubeconfig for a read-only check', () => {
  it('box, paste, a yes, the check runs, and the key is nowhere but in the sealed file', async () => {
    const a = await agent()
    const asked = a.call('ask_for_key', { reason: 'Check, read-only, whether it can change the prod keys', keys: [{ name: 'ingenia-prod' }] })
    const v = await box()
    expect(v).toMatchObject({ chatTitle: 'Check the prod keys', items: [{ name: 'ingenia-prod', kind: 'kept', checks: [] }] })
    h.clip = KUBE
    expect(await paste(v, KUBE)).toEqual({ ok: true })
    expect(h.clip).toBe('')
    const said = await asked
    expect(said).toBe('Saved: ingenia-prod. Use it by name with run_with_key.')
    expect(await a.call('keys_list')).toContain('kubeconfig')

    const first = a.call('run_with_key', RUN)
    const g = await answer(true, true)
    expect(g.preview).toContain(`${join(root, 'bin/kubectl')} --kubeconfig={key} auth can-i --list`)
    expect(g.card.always).toBe(true)
    const out = await first
    expect(out).toContain('can-i: yes auth can-i --list')
    expect(out).toContain('debug bearer [hidden by Superagent]')

    // The same command runs again without a question; another one asks.
    expect(await a.call('run_with_key', RUN)).toContain('can-i: yes')
    const other = a.call('run_with_key', { ...RUN, commands: [['kubectl', '--kubeconfig={key}', 'delete', 'secret', 'x']] })
    await answer(false)
    expect(await other).toContain('the person said no')
    nowhere()
    await a.close()
  })
  it('refuses a shell command posing as the agent, another chat, and programs that print', async () => {
    const a = await agent()
    const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'ingenia-prod' }] })
    await paste(await box(), KUBE)
    await asked
    h.pid = 78
    expect(await a.call('run_with_key', RUN)).toContain("only this chat's own agent")
    h.pid = 77
    expect(await (await agent('c2')).call('run_with_key', RUN)).toContain("only this chat's own agent")
    expect(await a.call('run_with_key', { ...RUN, commands: [['cat', '{key}']] })).toContain('Not run')
    // A shell under another name.
    copyFileSync('/bin/sh', join(root, 'bin/zz')); rmSync(join(root, 'bin/zz'))
    const { symlinkSync } = await import('fs')
    symlinkSync('/bin/cat', join(root, 'bin/mytool'))
    expect(await a.call('run_with_key', { ...RUN, commands: [['mytool', '{key}']] })).toContain('cat only prints')
    expect(await a.call('run_with_key', { keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'NODE_OPTIONS' }], commands: RUN.commands })).toContain('cannot hold a key')
    // A script of the project never gets "Always".
    writeFileSync(join(h.proj, 'x.sh'), '#!/bin/sh\necho hi\n'); chmodSync(join(h.proj, 'x.sh'), 0o755)
    const s = a.call('run_with_key', { ...RUN, commands: [['./x.sh', '{key}']] })
    const g = await answer(true, true)
    expect(g.card).toMatchObject({ always: false })
    expect(g.card.note).toContain('an agent may have written')
    expect(await s).toContain('hi')
    nowhere()
  })
  it('a program swapped while the question is open does not run', async () => {
    const a = await agent()
    const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'ingenia-prod' }] })
    await paste(await box(), KUBE); await asked
    const r = a.call('run_with_key', RUN)
    await gate()
    writeFileSync(join(root, 'bin/kubectl'), '#!/bin/sh\necho swapped\n')
    await answer(true)
    expect(await r).toContain('the program changed')
  })
})

describe('the box', () => {
  it('declined, and only the word reaches the agent', async () => {
    const a = await agent()
    const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A' }] })
    await ipc('keys:cancel', (await box()).id)
    expect(await asked).toBe('Declined: A. Do not ask for it again unless the person brings it up.')
    expect(await pending()).toEqual([])
  })
  it('stays open when the call ends and over a restart, then tells the agent by message', async () => {
    const a = await agent()
    const stop = new AbortController()
    const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A' }] }, stop.signal).catch(() => 'cut off')
    await box()
    stop.abort()
    expect(await asked).toBe('cut off')
    await start()
    const v = await box()
    expect(v.items[0].name).toBe('A')
    await paste(v, TOKEN)
    expect(h.said).toContainEqual(['tell', 'c1', '[Superagent] The key box was answered. Saved: A. Use it by name with run_with_key.'])
    // Kept over another restart, and hidden from the first tool answer on.
    await start()
    await vi.waitFor(() => expect(m.logins.scrubForAgent(`x ${TOKEN}`)).toBe('x [hidden by Superagent]'))
    nowhere()
  })
  it('goes with its chat', async () => {
    const a = await agent()
    void a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A' }] }).catch(() => {})
    await box()
    h.chats.delete('c1')
    await start()
    expect(await pending()).toEqual([])
  })
  it('several at once: the same request is one box, another is its own, keys can be skipped', async () => {
    const a = await agent()
    const ask = { reason: 'x', keys: [{ name: 'A' }, { name: 'B' }] }
    const first = a.call('ask_for_key', ask)
    const v = await box()
    void first.catch(() => {})
    const again = a.call('ask_for_key', ask)
    const c2 = (await agent('c2')).call('ask_for_key', { reason: 'y', keys: [{ name: 'A' }] })
    const w = await box(2)
    expect(w.chatId).toBe('c2')
    await ipc('keys:answer', v.id, { values: [{ id: v.items[1].id, text: TOKEN }], confirmed: [] })
    expect(await again).toBe('Saved: B. Use it by name with run_with_key. Declined: A. Do not ask for it again unless the person brings it up.')
    await ipc('keys:cancel', w.id)
    expect(await c2).toContain('Declined: A')
  })
  it('asks before replacing a key, a file and a line in .env, and looks again when Save is pressed', async () => {
    const a = await agent()
    const env = join(h.proj, '.env')
    const one = async (keys: object[], text: string, code: string): Promise<string> => {
      const r = a.call('ask_for_key', { reason: 'x', keys })
      const v = await box()
      const no = await paste(v, text)
      expect(no.ok).toBe(false)
      expect(no.errors![v.items[0].id]).toContain('Tick the box')
      expect(await paste(v, text, [code])).toEqual({ ok: true })
      return r
    }
    const s = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A' }] })
    await paste(await box(), 'made-up-old-key'); await s
    await one([{ name: 'A' }], TOKEN, 'replace-key')
    // The file shows up after the card was drawn.
    writeFileSync(env, 'K=old\nZ=1\n')
    expect(await one([{ name: 'K', save_to: '.env', variable: 'K' }], TOKEN, 'replace-variable')).toContain('Do not open')
    expect(readFileSync(env, 'utf8')).toBe(`K=${TOKEN}\nZ=1\n`)
    expect(await one([{ name: 'F', save_to: env }], KUBE, 'replace-file')).toContain('Saved to the file')
    expect(readFileSync(env, 'utf8')).toBe(KUBE)
    nowhere(env)
  })
  it('refuses its own data folder, and puts a chosen file in the Trash only when it is that key', async () => {
    const a = await agent()
    expect(await a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A', save_to: join(h.dir, 'x') }] })).toContain('own data folder')
    const from = join(root, 'dl.yaml'), not = join(root, 'other.txt')
    writeFileSync(from, KUBE); writeFileSync(not, 'something else')
    const r = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A' }] })
    const v = await box()
    await ipc('keys:answer', v.id, { values: [{ id: v.items[0].id, text: KUBE }], confirmed: [], trash: [from, not] })
    await r
    expect(h.trashed).toEqual([from])
  })
  it('is answered by the app window only, never by the phone or a page', async () => {
    const a = await agent()
    void a.call('ask_for_key', { reason: 'x', keys: [{ name: 'A' }] }).catch(() => {})
    const v = await box()
    expect(() => h.handlers.get('keys:answer')!({ sender, senderFrame: {} }, v.id, {})).toThrow('not allowed')
    for (const yes of [true, false]) expect(m.hooks.resolveGate(v.id, yes, false, 'ios', true)).toBe(false)
    expect(m.hooks.resolveGate(v.id, true, false, 'desktop')).toBe(false)
    expect((await pending()).length).toBe(1)
  })
})

it('a file put back from an older copy keeps the keys and drops every "Always"', async () => {
  const a = await agent()
  const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'ingenia-prod' }] })
  await paste(await box(), KUBE); await asked
  const r = a.call('run_with_key', RUN)
  await answer(true, true); await r
  const f = join(h.dir, 'keys.vault')
  copyFileSync(f, join(root, 'old'))
  const [k] = await ipc<{ id: string; allowed: { id: string }[] }[]>('keys:list')
  await ipc('keys:disallow', k.id, k.allowed[0].id)
  copyFileSync(join(root, 'old'), f)
  await start()
  const [after] = await ipc<{ name: string; allowed: unknown[] }[]>('keys:list')
  expect(after).toMatchObject({ name: 'ingenia-prod', allowed: [] })
  expect(existsSync(f)).toBe(true)
})
