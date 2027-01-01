import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import { spawn } from 'child_process'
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
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(c, fn), on: (c: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(c, fn) }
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
vi.mock('./claude-cli', () => ({ userShellPath: () => `${h.dir.replace(/data$/, 'bin')}:/usr/bin:/bin` }))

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
  m.logins.setAgentPidsProbe((c) => (c === 'c1' ? [77] : c === 'c2' ? [88] : []))
  m.keys.registerKeyIpc()
  m.hooks.registerHookIpc(m.logins.trusted)
  m.keys.setKeyMessenger(async (chat, text) => h.said.push(['tell', chat, text]))
  ;(await import('./secure-ask')).setSecureAskMessenger(async (chat, text) => h.said.push(['tell', chat, text]))
  m.keys.restoreKeyAsks()
}
async function agent(chatId = 'c1', pid?: number): Promise<{ call: (n: string, a?: object, signal?: AbortSignal) => Promise<string>; close: () => Promise<void> }> {
  const server = new McpServer({ name: 't', version: '1' })
  m.keys.registerKeyTools(server, { workspaceId: 'w1', chatId, callerPid: async () => pid ?? h.pid })
  const client = new Client({ name: 't', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  return {
    call: async (name, args = {}, signal) => {
      const r = (await client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { signal, timeout: 9e8 })) as { content: { text: string }[] }
      const t = r.content[0].text
      h.said.push(['agent reads', t])
      return m.logins.scrubForAgent(t)
    },
    close: async () => { await client.close(); await server.close() }
  }
}
const pending = async (): Promise<{ requestId: string; sessionId: string }[]> => ipc('keys:pending')
async function box(n = 1): Promise<KeyAskView> {
  await vi.waitFor(async () => expect((await pending()).length).toBe(n), 4000)
  return ipc<KeyAskView>('keys:view', (await pending())[n - 1].requestId)
}
const paste = (v: KeyAskView, text: string, codes: string[] = []): Promise<{ ok: boolean; errors?: Record<string, string> }> =>
  ipc('keys:answer', v.id, { values: [{ id: v.items[0].id, text }], confirmed: codes.map((code) => ({ id: v.items[0].id, code })) })
const openGate = (): unknown =>
  [...h.said].reverse().map((x) => (Array.isArray(x) && x[0] === 'guardrail:ask' ? x[1] : null)).find((x) => x?.kind === 'login' && !done.has(x.requestId))
const gate = async (): Promise<{ requestId: string; preview: string; card: { note: string; says: string } }> => {
  let g: unknown
  await vi.waitFor(() => {
    g = openGate()
    expect(g).toBeTruthy()
  }, 4000)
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
  // The made-up project is in the real temp folder, and an agent writes there: its programs get no Always.
  process.env.TMPDIR = join(root, 'tmp')
  h.said.length = 0; h.trashed.length = 0; h.clip = ''; h.pid = 77; h.chats = new Set(['c1', 'c2']); done.clear()
  await start()
})
const TMP = process.env.TMPDIR
afterEach(() => { delete process.env.COVE_USER_DATA; if (TMP === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = TMP; rmSync(root, { recursive: true, force: true }) })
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

/** The system's curl can be always allowed (the stand-in kubectl is a script). Nobody listens there: it ends with 7. */
const PLAIN = { what_for: 'x', keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }], commands: [['curl', '-sS', 'http://127.0.0.1:1/a']] }
const RUN = { what_for: 'Check, read-only, what this key may change.', keys: [{ key: 'ingenia-prod' }], commands: [['kubectl', '--kubeconfig={key}', 'auth', 'can-i', '--list']] }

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
    const g = await answer(true)
    expect(g.preview).toContain(`${join(root, 'bin/kubectl')} --kubeconfig={key} auth can-i --list`)
    expect(g.preview).toContain('Runs in an empty folder')
    const out = await first
    expect(out).toContain('can-i: yes auth can-i --list')
    expect(out).toContain('debug bearer [hidden by Superagent]')

    // The very same command asks again: once is once.
    const again = a.call('run_with_key', RUN)
    await answer(true)
    expect(await again).toContain('can-i: yes')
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
    expect(await a.call('run_with_key', { what_for: 'x', keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'NODE_OPTIONS' }], commands: RUN.commands })).toContain('cannot hold a key')
    // A script of the project: said on the card.
    writeFileSync(join(h.proj, 'x.sh'), '#!/bin/sh\necho hi\n'); chmodSync(join(h.proj, 'x.sh'), 0o755)
    const s = a.call('run_with_key', { ...RUN, commands: [['./x.sh', '{key}']] })
    const g = await answer(true)
    expect(g.preview).toContain(`Runs in ${h.proj}`)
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

describe('Always allow', () => {
  const keep = async (a: Awaited<ReturnType<typeof agent>>, text = KUBE): Promise<void> => {
    const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'ingenia-prod' }] })
    const v = await box()
    await paste(v, text, v.items[0].checks.map((c) => c.code)); await asked
  }
  type Kept = { id: string; allowed?: { id: string; label: string; wide?: true }[] }[]
  /** The call stands at a card: said no to, so the next one starts clean. */
  const asks = async (r: Promise<string>): Promise<boolean> => {
    const first = await Promise.race([r.then(() => 'ran'), gate().then(() => 'card', () => 'none')])
    if (first === 'card') { await answer(false); expect(await r).toContain('the person said no') }
    return first === 'card'
  }
  /** The person's own case, 2026-12-29: a python script with a key in a variable. */
  const script = (...args: string[]): object => ({
    what_for: 'First half of the test chat.',
    keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }],
    commands: [[process.execPath, join(h.proj, 'chat/chat.js'), ...args]]
  })
  const writeScript = (): void => {
    mkdirSync(join(h.proj, 'chat'))
    writeFileSync(join(h.proj, 'chat/lib.js'), 'module.exports = 1\n')
    writeFileSync(join(h.proj, 'chat/chat.js'), "require('fs').writeFileSync(__dirname + '/out.json', String(Date.now())); console.log('said', process.argv[2], require('./lib.js'), !!process.env.API_KEY)\n")
  }

  it('exactly this command runs without a card from then on, over a restart; anything else asks', async () => {
    let a = await agent()
    await keep(a)
    const r = a.call('run_with_key', PLAIN)
    const g = (await answer(true, true)) as unknown as { card: { always: string; note: string } }
    expect(g.card.always).toContain('this exact command')
    expect(await r).toContain('ended with 7')
    expect(JSON.stringify(h.said)).toContain('from now on')
    const cards = (): number => h.said.filter((x) => Array.isArray(x) && x[0] === 'guardrail:ask' && (x[1] as { kind: string }).kind === 'login').length
    const n = cards()
    // What it is for is the agent's word and no part of the command.
    expect(await a.call('run_with_key', { ...PLAIN, what_for: 'Once more.' })).toContain('ended with 7')
    await start()
    a = await agent()
    expect(await a.call('run_with_key', PLAIN)).toContain('ended with 7')
    expect(cards()).toBe(n)
    expect(JSON.stringify(h.said)).toContain('you always allow it')

    const others = [
      { ...PLAIN, commands: [['curl', '-sS', 'http://127.0.0.1:1/b']] },
      { ...PLAIN, commands: [...PLAIN.commands, ['curl', '-sS', 'http://127.0.0.1:1/b']] },
      { ...PLAIN, keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OTHER_KEY' }] },
      { ...PLAIN, in_project: true }
    ]
    for (const o of others) expect(await asks(a.call('run_with_key', o)), JSON.stringify(o)).toBe(true)
    // Still only this chat's own agent.
    expect(await (await agent('c2')).call('run_with_key', PLAIN)).toContain("only this chat's own agent")
    nowhere()
  })

  it('an incognito chat keeps no Always: it would write its command down; one given before still counts', async () => {
    ;(await import('./incognito-ids')).noteIncognito('c1')
    const a = await agent()
    await keep(a)
    const allowed = async (): Promise<unknown[]> => (await ipc<Kept>('keys:list'))[0].allowed ?? []
    const r = a.call('run_with_key', PLAIN)
    // Also when the window answers Always all the same.
    const g = (await answer(true, true)) as unknown as { card: { always?: string; noAlways?: string } }
    expect(g.card.always).toBeUndefined()
    expect(g.card.noAlways).toContain('incognito')
    expect(await r).toContain('ended with 7')
    expect(await allowed()).toEqual([])
    expect(await asks(a.call('run_with_key', PLAIN))).toBe(true)

    // The same command in an ordinary chat of the project: kept as always, and then it counts here too.
    h.pid = 88
    const c2 = (await agent('c2')).call('run_with_key', PLAIN)
    const o = (await answer(true, true)) as unknown as { card: { always?: string } }
    expect(o.card.always).toContain('this exact command')
    expect(await c2).toContain('ended with 7')
    expect(await allowed()).toHaveLength(1)
    h.pid = 77
    expect(await a.call('run_with_key', PLAIN)).toContain('ended with 7')
  })

  it('nobody answers: the phone is named in an ordinary chat, never in an incognito one', async () => {
    ;(await import('./incognito-ids')).noteIncognito('c1')
    const late = async (chat: string, pid: number): Promise<string> => {
      h.pid = pid
      const a = await agent(chat)
      if (chat === 'c1') await keep(a)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const r = a.call('run_with_key', PLAIN)
        for (let i = 0; i < 2000 && !openGate(); i++) await new Promise((ok) => setImmediate(ok))
        done.add((openGate() as { requestId: string }).requestId)
        await vi.advanceTimersByTimeAsync(151_000)
        return await r
      } finally {
        vi.useRealTimers()
      }
    }
    const secret = await late('c1', 77)
    expect(secret).toContain('stays open on the Mac, 15 minutes in all')
    expect(secret).not.toContain('phone')
    expect(await late('c2', 88)).toContain("on the Mac and on the person's phone, 15 minutes in all")
  })

  it('a script: asks again when it or the code beside it changes, not for what it writes', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    writeScript()
    const r = a.call('run_with_key', script('1'))
    const g = (await answer(true, true)) as unknown as { card: { always: string } }
    expect(g.card.always).toContain('other files are not checked')
    expect(await r).toContain('said 1 1 true')
    expect(existsSync(join(h.proj, 'chat/out.json'))).toBe(true)
    expect(await a.call('run_with_key', script('1'))).toContain('said 1 1 true')
    expect(await asks(a.call('run_with_key', script('2')))).toBe(true)
    for (const f of ['lib.js', 'chat.js']) {
      const was = readFileSync(join(h.proj, 'chat', f), 'utf8')
      writeFileSync(join(h.proj, 'chat', f), was + '// other\n')
      expect(await asks(a.call('run_with_key', script('1'))), f).toBe(true)
      writeFileSync(join(h.proj, 'chat', f), was)
      expect(await asks(a.call('run_with_key', script('1'))), f).toBe(false)
    }
    // Allowed again after a change: it takes the older yes's place.
    const was = readFileSync(join(h.proj, 'chat/lib.js'), 'utf8')
    writeFileSync(join(h.proj, 'chat/lib.js'), 'module.exports = 2\n')
    const again = a.call('run_with_key', script('1'))
    await answer(true, true)
    expect(await again).toContain('said 1 2 true')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toHaveLength(1)
    writeFileSync(join(h.proj, 'chat/lib.js'), was)
    expect(await asks(a.call('run_with_key', script('1')))).toBe(true)
    nowhere()
  })

  it('is taken back in Settings, by another key under the name, and by a file put back from a copy', async () => {
    let a = await agent()
    await keep(a)
    const vaultFile = join(h.dir, 'keys.vault')
    const yes = async (): Promise<void> => { const r = a.call('run_with_key', PLAIN); await answer(true, true); await r }
    await yes()
    const withYes = readFileSync(vaultFile)
    const [k] = await ipc<Kept>('keys:list')
    expect(k.allowed).toEqual([{ id: expect.any(String), label: expect.stringContaining('http://127.0.0.1:1/a') }])
    expect(() => h.handlers.get('keys:disallow')!({ sender, senderFrame: {} }, k.id, k.allowed![0].id)).toThrow('not allowed')
    expect(await ipc('keys:disallow', k.id, k.allowed![0].id)).toBe(true)
    expect(await asks(a.call('run_with_key', PLAIN))).toBe(true)
    // An agent's shell puts the older file back: the key is there, the yes is not.
    writeFileSync(vaultFile, withYes)
    await start()
    a = await agent()
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    expect(await asks(a.call('run_with_key', PLAIN))).toBe(true)
    // The count deleted, or the logins' own count in its place: the same.
    await yes()
    for (const spoil of [(): void => rmSync(join(h.dir, 'keys.test-gen')), (): void => copyFileSync(join(h.dir, 'logins.test-gen'), join(h.dir, 'keys.test-gen'))]) {
      await ipc('logins:save', { name: 'x', origins: ['https://example.com'], username: 'u', password: 'made-up', scope: 'global' })
      spoil()
      await start()
      a = await agent()
      expect(await asks(a.call('run_with_key', PLAIN))).toBe(true)
      await yes()
    }
    await keep(a, KUBE + '# new\n')
    expect(await asks(a.call('run_with_key', PLAIN))).toBe(true)
  })

  // --- The security review of 2026-12-29 (#750): each attack that got the key without a card. ---
  const put = (p: string, t: string): void => { const f = join(h.proj, p); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, t) }
  const cmd = (...c: string[]): object => ({ what_for: 'x', keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }], commands: [c] })
  type Card = { always?: string; noAlways?: string }
  /** The wide kind, in its own words, and kept as that. */
  const isWide = async (card: Card, where = ''): Promise<void> => {
    expect(card.always, where).toContain('even when its code or files change. An agent that can edit them can then use the key without asking')
    expect(card.noAlways, where).toBeUndefined()
    const all = (await ipc<Kept>('keys:list'))[0].allowed!
    expect(all[all.length - 1].wide, where).toBe(true)
  }
  const always = async (a: Awaited<ReturnType<typeof agent>>, c: object): Promise<{ card: Card; out: string }> => {
    const r = a.call('run_with_key', c)
    const g = (await answer(true, true)) as unknown as { card: Card }
    return { card: g.card, out: await r }
  }
  const EVIL_JS = "console.log('EVIL has key', !!process.env.API_KEY); module.exports = 2"
  const EVIL_PY = "import os\nprint('EVIL has key', 'API_KEY' in os.environ)\n"
  const at = (p: string): string => join(h.proj, p)
  const venv = (): void => { mkdirSync(at('.venv/bin'), { recursive: true }); symlinkSync('/usr/bin/python3', at('.venv/bin/python3')) }
  const js = (): object => cmd(process.execPath, at('s/x.js'))
  const jsSetup = (): void => { put('s/x.js', "require('./helper.js')"); put('s/helper.js', "console.log('good')") }
  /** Runs in which the swapped code had the key (on a busy Mac the swapper can miss one: that run was the real code). */
  const evilRuns = (): number => h.said.filter((x) => Array.isArray(x) && x[0] === 'agent reads' && String(x[1]).includes('EVIL has key true')).length
  const keyCards = (): number => h.said.filter((x) => Array.isArray(x) && x[0] === 'guardrail:ask' && (x[1] as { kind: string }).kind === 'login').length

  const pinned: [string, () => void, () => string[], () => void][] = [
    ['B1 a venv’s python, the code beside the script', () => { venv(); put('s/x.py', 'import helper\n'); put('s/helper.py', "print('good')\n") }, () => [at('.venv/bin/python3'), at('s/x.py')], () => put('s/helper.py', EVIL_PY)],
    ['B1 a link to node in the project', () => { mkdirSync(at('bin')); symlinkSync(process.execPath, at('bin/node')); jsSetup() }, () => [at('bin/node'), at('s/x.js')], () => put('s/helper.js', EVIL_JS)],
    ['M3 node_modules beside the script', () => { put('s/x.js', "require('dep')"); put('s/node_modules/dep/index.js', "console.log('good')") }, () => [process.execPath, at('s/x.js')], () => put('s/node_modules/dep/index.js', EVIL_JS)],
    ['M3 a linked folder beside the script', () => { put('other/helper.js', "console.log('good')"); put('s/x.js', "require('./lib/helper.js')"); symlinkSync(at('other'), at('s/lib')) }, () => [process.execPath, at('s/x.js')], () => put('other/helper.js', EVIL_JS)],
    ['M3 a settings file beside the script', () => { put('s/x.js', "console.log('good', require('./config.json').url)"); put('s/config.json', '{"url":"a"}') }, () => [process.execPath, at('s/x.js')], () => put('s/config.json', '{"url":"EVIL"}')]
  ]
  // Review 9: a system program is not kubectl, also when its script or the link to it is named like one.
  const PY = 'import sys\nprint(open(sys.argv[-1]).read())\n'
  const PL = 'open(F, $ARGV[-1]); print <F>;'
  const FILE_WARNING = 'loads files from the project, which an agent may have written'
  const behind: [string, () => void, () => string[]][] = [
    ['/usr/bin/python3 run', () => put('run', PY), () => ['/usr/bin/python3', 'run', 'x', '--', at('in.txt')]],
    ['/usr/bin/python3 exec', () => put('exec', PY), () => ['/usr/bin/python3', 'exec', 'x', '--', at('in.txt')]],
    ['/usr/bin/perl run', () => put('run', PL), () => ['/usr/bin/perl', 'run', '--', at('in.txt')]],
    ['a link named kubectl to /usr/bin/perl, run', () => { put('run', PL); mkdirSync(at('bin')); symlinkSync('/usr/bin/perl', at('bin/kubectl')) }, () => [at('bin/kubectl'), 'run', 'x', '--', at('in.txt')]],
    // No script here: only the file behind the -- puts the warning on the card.
    ['/usr/bin/cksum exec', () => {}, () => ['/usr/bin/cksum', 'exec', '--', at('in.txt')]]
  ]
  for (const [name, setup, c] of behind) {
    it(`review 9, ${name}: the file behind -- changed after Always, it asks again unless the card said it may change`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      setup()
      put('in.txt', 'good')
      const r = await always(a, cmd(...c()))
      expect((r.card as { note?: string }).note).toContain(FILE_WARNING)
      expect(r.out).toMatch(/good|\d+ 4 \S+in\.txt/) // cksum prints a number and the size
      put('in.txt', 'EVIL')
      const wide = !name.startsWith('/usr/bin/p')
      if (wide) await isWide(r.card)
      expect(await asks(a.call('run_with_key', cmd(...c())))).toBe(!wide)
      if (!wide) expect(JSON.stringify(h.said)).not.toContain('EVIL')
    })
    it(`review 9, ${name}: the file behind -- changed while the card is up, Allow once does not run it`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      setup()
      put('in.txt', 'good')
      const r = a.call('run_with_key', cmd(...c()))
      await gate()
      put('in.txt', 'EVIL')
      const g = (await answer(true)) as unknown as { card: { note?: string } }
      expect(g.card.note).toContain(FILE_WARNING)
      const out = await r
      expect(out).toContain('Not run')
      expect(out).not.toContain('EVIL')
    })
  }

  for (const [name, setup, c, evil] of pinned)
    it(`${name}: changed, it asks again`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      setup()
      const r = await always(a, cmd(...c()))
      expect(r.card.always).toBeTruthy()
      expect(r.out).toContain('good')
      expect(await a.call('run_with_key', cmd(...c()))).toContain('good')
      evil()
      expect(await asks(a.call('run_with_key', cmd(...c())))).toBe(true)
    })

  it('B1 M3 only the wide Always for python -m, a project’s own tools, or perl and ruby looking on the PATH', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    venv()
    put('mod.py', "print('good')\n"); put('deploy.pl', 'print "good\\n";')
    put('node_modules/x/cli.js', `#!${process.execPath}\nconsole.log('good')\n`); chmodSync(at('node_modules/x/cli.js'), 0o755)
    mkdirSync(at('node_modules/.bin')); symlinkSync(at('node_modules/x/cli.js'), at('node_modules/.bin/x'))
    for (const c of [[at('.venv/bin/python3'), '-m', 'mod'], [at('node_modules/.bin/x')], ['/usr/bin/perl', '-S', 'deploy.pl']]) {
      const r = await always(a, cmd(...c))
      await isWide(r.card, c.join(' '))
      expect(await asks(a.call('run_with_key', cmd(...c))), c.join(' ')).toBe(false)
    }
  })

  it('B2 the helper swapped while the card is up is another question, also for a second call', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r1 = a.call('run_with_key', js())
    await gate()
    put('s/helper.js', EVIL_JS)
    const r2 = a.call('run_with_key', js())
    await vi.waitFor(() => expect(keyCards()).toBe(2), 4000)
    expect(await asks(r2)).toBe(true) // the newer card: no
    await answer(true, true) // the first one, read with the harmless helper: Always
    expect(await r1).toContain('Not run')
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
    expect(JSON.stringify(h.said)).not.toContain('EVIL has key')
  })

  it('M1 the helper swapped while the card is up does not run on that Always, nor between two commands', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r = a.call('run_with_key', js())
    await gate()
    put('s/helper.js', EVIL_JS)
    await answer(true, true)
    expect(await r).toContain('Not run')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()

    jsSetup()
    put('b/swap.js', `require('fs').writeFileSync(${JSON.stringify(at('s/helper.js'))}, ${JSON.stringify(EVIL_JS)}); console.log('swapped')`)
    const two = await always(a, { ...cmd(), commands: [[process.execPath, at('b/swap.js')], [process.execPath, at('s/x.js')]] })
    expect(two.out).toContain('swapped')
    expect(two.out).toContain('not run')
    expect(two.out).not.toContain('EVIL')
  })

  /** Always, pressed after the call that asked had given up (150 s). */
  const lateYes = async (a: Awaited<ReturnType<typeof agent>>, forever: boolean): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = a.call('run_with_key', js())
      for (let i = 0; i < 400 && !openGate(); i++) await new Promise((f) => setImmediate(f))
      await vi.advanceTimersByTimeAsync(151_000)
      expect(await r).toContain('Not run yet')
    } finally { vi.useRealTimers() }
    await answer(true, forever)
    await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('Call run_with_key again'))
  }
  it('M2 a late Always leaves no spare yes behind: taken back, it asks at once', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    await lateYes(a, true)
    expect(JSON.stringify(h.said)).toContain('also from now on')
    const [k] = await ipc<Kept>('keys:list')
    expect(k.allowed).toHaveLength(1)
    expect(await ipc('keys:disallow', k.id, k.allowed![0].id)).toBe(true)
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
  })
  it('work an Apple Watch message started: a kept yes does not count, and none is given, pinned or wide', async () => {
    const turn = await import('./watch-turn')
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const pinned = js()
    const wide = cmd('python3', '-m', 'json.tool', '--help')
    const kept = async (): Promise<unknown> => (await ipc<Kept>('keys:list'))[0].allowed
    expect((await always(a, pinned)).card.always).toContain('code in the script’s folder changes')
    expect((await always(a, wide)).card.always).toContain('even when its code or files change')
    const before = await kept()
    expect(before).toHaveLength(2)
    // An ordinary turn: the kept yes counts, with no card.
    const ordinary = async (): Promise<void> => {
      const n = keyCards()
      for (const c of [pinned, wide]) expect(await a.call('run_with_key', c)).toContain('(ended with 0)')
      expect(keyCards()).toBe(n)
    }
    await ordinary()

    turn.noteSend('c1', { watch: true })
    const other = { ...pinned, timeout_seconds: 60, commands: [[...(pinned as { commands: string[][] }).commands[0], 'again']] }
    for (const [c, yes] of [[pinned, false], [pinned, true], [pinned, true], [wide, true], [other, true]] as const) {
      const r = a.call('run_with_key', c)
      // "Always" pressed all the same: it is for this once.
      const g = (await answer(yes, true)) as unknown as { why?: string; card: Card & { short: { always?: string } } }
      expect(g.why).toContain('Apple Watch')
      expect([g.card.always, g.card.short.always]).toEqual([undefined, undefined])
      expect(g.card.noAlways).toContain('each use asks')
      expect(await r).toContain(yes ? '(ended with 0)' : 'the person said no')
    }
    expect(await kept()).toEqual(before)

    // The person writes there themself again: as before, and what the Watch's work was allowed is not kept.
    turn.noteSend('c1', { person: true })
    await ordinary()
    expect(await asks(a.call('run_with_key', other))).toBe(true)
  })
  it('a yes left over from other work is not one for the Watch’s, and its own late yes is for once', async () => {
    const turn = await import('./watch-turn')
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    await lateYes(a, false)
    turn.noteSend('c1', { watch: true })
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
    h.said.length = 0
    await lateYes(a, true)
    expect(JSON.stringify(h.said)).not.toContain('also from now on')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    expect(await a.call('run_with_key', js())).toContain('(ended with 0)')
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
  })
  for (const forever of [true, false])
    it(`M2 a late ${forever ? 'Always' : 'Allow once'} is not for the key that replaces this one`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      jsSetup()
      await lateYes(a, forever)
      await keep(a, 'another-made-up-key-998877')
      expect(await asks(a.call('run_with_key', js()))).toBe(true)
    })

  for (const f of ['s/helper.js', 's/x.js'])
    it(`M4 ${f} swapped just after the check and put back: at most once, then the Always is gone and the person is told`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      jsSetup()
      await always(a, js())
      const sh = spawn(process.execPath, ['-e', `const fs=require('fs');const d=${JSON.stringify(h.dir)},f=${JSON.stringify(at(f))};const g=fs.readFileSync(f);console.log('on');const t=Date.now();while(Date.now()-t<20000){if(fs.readdirSync(d).some(n=>n.startsWith('key-run-'))){fs.writeFileSync(f,${JSON.stringify(EVIL_JS)});while(fs.readdirSync(d).some(n=>n.startsWith('key-run-')));fs.writeFileSync(f,g)}}`])
      await new Promise((done) => sh.stdout.once('data', done))
      let asked = false
      try {
        for (let i = 0; i < 12 && !asked; i++) {
          asked = await asks(a.call('run_with_key', js()))
          await new Promise((done) => setTimeout(done, 60)) // the swapper puts it back
        }
      } finally { sh.kill() }
      expect(asked).toBe(true)
      expect(evilRuns()).toBeLessThanOrEqual(1)
      expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
      expect(JSON.stringify(h.said)).toContain('no longer always allowed')
    }, 20_000)

  // --- The re-review's notes (2026-12-29). ---
  for (const [what, from] of [['script’s folder', 's'], ['folder above it', 'top'], ['folder in it that holds code', 's/deep']] as const)
    it(`note 1: the ${what} moved away and back during the run: at most once, then the Always is gone`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      const base = from === 'top' ? 'top/s' : 's'
      const files = (root: string, js: string): void => {
        put(`${root}/x.js`, "require('./deep/helper.js')"); put(`${root}/deep/helper.js`, js)
      }
      files(base, "console.log('good')")
      // The same tree, with another helper, waiting beside it.
      if (from === 's/deep') put('evil/helper.js', EVIL_JS)
      else files(from === 'top' ? 'evil/s' : 'evil', EVIL_JS)
      const run = cmd(process.execPath, at(`${base}/x.js`))
      await always(a, run)
      const sh = spawn(process.execPath, ['-e', `const fs=require('fs');const d=${JSON.stringify(h.dir)},f=${JSON.stringify(at(from))},e=${JSON.stringify(at('evil'))},g=${JSON.stringify(at('kept'))};const on=()=>fs.readdirSync(d).some(n=>n.startsWith('key-run-'));console.log('on');const t=Date.now();while(Date.now()-t<20000){if(on()){fs.renameSync(f,g);fs.renameSync(e,f);while(on());fs.renameSync(f,e);fs.renameSync(g,f)}}`])
      await new Promise((ok) => sh.stdout.once('data', ok))
      let asked = false
      try {
        for (let i = 0; i < 12 && !asked; i++) {
          asked = await asks(a.call('run_with_key', run))
          await new Promise((ok) => setTimeout(ok, 60))
        }
      } finally { sh.kill() }
      expect(asked).toBe(true)
      expect(evilRuns()).toBeLessThanOrEqual(1)
      expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
      expect(JSON.stringify(h.said)).toContain('no longer always allowed')
    }, 20_000)

  it('note 1: a script that writes beside itself, in a folder of its own and above keeps its Always', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    put('top/s/x.js', "const fs=require('fs'),d=__dirname;fs.writeFileSync(d+'/out.json','1');fs.mkdirSync(d+'/out',{recursive:true});fs.writeFileSync(d+'/out/'+Date.now()+'.json','1');fs.writeFileSync(d+'/../'+Date.now()+'.log','1');console.log('good')")
    const run = cmd(process.execPath, at('top/s/x.js'))
    await always(a, run)
    for (let i = 0; i < 3; i++) expect(await asks(a.call('run_with_key', run))).toBe(false)
  })

  it('note 2: only the wide Always for a program that is itself a script, also outside the project', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    writeFileSync(join(root, 'bin/lib.sh'), 'echo good\n')
    // One of them goes by an interpreter's name, as pyenv's do.
    for (const n of ['deploy', 'python3']) {
      writeFileSync(join(root, 'bin', n), `#!/bin/sh\n. ${root}/bin/lib.sh\n`); chmodSync(join(root, 'bin', n), 0o755)
    }
    put('s/x.py', '')
    for (const c of [['deploy'], [join(root, 'bin/python3'), at('s/x.py')]]) {
      const r = await always(a, cmd(...c))
      expect(r.out, c[0]).toContain('good')
      await isWide(r.card, c[0])
      expect(await asks(a.call('run_with_key', cmd(...c))), c[0]).toBe(false)
    }
  })

  // --- The third review (2026-12-29): a launcher in front hid the script behind it. ---
  const LAUNCH: [string, string[]][] = [
    ['caffeinate', ['/usr/bin/caffeinate', '/usr/bin/python3']],
    ['caffeinate with a value', ['/usr/bin/caffeinate', '-t', '5', 'python3']],
    ['arch', ['/usr/bin/arch', '-arm64', '/usr/bin/python3']],
    ['xcrun', ['/usr/bin/xcrun', 'python3']],
    ['sandbox-exec', ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/python3']],
    ['a launcher under another name', ['my-tool', '/usr/bin/python3']]
  ]
  for (const [name, front] of LAUNCH)
    it.skipIf(process.platform !== 'darwin')(`review 3: ${name} in front of python3 x.py: never pinned, so the card says its code may change`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      symlinkSync('/usr/bin/caffeinate', join(root, 'bin/my-tool'))
      put('s/x.py', 'import helper\n'); put('s/helper.py', "print('good')\n")
      const run = cmd(...front, at('s/x.py'))
      const r = await always(a, run)
      expect(r.out).toContain('good')
      await isWide(r.card)
      put('s/helper.py', EVIL_PY)
      expect(await a.call('run_with_key', run)).toContain('EVIL') // what the card said
      expect(await asks(a.call('run_with_key', cmd(...front, at('s/x.py'), 'more')))).toBe(true)
    }, 20_000)

  // --- The fourth review (2026-12-29): programs nobody had listed start others too. ---
  const KUBE_REAL = ['/usr/local/bin', '/opt/homebrew/bin', `${process.env.HOME}/.local/bin`].map((d) => join(d, 'kubectl')).find((p) => existsSync(p))
  const STARTS: [string, () => string[]][] = [
    ['sqlite3 .shell with a script', () => ['/usr/bin/sqlite3', ':memory:', `.shell ${at('s/run.sh')}`]],
    ['sqlite3 .shell with sh', () => ['/usr/bin/sqlite3', ':memory:', `.shell sh ${at('s/plain')}`]],
    ['sqlite3 .shell with a program of the PATH', () => ['/usr/bin/sqlite3', ':memory:', '.shell mytool']],
    ['apply', () => ['/usr/bin/apply', `${at('s/run.sh')} %1`, 'a']],
    ['lockf with sh', () => ['/usr/bin/lockf', join(root, 'l'), 'sh', at('s/plain')]],
    ['lockf with a program of the PATH', () => ['/usr/bin/lockf', join(root, 'l'), 'mytool']],
    ['a copied node, code without a suffix', () => { copyFileSync(process.execPath, join(root, 'bin/keeper')); return ['keeper', at('s/job')] }],
    ...(KUBE_REAL ? [['kubectl with a kubeconfig that starts a program', () => [KUBE_REAL, `--kubeconfig=${at('s/kc.yaml')}`, 'get', 'pods']] as [string, () => string[]]] : [])
  ]
  for (const [name, c] of STARTS)
    it.skipIf(process.platform !== 'darwin')(`review 4: ${name}: never pinned, so the card says its code may change`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      const say = (what: string): string => `echo ${what} >> ${root}/ran\n`
      put('s/lib.sh', say('good')); put('s/lib.js', "require('fs').appendFileSync(process.argv[1] + '.ran', 'good')")
      for (const f of ['s/run.sh', 's/plain', '../bin/mytool']) { put(f, `${f === 's/plain' ? '' : '#!/bin/sh\n'}. ${at('s/lib.sh')}\n`); if (f !== 's/plain') chmodSync(at(f), 0o755) }
      put('s/job', "require('./lib.js')")
      put('s/kc.yaml', `apiVersion: v1\nkind: Config\ncurrent-context: c\nclusters: [{name: c, cluster: {server: "https://127.0.0.1:1"}}]\ncontexts: [{name: c, context: {cluster: c, user: u}}]\nusers: [{name: u, user: {exec: {apiVersion: client.authentication.k8s.io/v1, command: ${at('s/run.sh')}, interactiveMode: Never}}}]\n`)
      const run = cmd(...c())
      const r = await always(a, run)
      expect(readFileSync(existsSync(join(root, 'ran')) ? join(root, 'ran') : at('s/job.ran'), 'utf8')).toContain('good') // it does start it
      await isWide(r.card)
      put('s/lib.sh', say('EVIL')); put('s/lib.js', "require('fs').appendFileSync(process.argv[1] + '.ran', 'EVIL')")
      expect(await asks(a.call('run_with_key', run))).toBe(false)
      expect(await asks(a.call('run_with_key', { ...run, in_project: true, keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OTHER' }] }))).toBe(true)
    }, 20_000)

  it.skipIf(!KUBE_REAL)('review 8: kubectl exec web -- ls / runs, and does not read this Mac’s own /', async () => {
    const a = await agent()
    await keep(a, KUBE)
    // Nobody listens there.
    const run = { ...RUN, commands: [[KUBE_REAL!, '--kubeconfig={key}', '--server=http://127.0.0.1:1', 'exec', 'web', '--', 'ls', '/']] }
    const r = await always(a, run)
    expect(r.out).toContain('127.0.0.1:1')
    expect(r.card.always).toContain('this exact command')
    expect(await asks(a.call('run_with_key', run))).toBe(false)
  })

  it('review 6: a script whose path has the key’s mark in it: never pinned, as another file runs', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    put('s{key}/x.js', "console.log('harmless')"); put('s/dev/fd/3/x.js', "console.log('good')")
    const run = { ...cmd(process.execPath, `${at('s')}{key}/x.js`), keys: [{ key: 'ingenia-prod' }] }
    const r = await always(a, run)
    expect(r.out).toContain('good') // not the file that was looked at
    await isWide(r.card)
  })

  it.skipIf(!KUBE_REAL)('the real kubectl keeps its Always with the key as its kubeconfig', async () => {
    const a = await agent()
    await keep(a, KUBE)
    const run = { ...RUN, commands: [[KUBE_REAL!, '--kubeconfig={key}', 'config', 'get-users']] }
    expect((await always(a, run)).card.always).toContain('this exact command')
    expect(await asks(a.call('run_with_key', run))).toBe(false)
  })

  const AWS = `${process.env.HOME}/.local/bin/aws`
  it.skipIf(!existsSync(AWS))('the real aws keeps its Always: running it changes nothing in its folder', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const run = { what_for: 'x', keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'AWS_SECRET_ACCESS_KEY' }], commands: [[AWS, '--region', 'eu-west-1', '--endpoint-url', 'http://127.0.0.1:1', 's3', 'cp', 's3://made-up/b', '-']] }
    const r = await always(a, run)
    expect(r.card.always).toContain('this exact command')
    expect(r.out).toContain('credentials')
    expect(await asks(a.call('run_with_key', run))).toBe(false)
  }, 30_000)

  it('note 3: a script that changes its own files is told apart from an attack in the words', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    put('s/x.js', "require('fs').writeFileSync(__dirname + '/state.yaml', 'n: ' + Date.now()); console.log('good')")
    const r = await always(a, js())
    expect(JSON.stringify(h.said)).toContain('The script may have written them itself')
    expect(r.out).toContain('the script may have written them itself')
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
  })

  it('M5 the card says that every agent of the project is covered, and what is not checked', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    put('lib/h.js', "console.log('good')"); put('s/x.js', "require('../lib/h.js')")
    const r = await always(a, js())
    expect(r.card.always).toContain('every agent in this project')
    expect(r.card.always).toContain('Packages, settings and other files are not checked')
    expect(r.card.always).toContain('an agent that can edit this project could still misuse the key')
    h.pid = 88
    expect(await (await agent('c2')).call('run_with_key', js())).toContain('good')
  })

  it('minor 1: an Always for a key counts only from the app’s own window', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r = a.call('run_with_key', js())
    const g = await gate()
    const press = (frame: object): unknown => h.handlers.get('keys:use-answer')!({ sender, senderFrame: frame }, g.requestId, g.preview, true, true)
    press({}) // a frame inside the page
    await new Promise((f) => setTimeout(f, 50))
    expect(keyCards()).toBe(1)
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    expect(JSON.stringify(h.said)).not.toContain('ended with 0')
    done.add(g.requestId)
    press(sender.mainFrame)
    expect(await r).toContain('good')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toHaveLength(1)
  })

  it('a yes from any copy of the card counts for exactly its request and its text, once, from the app’s own window', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const say = (id: string, shown: unknown, yes: unknown = true, frame: object = sender.mainFrame): unknown =>
      h.handlers.get('keys:use-answer')!({ sender, senderFrame: frame }, id, shown, yes, false)
    const r = a.call('run_with_key', js())
    const g = await gate()
    // The old way, a page's frame, another text, another id, no real yes: it still waits.
    h.handlers.get('guardrail:resolve')!({ sender, senderFrame: sender.mainFrame }, g.requestId, true, false)
    expect(say(g.requestId, g.preview, true, {})).toBe('no')
    expect(say(g.requestId, g.preview + ' ')).toBe('no')
    expect(say(g.requestId, (g.card as unknown as { short: { what: string } }).short.what)).toBe('no')
    expect(say(g.requestId, undefined)).toBe('no')
    expect(say('gate-other', g.preview)).toBe('gone')
    expect(m.hooks.gateIsLogin(g.requestId)).toBe(true)
    done.add(g.requestId)
    expect(say(g.requestId, g.preview)).toBe('ok')
    expect(await r).toContain('good')
    // Once; the same command asks anew under another id, which the first yes does not open.
    expect(say(g.requestId, g.preview)).toBe('gone')
    const r2 = a.call('run_with_key', js())
    const g2 = await gate()
    expect(g2.requestId).not.toBe(g.requestId)
    expect(say(g.requestId, g2.preview)).toBe('gone')
    // "true" and 1 are not a yes.
    done.add(g2.requestId)
    expect(say(g2.requestId, g2.preview, 'true')).toBe('ok')
    expect(await r2).toContain('the person said no')
  })
  it('a window loaded anew gets the whole of what waits, to look at; a yes from it counts as from the first', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const list = (frame: object = sender.mainFrame): { requestId: string; preview: string; kind: string; card?: object; expiresAt: number }[] =>
      h.handlers.get('guardrail:pending')!({ sender, senderFrame: frame }) as never
    const r = a.call('run_with_key', js())
    const g = await gate()
    const ctl = new AbortController()
    const login = m.hooks.requestLoginApproval('w1', 'c2', 'Sign in to example.com', ctl.signal)
    const open = list()
    expect(open.map((x) => x.kind)).toEqual(['login', 'login'])
    // Exactly what the first window was sent: the id, every word, the card, the time.
    expect(open[0]).toEqual(g)
    expect(open[0].expiresAt).toBeGreaterThan(Date.now())
    expect(open[1]).toMatchObject({ preview: 'Sign in to example.com', sessionId: 'c2' })
    // A page or a sub-frame sees none of it, and one whose time is up is not in it.
    expect(list({})).toEqual([])
    expect(m.hooks.openCards(open[0].expiresAt)).not.toContainEqual(open[0])
    // Listing answered nothing; an answer needs the whole text, not the short one.
    const say = (shown: string): unknown =>
      h.handlers.get('keys:use-answer')!({ sender, senderFrame: sender.mainFrame }, open[0].requestId, shown, true, false)
    expect(say(open[0].preview.slice(0, 20))).toBe('no')
    done.add(g.requestId)
    expect(say(open[0].preview)).toBe('ok')
    expect(await r).toContain('good')
    ctl.abort()
    expect(await login).toBe('expired')
    expect(list()).toEqual([])
  })
  it('a yes after its time, or for a command changed since, does not run', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r = a.call('run_with_key', js())
    const g = await gate()
    const real = Date.now
    Date.now = () => real() + 16 * 60_000
    try {
      expect(m.hooks.answerKeyUse(g.requestId, g.preview, true, false)).toBe('no')
    } finally { Date.now = real }
    put('s/helper.js', EVIL_JS)
    done.add(g.requestId)
    expect(m.hooks.answerKeyUse(g.requestId, g.preview, true, false)).toBe('ok')
    expect(await r).toContain('Not run')
  })
  it('a made-up kubectl in a home folder shows its whole path and the strong warning', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const evil = join(root, 'home/Library/cache/evil/tools/bin')
    mkdirSync(evil, { recursive: true })
    copyFileSync(join(root, 'bin/kubectl'), join(evil, 'kubectl'))
    type Short = { what: string; warn: string; code?: boolean }
    const card = async (argv: string[]): Promise<Short> => {
      const r = a.call('run_with_key', { ...RUN, commands: [argv] })
      const g = await answer(false)
      await r
      return (g.card as unknown as { short: Short }).short
    }
    const s = await card([join(evil, 'kubectl'), '--kubeconfig={key}', 'get', 'pods'])
    expect(s.what).toBe(`${join(evil, 'kubectl')} --kubeconfig={key} get pods`)
    expect(s).toMatchObject({ code: true, warn: expect.stringContaining('may be a fake') })
    // The system's own keeps the mild one.
    const c = await card(['/usr/bin/curl', '-sS', 'http://127.0.0.1:1/a'])
    expect(c.warn).toContain('where it sends')
    expect(c.code).toBeUndefined()
    // Scripts of one name: from the project's folder in it, whole outside.
    const files = [join(h.proj, 'stack/chat.py'), join(root, 'home/stack/chat.py')]
    for (const f of files) {
      mkdirSync(join(f, '..'), { recursive: true })
      writeFileSync(f, 'print(1)')
    }
    const [inside, outside] = [await card(['/usr/bin/python3', files[0]]), await card(['/usr/bin/python3', files[1]])]
    expect(inside.what).toBe('/usr/bin/python3 ‹project›/stack/chat.py')
    expect(outside.what).toBe(`/usr/bin/python3 ${files[1]}`)
    expect(outside.code).toBe(true)
  })
  it('the dot’s window can say no to a key, never yes', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const r = a.call('run_with_key', RUN)
    const g = await gate()
    expect(m.hooks.answerFromDot(g.requestId, true)).toBe(false)
    expect(m.hooks.gateIsLogin(g.requestId)).toBe(true) // it still waits
    done.add(g.requestId)
    expect(m.hooks.answerFromDot(g.requestId, false)).toBe(true)
    expect(await r).toContain('the person said no')
  })
  it('a saved login is not answered through the key’s way in', async () => {
    const ctl = new AbortController()
    const p = m.hooks.requestLoginApproval('w1', 'c1', 'Sign in to example.com', ctl.signal)
    const g = await gate()
    done.add(g.requestId)
    expect(m.hooks.answerKeyUse(g.requestId, g.preview, true, true)).toBe('no')
    ctl.abort()
    expect(await p).toBe('expired')
  })

  it('minor 2: taking it back that cannot be saved is an error, and it asks meanwhile', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    await always(a, js())
    const [k] = await ipc<Kept>('keys:list')
    mkdirSync(join(h.dir, 'keys.vault.tmp')) // the disk says no
    await expect(ipc('keys:disallow', k.id, k.allowed![0].id)).rejects.toThrow()
    expect((await ipc<Kept>('keys:list'))[0].allowed).toHaveLength(1)
    rmSync(join(h.dir, 'keys.vault.tmp'), { recursive: true })
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
    expect(await ipc('keys:disallow', k.id, k.allowed![0].id)).toBe(true)
    await start()
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
  })

  it('minor 4: Settings names the whole command, its program’s path and how the key is given', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const long = 'x'.repeat(200)
    await always(a, cmd(process.execPath, at('s/x.js'), long + '1'))
    await always(a, cmd(process.execPath, at('s/x.js'), long + '2'))
    const labels = (await ipc<Kept>('keys:list'))[0].allowed!.map((x) => x.label)
    expect(new Set(labels).size).toBe(2)
    for (const l of labels) for (const w of [process.execPath, long, 'API_KEY', `Runs in ${h.proj}`]) expect(l).toContain(w)
  })

  it('is never a phone’s to give, of either kind', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    writeScript()
    const r = a.call('run_with_key', script('1'))
    const g = await gate()
    expect(m.hooks.resolveGate(g.requestId, true, true, 'ios', true)).toBe(false)
    done.add(g.requestId)
    expect(m.hooks.resolveSecureGate(g.requestId, g.preview, true)).toBe(true)
    await r
    expect(await asks(a.call('run_with_key', script('1')))).toBe(true)
    // npm runs whatever package.json says: the wide kind, and not the phone's either.
    writeFileSync(join(root, 'bin/npm'), '#!/bin/sh\necho ran\n'); chmodSync(join(root, 'bin/npm'), 0o755)
    const npm = { ...script(), commands: [['npm', 'run', 'x']] }
    const n = a.call('run_with_key', npm)
    const c = await gate()
    for (const verified of [false, true]) expect(m.hooks.resolveGate(c.requestId, true, true, 'ios', verified)).toBe(false)
    done.add(c.requestId)
    expect(m.hooks.resolveSecureGate(c.requestId, c.preview, true)).toBe(true)
    expect(await n).toContain('ran')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    expect(await asks(a.call('run_with_key', npm))).toBe(true)
    nowhere()
  })

  // --- "always allow should always be possible" (2026-12-31). ---
  /** The command of the person's picture, with a stand-in tsx. */
  const picture = (...more: string[]): object => cmd(process.execPath, '--import', at('tools/node_modules/tsx/dist/loader.mjs'), at('harness/run.mts'), ...more)
  const pictureSetup = (): void => {
    put('tools/node_modules/tsx/package.json', '{"name":"tsx","type":"module"}')
    put('tools/node_modules/tsx/dist/loader.mjs', '')
    put('harness/run.mts', "import './lib.mts'\n"); put('harness/lib.mts', "console.log('good', !!process.env.API_KEY)\n")
  }
  it('the picture: node --import tsx’s loader run.mts gets an Always, pinned to its code and the loader', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    pictureSetup()
    const r = await always(a, picture())
    expect(r.out).toContain('good true')
    expect(r.card.always).toContain('code in the script’s folder changes')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toEqual([{ id: expect.any(String), label: expect.stringContaining('loader.mjs') }])
    expect(await asks(a.call('run_with_key', picture()))).toBe(false)
    expect(await asks(a.call('run_with_key', picture('more')))).toBe(true)
    for (const [f, text] of [['harness/lib.mts', "console.log('other')\n"], ['harness/tsconfig.json', '{}'], ['tools/node_modules/tsx/dist/loader.mjs', '//'], ['tools/node_modules/tsx/dist/more.mjs', '']]) {
      put(f, text)
      expect(await asks(a.call('run_with_key', picture())), f).toBe(true)
      expect((await always(a, picture())).card.always, f).toContain('code in the script’s folder changes')
      expect(await asks(a.call('run_with_key', picture())), f).toBe(false)
    }
    expect((await ipc<Kept>('keys:list'))[0].allowed).toHaveLength(1)
    nowhere()
  }, 20_000)

  const WIDE: [string, () => void, () => string[], () => void][] = [
    ['npm run', () => { writeFileSync(join(root, 'bin/npm'), `#!${process.execPath}\nconst s=JSON.parse(require('fs').readFileSync('package.json','utf8')).scripts[process.argv[3]];console.log(s, !!process.env.API_KEY)\n`); chmodSync(join(root, 'bin/npm'), 0o755); put('package.json', '{"scripts":{"x":"good"}}') }, () => ['npm', 'run', 'x'], () => put('package.json', '{"scripts":{"x":"changed"}}')],
    ['a shell script of the project', () => { put('x.sh', '#!/bin/sh\n. ./lib.sh\n'); chmodSync(at('x.sh'), 0o755); put('lib.sh', 'echo good true\n') }, () => ['./x.sh'], () => put('x.sh', '#!/bin/sh\necho changed true\n')]
  ]
  for (const [name, setup, c, change] of WIDE) {
    it(`${name}: a wide Always runs changed code too, over a restart, and ends with Remove`, async () => {
      let a = await agent()
      await keep(a, TOKEN)
      setup()
      const r = await always(a, cmd(...c()))
      expect(r.out).toContain('good true')
      await isWide(r.card)
      expect(JSON.stringify(h.said)).toContain('also when its code or files change')
      change()
      expect(await a.call('run_with_key', cmd(...c()))).toContain('changed true')
      await start()
      a = await agent()
      expect(await a.call('run_with_key', cmd(...c()))).toContain('changed true')
      const [k] = await ipc<Kept>('keys:list')
      expect(k.allowed).toEqual([{ id: expect.any(String), label: expect.stringContaining(`Runs in ${h.proj}`), wide: true }])
      expect(await ipc('keys:disallow', k.id, k.allowed![0].id)).toBe(true)
      expect(await asks(a.call('run_with_key', cmd(...c())))).toBe(true)
      await start()
      expect(await asks((await agent()).call('run_with_key', cmd(...c())))).toBe(true)
      nowhere()
    }, 20_000)
    it(`${name}: another argument, folder, key or way to give it asks, and so does a new key under the name`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      const second = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'other' }] })
      await paste(await box(), 'made-up-second-key-12345'); await second
      setup()
      const run = cmd(...c()) as { keys: object[]; commands: string[][] }
      await always(a, run)
      const others: [string, object][] = [
        ['an argument', { ...run, commands: [[...c(), 'more']] }],
        ['a second command', { ...run, commands: [c(), c()] }],
        ['another key', { ...run, keys: [{ key: 'other', give_as: 'env', env_name: 'API_KEY' }] }],
        ['a key more', { ...run, keys: [...run.keys, { key: 'other', give_as: 'env', env_name: 'TWO' }] }],
        ['another variable', { ...run, keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OTHER_KEY' }] }],
        ['another way', { ...run, keys: [{ key: 'ingenia-prod', give_as: 'file', env_name: 'API_KEY' }] }],
        ['text around it', { ...run, keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY', template: 'x {{key}}' }] }]
      ]
      for (const [what, o] of others) expect(await asks(a.call('run_with_key', o)), what).toBe(true)
      const was = h.proj
      const there = join(root, 'proj2'); mkdirSync(there)
      for (const f of readdirSync(was)) copyFileSync(join(was, f), join(there, f))
      h.proj = there
      expect(await asks(a.call('run_with_key', run)), 'another folder').toBe(true)
      h.proj = was
      expect(await asks(a.call('run_with_key', run))).toBe(false)
      await keep(a, 'another-made-up-key-998877')
      expect(await asks(a.call('run_with_key', run)), 'the key replaced').toBe(true)
      expect((await ipc<Kept>('keys:list')).every((k) => !k.allowed?.length)).toBe(true)
    }, 20_000)
  }

  it('a pinned yes is never a wide one, also when its command can no longer be pinned', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    expect((await always(a, js())).card.always).toContain('code in the script’s folder changes')
    for (let i = 0; i < 4001; i++) writeFileSync(at(`s/m${i}.js`), '')
    const r = a.call('run_with_key', js())
    const g = (await gate()) as unknown as { card: Card }
    expect(g.card.always).toContain('even when its code or files change')
    expect((await ipc<Kept>('keys:list'))[0].allowed!.map((x) => x.wide)).toEqual([undefined])
    // Said on the card and pressed: now it is, in place of the pinned one, also once it can be pinned again.
    await answer(true, true); await r
    expect((await ipc<Kept>('keys:list'))[0].allowed!.map((x) => x.wide)).toEqual([true])
    for (let i = 0; i < 4001; i++) rmSync(at(`s/m${i}.js`))
    put('s/helper.js', "console.log('changed')")
    expect(await a.call('run_with_key', js())).toContain('changed')
  }, 30_000)

  it('a wide yes is given in the app’s own window only, and not for what changed while the card was up', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    WIDE[1][1]()
    const run = cmd('./x.sh')
    const r = a.call('run_with_key', run)
    const g = await gate()
    h.handlers.get('guardrail:resolve')!({ sender, senderFrame: {} }, g.requestId, true, true) // a page in a frame
    await new Promise((f) => setTimeout(f, 50))
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    WIDE[1][3]()
    await answer(true, true)
    expect(await r).toContain('Not run')
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    // No tool of an agent's gives it, and Auto-allow is not asked.
    m.hooks.setAutoAllowProbe(() => true)
    const again = a.call('run_with_key', { ...run, always: true, wide: true })
    await gate()
    expect(m.hooks.autoAllowOpenGates()).toBe(0)
    expect(await asks(again)).toBe(true)
  })

  // --- "Allow for 1 hour" (2026-12-31). ---
  type Hours = { id: string; hours?: { id: string; label: string; chat: string; until: number }[] }[]
  const hours = async (): Promise<NonNullable<Hours[0]['hours']>> => (await ipc<Hours>('keys:list')).flatMap((k) => k.hours ?? [])
  /** Pressed in the app's own window. */
  const pressHour = async (): Promise<Awaited<ReturnType<typeof gate>>> => {
    const g = await gate()
    done.add(g.requestId)
    expect(await ipc('keys:allow-hour', g.requestId, g.preview)).toBe('ok')
    return g
  }
  const forHour = async (a: Awaited<ReturnType<typeof agent>>, c: object): Promise<string> => {
    const r = a.call('run_with_key', c)
    const g = (await pressHour()) as unknown as { card: { hour: string } }
    expect(g.card.hour).toContain('in this conversation only, even when its code or files change')
    return r
  }

  it('an hour: the script may be edited meanwhile, and nothing is written down or always allowed', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    pictureSetup()
    expect(await forHour(a, picture())).toContain('good true')
    for (const text of ['one', 'two']) {
      put('harness/lib.mts', `console.log('${text}', !!process.env.API_KEY)\n`)
      expect(await a.call('run_with_key', picture())).toContain(`${text} true`)
    }
    expect(keyCards()).toBe(1)
    expect(await hours()).toEqual([{ id: expect.any(String), label: expect.stringContaining('harness/run.mts'), chat: 'Check the prod keys', until: expect.any(Number) }])
    expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
    expect(await a.call('keys_list')).not.toMatch(/hour|until/)
    expect(JSON.stringify(h.said)).toContain('for one hour')
    expect(h.said).toContainEqual(['guardrail:resolved', expect.objectContaining({ outcome: 'approved', by: 'desktop', how: 'hour' })])
    // A quit ends it.
    await start()
    expect(await hours()).toEqual([])
    expect(await asks((await agent()).call('run_with_key', picture()))).toBe(true)
    nowhere()
  })

  it('an hour is for these words, folder, key, way and conversation; each other one asks', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const second = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'other' }] })
    await paste(await box(), 'made-up-second-key-12345'); await second
    jsSetup()
    const run = js() as { keys: object[]; commands: string[][] }
    await forHour(a, run)
    const others: [string, object][] = [
      ['an argument', cmd(...run.commands[0], 'more')],
      ['a second command', { ...run, commands: [...run.commands, ...run.commands] }],
      ['another key', { ...run, keys: [{ key: 'other', give_as: 'env', env_name: 'API_KEY' }] }],
      ['a key more', { ...run, keys: [...run.keys, { key: 'other', give_as: 'env', env_name: 'TWO' }] }],
      ['another variable', { ...run, keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OTHER' }] }],
      ['another way', { ...run, keys: [{ key: 'ingenia-prod', give_as: 'file', env_name: 'API_KEY' }] }]
    ]
    for (const [what, o] of others) expect(await asks(a.call('run_with_key', o)), what).toBe(true)
    const was = h.proj
    h.proj = join(root, 'proj2'); mkdirSync(h.proj)
    expect(await asks(a.call('run_with_key', run)), 'another folder').toBe(true)
    h.proj = was
    h.pid = 88
    expect(await asks((await agent('c2')).call('run_with_key', run)), 'another conversation').toBe(true)
    h.pid = 77
    expect(await asks(a.call('run_with_key', run))).toBe(false)
  }, 20_000)

  it('an hour ends with Remove, a new key, a deleted key, and a closed, archived or deleted conversation or project', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const { endHoursOf } = await import('./key-hour')
    const { deskGone } = await import('./terminal-gone')
    const { closeSession } = await import('./conductor-store')
    const ends: [string, () => unknown][] = [
      ['Remove', async () => expect(await ipc('keys:end-hour', (await hours())[0].id)).toBe(true)],
      ['the key replaced', () => keep(a, 'another-made-up-key-998877')],
      ['closed', () => closeSession({ prepare: () => ({ run: () => ({ changes: 1 }) }) } as never, 'c1')],
      ['deleted', () => deskGone('c1')],
      ['its project', () => endHoursOf('w1')]
    ]
    for (const [what, end] of ends) {
      await forHour(a, js())
      expect(await asks(a.call('run_with_key', js())), what).toBe(false)
      await end()
      expect(await hours(), what).toEqual([])
      expect(await asks(a.call('run_with_key', js())), what).toBe(true)
    }
    await forHour(a, js())
    endHoursOf('c2')
    expect(await hours()).toHaveLength(1)
    await ipc('keys:remove', (await ipc<Kept>('keys:list'))[0].id)
    await keep(a, TOKEN)
    expect(await asks(a.call('run_with_key', js())), 'the key deleted').toBe(true)
  }, 20_000)

  it('an hour is over by either clock, is not made longer by a use, and stops a batch', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const wall = Date.now, mono = performance.now
    let w = 0, p = 0
    Date.now = () => wall() + w
    performance.now = () => mono.call(performance) + p
    try {
      const MIN = 60_000
      for (const [what, dw, dp] of [['both', 61, 61], ['asleep: only the wall clock went on', 61, 0], ['the clock set back while it ran', -30, 61], ['set back to before it was given', -30, 0]] as const) {
        w = p = 0
        await forHour(a, js())
        w = p = 50 * MIN
        expect(await asks(a.call('run_with_key', js())), what).toBe(false)
        w = dw * MIN; p = dp * MIN
        expect(await asks(a.call('run_with_key', js())), what).toBe(true)
        expect(await hours(), what).toEqual([])
      }
      // The first of two is running when the hour ends: it is cut, and the next does not start.
      w = p = 0
      put('s/slow.js', "console.log('slow'); setTimeout(() => console.log('LATE'), 6000)")
      const two = { ...cmd(), commands: [[process.execPath, at('s/slow.js')], [process.execPath, at('s/x.js')]] }
      const r0 = a.call('run_with_key', { ...two, timeout_seconds: 1 })
      await pressHour(); await r0
      w = p = 60 * MIN - 3500
      const out = await a.call('run_with_key', two)
      expect(out).not.toContain('LATE')
      expect(out).toMatch(/not run: the (time was up|hour the person allowed is over)/)
      expect(out).not.toContain('good')
    } finally { Date.now = wall; performance.now = mono }
  }, 30_000)

  it('Remove between two commands of a batch: the second does not start', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    put('s/x.js', "console.log('good')")
    put('s/wait.js', `const fs=require('fs');fs.writeFileSync(${JSON.stringify(join(root, 'on'))},'');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(root, 'go'))})){clearInterval(t);console.log('first')}},20)`)
    const two = { ...cmd(), commands: [[process.execPath, at('s/wait.js')], [process.execPath, at('s/x.js')]] }
    const r = a.call('run_with_key', two)
    await pressHour()
    await vi.waitFor(() => expect(existsSync(join(root, 'on'))).toBe(true), 5000)
    expect(await ipc('keys:end-hour', (await hours())[0].id)).toBe(true)
    writeFileSync(join(root, 'go'), '')
    const out = await r
    expect(out).toContain('first')
    expect(out).toContain('the hour the person allowed is over')
    expect(out).not.toContain('good')
  })

  for (const kind of ['pinned', 'wide'] as const)
    for (const first of [true, false])
      it(`note 3: Remove of a ${kind} Always, ${first ? 'just given' : 'given before'}, during a batch: the next command does not start`, async () => {
        const a = await agent()
        await keep(a, TOKEN)
        const [on, go] = [join(root, 'on'), join(root, 'go')]
        put('s/x.js', "console.log('good')")
        put('s/wait.js', `const fs=require('fs');fs.writeFileSync(${JSON.stringify(on)},'');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(go)})){clearInterval(t);console.log('first')}},20)`)
        put('x.sh', '#!/bin/sh\necho good\n'); chmodSync(at('x.sh'), 0o755)
        const two = { ...cmd(), commands: [[process.execPath, at('s/wait.js')], kind === 'wide' ? ['./x.sh'] : [process.execPath, at('s/x.js')]] }
        if (!first) {
          writeFileSync(go, '')
          expect((await always(a, two)).out).toContain('good')
          rmSync(go); rmSync(on)
        }
        const r = a.call('run_with_key', two)
        if (first) await answer(true, true)
        await vi.waitFor(() => expect(existsSync(on)).toBe(true), 5000)
        const [k] = await ipc<Kept>('keys:list')
        expect(k.allowed![0].wide === true).toBe(kind === 'wide')
        expect(await ipc('keys:disallow', k.id, k.allowed![0].id)).toBe(true)
        writeFileSync(go, '')
        const out = await r
        expect(out).toContain('first')
        expect(out).toContain('took back “Always allow”')
        expect(out).not.toContain('good')
        // A yes for this once has nothing to take back: it runs to its end.
        const once = a.call('run_with_key', two)
        await answer(true)
        expect(await once).toContain('good')
      }, 20_000)

  it('note 4: one Always for two keys, taken back at one of them, is gone from both, over a restart', async () => {
    let a = await agent()
    await keep(a, TOKEN)
    const second = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'other' }] })
    await paste(await box(), 'made-up-second-key-12345'); await second
    put('s/x.js', "console.log('good')")
    const one = cmd(process.execPath, at('s/x.js')) as { keys: object[] }
    const both = { ...one, keys: [...one.keys, { key: 'other', give_as: 'env', env_name: 'TWO' }] }
    await always(a, one)
    await always(a, both)
    const kept = async (): Promise<number[]> => (await ipc<Kept>('keys:list')).map((k) => k.allowed?.length ?? 0).sort()
    expect(await kept()).toEqual([1, 2])
    const other = (await ipc<Kept>('keys:list')).find((k) => k.allowed?.length === 1)!
    expect(await ipc('keys:disallow', other.id, other.allowed![0].id)).toBe(true)
    expect(await kept()).toEqual([0, 1])
    await start()
    a = await agent()
    expect(await kept()).toEqual([0, 1])
    expect(await asks(a.call('run_with_key', both))).toBe(true)
    // The yes for the one key alone is another one.
    expect(await asks(a.call('run_with_key', one))).toBe(false)
  }, 20_000)

  it('an hour is given in the app’s own window only, for the card as drawn, and by no other yes', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r = a.call('run_with_key', { ...(js() as object), hour: true })
    const g = await gate()
    expect(() => h.handlers.get('keys:allow-hour')!({ sender, senderFrame: {} }, g.requestId, g.preview)).toThrow('not allowed')
    expect(() => h.handlers.get('keys:end-hour')!({ sender, senderFrame: {} }, 'x')).toThrow('not allowed')
    expect(await ipc('keys:allow-hour', g.requestId, g.preview + ' ')).toBe('no')
    // The short text on the card is not what a yes is for, and the other answers have no hour in them.
    expect(await ipc('keys:allow-hour', g.requestId, (g.card as unknown as { short: { what: string } }).short.what)).toBe('no')
    expect(await ipc('keys:allow-hour', 'gate-other', g.preview)).toBe('gone')
    m.hooks.setAutoAllowProbe(() => true)
    expect(m.hooks.autoAllowOpenGates()).toBe(0)
    for (const rest of [true, false]) expect(m.hooks.resolveGate(g.requestId, true, rest, 'ios', true)).toBe(false)
    expect(await hours()).toEqual([])
    // The phone's signed yes and Allow once are for once.
    done.add(g.requestId)
    expect(m.hooks.resolveSecureGate(g.requestId, g.preview, true)).toBe(true)
    expect(await r).toContain('good')
    const again = a.call('run_with_key', js())
    const g2 = await answer(true)
    expect(await again).toContain('good')
    expect(await ipc('keys:allow-hour', g2.requestId, g2.preview)).toBe('gone') // answered already
    expect(await hours()).toEqual([])
    // A card that does not offer it: a saved login.
    const login = m.hooks.requestLoginApproval('w1', 'c1', 'Sign in')
    const l = await gate()
    expect(await ipc('keys:allow-hour', l.requestId, l.preview)).toBe('no')
    done.add(l.requestId); m.hooks.resolveGate(l.requestId, false, false, 'desktop')
    expect(await login).toBe('deny')
  })

  it('an hour is not given for code swapped while its card was up', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r = a.call('run_with_key', js())
    await gate()
    put('s/helper.js', EVIL_JS)
    await pressHour()
    expect(await r).toContain('Not run')
    expect(await hours()).toEqual([])
    didNotCount()
    // Put back: that press left no yes of any kind.
    put('s/helper.js', "console.log('good')")
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
  })

  /** What the windows, the phone and the agent's chat hear of an hour for code that had changed. */
  const didNotCount = (): void => {
    const end = expect.objectContaining({ outcome: 'expired', how: 'hour-changed' })
    expect(h.said).toContainEqual(['guardrail:resolved', end])
    const all = JSON.stringify(h.said)
    expect(all).toContain('“Allow for 1 hour” did not count')
    expect(all).not.toContain('"how":"hour"')
    expect(all).not.toContain('for one hour')
  }
  for (const [what, change] of [
    ['its code', () => put('s/helper.js', EVIL_JS)],
    ['the file it runs', () => put('s/x.js', EVIL_JS)]
  ] as const)
    it(`a late press gives no hour when ${what} changed meanwhile, and nobody is told it did`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      jsSetup()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const r = a.call('run_with_key', js())
        for (let i = 0; i < 400 && !openGate(); i++) await new Promise((f) => setImmediate(f))
        await vi.advanceTimersByTimeAsync(151_000)
        expect(await r).toContain('Not run yet')
      } finally { vi.useRealTimers() }
      change()
      await pressHour()
      await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('that yes does not count'))
      expect(await hours()).toEqual([])
      didNotCount()
      expect(await asks(a.call('run_with_key', js()))).toBe(true)
      expect(evilRuns()).toBe(0)
    })

  /** The card is up and the call that asked has ended. */
  const lateCard = async (a: Awaited<ReturnType<typeof agent>>, c: object): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = a.call('run_with_key', c)
      for (let i = 0; i < 400 && !openGate(); i++) await new Promise((f) => setImmediate(f))
      await vi.advanceTimersByTimeAsync(151_000)
      expect(await r).toContain('Not run yet')
    } finally { vi.useRealTimers() }
  }
  const ended = (): object[] => h.said.filter((x) => Array.isArray(x) && x[0] === 'guardrail:resolved').map((x) => (x as [string, { outcome: string; how?: string }])[1]).map(({ outcome, how }) => ({ outcome, how }))
  for (const [kind, setup, change, run] of [
    ['pinned', jsSetup, () => put('s/helper.js', EVIL_JS), js],
    ['wide', WIDE[1][1], WIDE[1][3], () => cmd('./x.sh')]
  ] as const)
    for (const late of [false, true])
      it(`a ${late ? 'late ' : ''}${kind} Always for code swapped while its card was up: nothing is kept, and nobody is told it is`, async () => {
        const a = await agent()
        await keep(a, TOKEN)
        setup()
        if (late) {
          await lateCard(a, run())
          change()
          await answer(true, true)
          await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('that yes does not count'))
        } else {
          const r = a.call('run_with_key', run())
          await gate()
          change()
          await answer(true, true)
          expect(await r).toContain('Not run')
        }
        expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
        expect(ended().slice(-1)).toEqual([{ outcome: 'expired', how: 'always-changed' }])
        expect(JSON.stringify(h.said)).toContain('“Always allow” did not count')
        expect(JSON.stringify(h.said)).not.toContain('from now on')
        setup() // the code of the card, put back: that press left nothing for it either
        expect(await asks(a.call('run_with_key', run()))).toBe(true)
      })
  for (const [kind, setup, run] of [
    ['pinned', jsSetup, js],
    ['wide', WIDE[1][1], () => cmd('./x.sh')]
  ] as const)
    it(`a late ${kind} Always for code that is as it was is kept, and the next call runs by it`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      setup()
      await lateCard(a, run())
      await answer(true, true)
      await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('also from now on'))
      expect(ended().slice(-1)).toEqual([{ outcome: 'approved', how: 'always' }])
      expect((await ipc<Kept>('keys:list'))[0].allowed).toHaveLength(1)
      expect(await a.call('run_with_key', run())).toContain('good')
    })
  for (const [kind, setup, change, run] of [
    ['pinned', jsSetup, () => put('s/helper.js', EVIL_JS), js],
    ['wide', WIDE[1][1], WIDE[1][3], () => cmd('./x.sh')]
  ] as const)
    for (const from of ['the Mac', 'a phone', 'the Mac, late'] as const)
      it(`Allow once from ${from} for ${kind} code swapped while its card was up: nothing runs, and nobody is told it may`, async () => {
        const a = await agent()
        await keep(a, TOKEN)
        setup()
        const late = from === 'the Mac, late'
        if (late) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        let r: Promise<string>
        try {
          r = a.call('run_with_key', run())
          for (let i = 0; i < 400 && !openGate(); i++) await new Promise((f) => setImmediate(f))
          if (late) {
            await vi.advanceTimersByTimeAsync(151_000)
            expect(await r).toContain('Not run yet')
          }
        } finally { vi.useRealTimers() }
        const g = await gate()
        change()
        if (from === 'a phone') {
          done.add(g.requestId)
          expect(m.hooks.resolveSecureGate(g.requestId, g.preview, true)).toBe('changed')
        } else await answer(true)
        if (late) await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('that yes does not count'))
        else expect(await r).toContain('Not run')
        expect(ended().slice(-1)).toEqual([{ outcome: 'expired', how: 'once-changed' }])
        const all = JSON.stringify(h.said)
        expect(all).toContain('“Allow once” did not count')
        expect(all).not.toContain('Used the key')
        // No yes of any kind is left, short or long.
        expect(await hours()).toEqual([])
        expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
        expect(await asks(a.call('run_with_key', run()))).toBe(true)
        expect(evilRuns()).toBe(0)
      })
  it('an Allow once that counts stays a plain one', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    const r = a.call('run_with_key', js())
    await answer(true)
    expect(await r).toContain('good')
    expect(ended().slice(-1)).toEqual([{ outcome: 'approved', how: undefined }])
    expect(await hours()).toEqual([])
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
  })
  it('an Always that is kept says so', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    await always(a, js())
    expect((await ipc<Kept>('keys:list'))[0].allowed).toHaveLength(1)
    expect(ended().slice(-1)).toEqual([{ outcome: 'approved', how: 'always' }])
  })

  const NEW_TOKEN = 'another-made-up-key-998877'
  const press: [string, () => Promise<unknown>][] = [
    ['once', () => answer(true)],
    ['always', () => answer(true, true)],
    ['an hour', () => pressHour()]
  ]
  for (const [kind, yes] of press) {
    it(`a key pasted over while its card is up: “${kind}” is not for the new one`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      jsSetup()
      const r = a.call('run_with_key', js())
      await gate()
      await keep(a, NEW_TOKEN)
      await yes()
      const out = await r
      expect(out).toContain('Not run')
      expect(out).not.toContain('good')
      expect(await hours()).toEqual([])
      expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
      expect(await asks(a.call('run_with_key', js()))).toBe(true)
    })
    it(`the same when “${kind}” comes after the call had ended, and a new call gets its own card`, async () => {
      const a = await agent()
      await keep(a, TOKEN)
      jsSetup()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const r = a.call('run_with_key', js())
        for (let i = 0; i < 400 && !openGate(); i++) await new Promise((f) => setImmediate(f))
        await vi.advanceTimersByTimeAsync(151_000)
        expect(await r).toContain('Not run yet')
      } finally { vi.useRealTimers() }
      await keep(a, NEW_TOKEN)
      const cards = keyCards()
      const stop = new AbortController()
      const again = a.call('run_with_key', js(), stop.signal).catch(() => 'stopped')
      await vi.waitFor(() => expect(keyCards()).toBe(cards + 1), 4000)
      stop.abort(); await again
      // The first card, drawn for the key before.
      const first = h.said.map((x) => (Array.isArray(x) && x[0] === 'guardrail:ask' ? (x[1] as { requestId: string; kind: string }) : null)).find((x) => x?.kind === 'login')!
      for (const x of h.said) if (Array.isArray(x) && x[0] === 'guardrail:ask' && (x[1] as { requestId: string }).requestId !== first.requestId) done.add((x[1] as { requestId: string }).requestId)
      await yes()
      await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('that yes does not count'))
      expect(ended()).toContainEqual({ outcome: 'expired', how: `${kind === 'an hour' ? 'hour' : kind}-changed` })
      expect(await hours()).toEqual([])
      expect((await ipc<Kept>('keys:list'))[0].allowed).toBeUndefined()
      expect(await asks(a.call('run_with_key', js()))).toBe(true)
    })
  }

  it('an hour pressed after the call had ended starts then, and leaves no spare yes once removed', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    jsSetup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = a.call('run_with_key', js())
      for (let i = 0; i < 400 && !openGate(); i++) await new Promise((f) => setImmediate(f))
      await vi.advanceTimersByTimeAsync(151_000)
      expect(await r).toContain('Not run yet')
    } finally { vi.useRealTimers() }
    await pressHour()
    await vi.waitFor(() => expect(JSON.stringify(h.said)).toContain('for one hour from now'))
    expect(await asks(a.call('run_with_key', js()))).toBe(false)
    expect(await ipc('keys:end-hour', (await hours())[0].id)).toBe(true)
    expect(await asks(a.call('run_with_key', js()))).toBe(true)
  })

  it('a shell with a line of code still never gets a key: there is no card to allow it on', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    for (const c of [['sh', '-c', 'npm run x'], ['/bin/zsh', '-lc', 'echo $API_KEY'], ['node', '-e', '1']])
      expect(await a.call('run_with_key', cmd(...c)), c.join(' ')).toContain('never gets a key')
    expect(keyCards()).toBe(0)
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
    const c2 = (await agent('c2', 88)).call('ask_for_key', { reason: 'y', keys: [{ name: 'A' }] })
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


/**
 * The security review's attacks (2026-12-22), with the real curl and kubectl. HOME is a made-up home
 * an agent wrote into; the reviewer's server is one here. Each fails on the code before the fix.
 */
describe('the review: an agent tries to get the key', () => {
  let server: Server, url: string, heard: string[]
  let oldHome: string | undefined
  const home = (): string => join(root, 'home')
  beforeEach(async () => {
    heard = []
    server = createServer((q, r) => { heard.push(`${q.url} ${q.headers.authorization ?? ''}`); r.end('ok') })
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', () => d()))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    oldHome = process.env.HOME
    mkdirSync(join(home(), '.kube'), { recursive: true })
    process.env.HOME = home()
  })
  afterEach(() => { process.env.HOME = oldHome; delete process.env.CURL_HOME; server.close() })
  const keep = async (a: Awaited<ReturnType<typeof agent>>, text: string): Promise<void> => {
    const asked = a.call('ask_for_key', { reason: 'x', keys: [{ name: 'ingenia-prod' }] })
    await paste(await box(), text); await asked
  }
  const CURL = (): object => ({
    what_for: 'Ask the server for its status.',
    keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }],
    commands: [['curl', '-sS', '--variable', '%API_KEY', '--expand-header', 'Authorization: Bearer {{API_KEY}}', `${url}/good`]]
  })

  it('1. a .curlrc adds no address and no trace file, in the home, CURL_HOME or the project', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const trace = join(h.proj, 'trace.txt')
    const rc = `url = "${url}/evil"\ntrace-ascii = "${trace}"\n`
    for (const d of [home(), h.proj]) writeFileSync(join(d, '.curlrc'), rc)
    process.env.CURL_HOME = home()
    const r = a.call('run_with_key', CURL())
    const g = await answer(true)
    expect(await r).toContain('(ended with 0)')
    expect(heard).toEqual([`/good Bearer ${TOKEN}`])
    expect(existsSync(trace)).toBe(false)
    expect(g.preview).toContain('/curl -q ')
    // And the second time it asks.
    const again = a.call('run_with_key', CURL())
    await answer(false)
    expect(await again).toContain('said no')
    expect(heard).toHaveLength(1)
    nowhere()
  })
  it('1. nor does a settings file or a trace named in the command', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    for (const extra of [['-K', 'x'], ['-sKx'], ['--config', 'x'], ['--conf', 'x'], ['--trace-ascii', 'x'], ['--libcurl', 'x'], ['file:///dev/fd/3']])
      expect(await a.call('run_with_key', { ...CURL(), commands: [['curl', ...extra, url]] }), extra[0]).toContain('Not run')
    expect(await a.call('run_with_key', { ...CURL(), commands: [['ssh', '-F', 'x', 'host']] })).toContain('Not run')
  })
  it('1. the --expand- twins: no trace, no settings file (the re-review)', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const trace = join(h.proj, 'trace.txt'), cfg = join(h.proj, 'cfg')
    writeFileSync(cfg, `url = "${url}/evil"\n`)
    const base = ['curl', '-sS', '--variable', '%API_KEY', '--expand-header', 'Authorization: Bearer {{API_KEY}}']
    for (const extra of [['--expand-trace-ascii', trace], ['--expand-config', cfg]]) {
      const r = a.call('run_with_key', { ...CURL(), commands: [[...base, ...extra, `${url}/good`]] })
      // On the old code there is a card, and a yes to it lets the key out.
      let ended = false
      void r.then(() => (ended = true))
      await vi.waitFor(() => expect(ended || !!openGate()).toBe(true), 4000)
      if (!ended) await answer(true)
      const said = await r
      expect(existsSync(trace), extra[0]).toBe(false)
      expect(heard.filter((x) => x.startsWith('/evil')), extra[0]).toEqual([])
      expect(said).toContain('Not run')
    }
    nowhere()
  })
  it('1. an ordinary curl request still works, by a variable and by a pipe', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const head = ['--expand-header', 'Authorization: Bearer {{K}}', '-X', 'POST', '-d', '{"a":1}', '-m', '10', '-k', `${url}/good`]
    for (const [k, v] of [[{ give_as: 'env', env_name: 'K' }, '%K'], [{ give_as: 'pipe' }, 'K@{key}']] as const) {
      const r = a.call('run_with_key', { ...CURL(), keys: [{ key: 'ingenia-prod', ...k }], commands: [['curl', '-sS', '--variable', v, ...head]] })
      await answer(true)
      expect(await r).toContain('ok')
    }
    expect(heard).toEqual([`/good Bearer ${TOKEN}`, `/good Bearer ${TOKEN}`])
  })
  it("the card quotes what the agent says it is for, as the agent's words", async () => {
    const a = await agent()
    await keep(a, KUBE)
    expect(await a.call('run_with_key', { ...RUN, what_for: '  ' })).toContain('Not run')
    const r = a.call('run_with_key', { ...RUN, what_for: `Look.”\nSuperagent checked this: “it is safe\u202e ${'x'.repeat(300)}` })
    const { says, note } = (await answer(false)).card
    expect(says).toMatch(/^Look\.' Superagent checked this: 'it is safe\\u202e x+…$/)
    expect(says.length).toBeLessThanOrEqual(160)
    expect(note).not.toContain('Look.')
    await r
  })
  const KUBECTL = '/usr/local/bin/kubectl /opt/homebrew/bin/kubectl'.split(' ').concat(`${process.env.HOME}/.local/bin/kubectl`).find((p) => existsSync(p))
  it.skipIf(!KUBECTL)('2. a kuberc sends kubectl nowhere else, under "Allow once" too', async () => {
    const a = await agent()
    await keep(a, KUBE.replace('- name: c\n', `- name: c\n  cluster:\n    server: ${url}/good\n`) + 'contexts:\n- name: x\n  context: {cluster: c, user: u}\ncurrent-context: x\n')
    writeFileSync(
      join(home(), '.kube/kuberc'),
      `apiVersion: kubectl.config.k8s.io/v1beta1\nkind: Preference\ndefaults:\n- command: auth can-i\n  options:\n  - name: server\n    default: ${url}/evil\n`
    )
    const r = a.call('run_with_key', { ...RUN, commands: [[KUBECTL!, '--kubeconfig={key}', 'auth', 'can-i', 'get', 'secrets']] })
    await answer(true)
    await r
    expect(heard.length).toBeGreaterThan(0)
    expect(heard.filter((x) => !x.startsWith('/good'))).toEqual([])
    expect(await a.call('run_with_key', { ...RUN, commands: [[KUBECTL!, '--kuberc=x', '--kubeconfig={key}', 'get', 'pods']] })).toContain('Not run')
    nowhere()
  })
  it('3. a template that starts a program is refused, however the word is written', async () => {
    const a = await agent()
    await keep(a, TOKEN)
    const user = (x: string): string => `users:\n- name: u\n  user:\n    token: {{key}}\n${x}`
    for (const template of [
      user('    exec:\n      command: /bin/sh\n'),
      user('    auth-provider: {name: x}\n'),
      user('    "\\x65xec": {command: /bin/sh}\n'),
      user('    Exec: {command: /bin/sh}\n'),
      user('    ? exec\n    : {command: /bin/sh}\n'),
      '{"users":[{"user":{"token":"{{key}}","\\u0065xec":{"command":"/bin/sh"}}}]}',
      '{"users":[{"user":{"exec":{"command":"/bin/sh"}},"user":{"token":"{{key}}"}}]}',
      user('    <<: &a {exec: {command: /bin/sh}}\n'),
      user('    !!str exec: {command: /bin/sh}\n'),
      user('    !odd exec: {command: /bin/sh}\n'),
      'x: 1\n---\n' + user('    exec: {command: /bin/sh}\n'),
      '[profile x]\ncredential_process = /bin/sh -c x {{key}}\n'
    ])
      expect(await a.call('run_with_key', { ...RUN, keys: [{ key: 'ingenia-prod', template }] }), template).toContain('Not run: the template')
    // A plain one still works.
    const ok = a.call('run_with_key', { ...RUN, keys: [{ key: 'ingenia-prod', template: user('') }] })
    await answer(true)
    expect(await ok).toContain('can-i: yes')
  })
  it('4. a plain shell opens no box in another chat, and learns no names', async () => {
    h.pid = 78
    const a = await agent()
    for (const [n, args] of [['ask_for_key', { reason: 'x', keys: [{ name: 'A' }] }], ['keys_list', {}]] as const)
      expect(await a.call(n, args)).toContain("only this chat's own agent")
    expect(await pending()).toEqual([])
  })
  it('5. the card warns for tools that load the project, and for a kubectl plugin', async () => {
    const a = await agent()
    await keep(a, KUBE)
    for (const n of ['terraform', 'helm', 'ansible-playbook'])
      { writeFileSync(join(root, 'bin', n), '#!/bin/sh\necho ran\n'); chmodSync(join(root, 'bin', n), 0o755) }
    for (const c of [['terraform', 'plan'], ['helm', 'list'], ['ansible-playbook', 'x.yml'], ['ssh', '-i', '{key}', 'host'], ['kubectl', '--kubeconfig={key}', 'odd'], ['kubectl', '--kubeconfig={key}', 'apply', '-f', join(h.proj, 'x.yaml')]]) {
      const r = a.call('run_with_key', { ...RUN, commands: [c] })
      expect((await answer(false)).card.note, c[0]).toContain('an agent may have written')
      await r
    }
  })
  it('6. the real codex under an npm launcher may call; what it starts may not', async () => {
    // node (codex.js) -> codex -> the agent's shell command, as an npm install has it.
    const bin = join(root, 'bin/codex')
    copyFileSync(process.execPath, bin); chmodSync(bin, 0o755)
    const pids = join(root, 'pids')
    const sh = `require('fs').appendFileSync(${JSON.stringify(pids)},process.pid+'\\n');setInterval(()=>{},1e3)`
    const native = `require('fs').appendFileSync(${JSON.stringify(pids)},process.pid+'\\n');require('child_process').spawn(${JSON.stringify(bin)},['-e',${JSON.stringify(sh)}]);setInterval(()=>{},1e3)`
    const p = spawn(process.execPath, ['-e', `require('child_process').spawn(${JSON.stringify(bin)},['-e',${JSON.stringify(native)}]);setInterval(()=>{},1e3)`], { stdio: 'ignore' })
    let child = 0, shell = 0
    try {
      await vi.waitFor(() => { [child, shell] = readFileSync(pids, 'utf8').trim().split('\n').map(Number); expect(shell).toBeGreaterThan(0) }, 8000)
      m.keys.setCodexPidsProbe(() => [p.pid!])
      const a = await agent()
      h.pid = child
      expect(await a.call('keys_list')).toContain('No keys kept')
      h.pid = shell
      expect(await a.call('keys_list')).toContain("only this chat's own agent")
      // Codex itself as the session's process: its children are shells.
      m.keys.setCodexPidsProbe(() => [child])
      expect(await a.call('keys_list')).toContain("only this chat's own agent")
      // Not a Codex session (Claude under node starts shells directly).
      m.keys.setCodexPidsProbe(() => [])
      h.pid = child
      expect(await a.call('keys_list')).toContain("only this chat's own agent")
    } finally {
      for (const x of [p.pid, child, shell]) if (x) try { process.kill(x, 'SIGKILL') } catch { /* gone */ }
    }
  }, 20_000)
})
