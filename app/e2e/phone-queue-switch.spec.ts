import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig, shoot, type Rig } from './_user-apps'

/**
 * A message queued from the phone while its chat's agent is swapped out (phone-queue.ts): it reaches
 * the agent that runs the chat afterwards, once, and never the one being left. Stand-in agents only.
 *
 * The phone's own door is a function inside main, so this needs a build with one line at the end of
 * companion/rpc.ts, never committed: `(globalThis as any).__review716rpc = handleRpc`. Without it the
 * specs skip. COVE_APP_OUT names that build, COVE_PERF_DATA a data_copy, QUEUE_SHOTS where pictures go.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.QUEUE_SHOTS

const HEAD = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...o }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const lines = (each) => { let buf = ''; process.stdin.on('data', (c) => { buf += c; let i
  while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l) } catch { continue } each(m) } }) }
const page = (cwd, text) => { const p = (/page:([a-z]+)/.exec(text) || [])[1]
  if (p && path.basename(cwd) === 'files') fs.copyFileSync(path.join(process.env.FAKE_PAGES, p + '.html'), path.join(cwd, 'index.html')) }
const ms = (text) => text.includes('LONG') ? 12000 : 900
`
const CODEX = `${HEAD}
if (process.argv.includes('--version')) { console.log('codex 0.100.0'); process.exit() }
if (process.argv.includes('login')) { if (process.env.FAKE_NO_CODEX) process.exit(1); console.error('Logged in using ChatGPT'); process.exit() }
if (!process.argv.includes('app-server')) process.exit()
let cwd = '', sid = 'fake-codex-' + process.pid
lines((m) => {
  if (m.id === undefined) return
  let result = {}
  if (/^thread\\/(start|resume)$/.test(m.method)) { cwd = m.params.cwd; result = { thread: { id: sid } } }
  if (m.method === 'turn/start') result = { turn: { id: 'turn1' } }
  if (m.method === 'model/list') result = { data: [{ id: 'gpt-5.3-codex', model: 'gpt-5.3-codex', displayName: 'Codex stand-in', isDefault: true }] }
  out({ id: m.id, result })
  if (m.method !== 'turn/start') return
  out({ method: 'turn/started', params: { threadId: sid, turn: { id: 'turn1' } } })
  const text = m.params.input.map((p) => p.text || '').join('')
  log({ by: 'codex', got: text })
  setTimeout(() => {
    page(cwd, text); log({ by: 'codex', done: text })
    out({ method: 'item/completed', params: { threadId: sid, item: { type: 'agentMessage', id: 'a' + Math.random(), text: 'Codex did it.' } } })
    out({ method: 'turn/completed', params: { threadId: sid, turn: { id: 'turn1', status: 'completed' } } })
  }, ms(text))
})
`
const CLAUDE = `${HEAD}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const who = process.env.CLAUDE_CODE_OAUTH_TOKEN ? 'second' : 'login', limited = process.env.FAKE_LIMIT && who === 'login'
const session_id = 's-' + process.pid
out({ type: 'system', subtype: 'init', session_id, model: 'claude-opus-5-6', tools: [] })
process.on('SIGINT', () => process.exit(0))
lines((m) => {
  if (m.type !== 'user') return
  const text = [].concat(m.message.content).map((p) => p.text || p).join('')
  log({ by: 'claude', who, got: text })
  setTimeout(() => {
    if (limited) return out({ type: 'result', subtype: 'error_during_execution', session_id, is_error: true, result: "You've hit your usage limit" })
    page(process.cwd(), text); log({ by: 'claude', who, done: text })
    out({ type: 'assistant', session_id, message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'Claude did it.' }] } })
    out({ type: 'result', subtype: 'success', session_id, is_error: false, result: 'done' })
  }, limited ? 3000 : ms(text))
})
`
interface Run { by: string; who?: string; got?: string; done?: string }

async function start(env: Record<string, string> = {}): Promise<{ r: Rig; app: ElectronApplication; page: Page; bare: boolean }> {
  const r = rig()
  const scratch = join(r.tmp, 'proj')
  const git = (...a: string[]): void => void execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd: scratch })
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'start')
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(r.data, f)])
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), `update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}';`])
  }
  const bin = join(r.tmp, 'home', '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  const put = (file: string, text: string): void => { writeFileSync(file, text); chmodSync(file, 0o755) }
  for (const d of [bin, join(r.tmp, 'bin')]) { put(join(d, 'codex'), CODEX); put(join(d, 'claude'), CLAUDE) }
  put(join(r.tmp, 'claude'), CLAUDE)
  for (const p of ['one', 'two']) writeFileSync(join(r.pages, `${p}.html`), `<!doctype html><title>${p}</title><h1>${p}</h1>`)
  const { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '0', ...env })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('env:detect')
    ipcMain.handle('env:detect', () => ({ claude: { installed: true, loggedIn: true }, codex: { installed: true, loggedIn: true }, antigravity: { installed: false, loggedIn: false } }))
  })
  const bare = !(await app.evaluate(() => '__review716rpc' in globalThis))
  return { r, app, page, bare }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const tools = (r: Rig, app: ElectronApplication) => {
  const runs = (tag: string): Run[] =>
    readFileSync(r.log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Run).filter((x) => (x.got ?? x.done ?? '').includes(tag))
  return {
    rpc: (method: string, params: unknown) =>
      // Not from inside evaluate itself: the inspector can break in on the middle of a query of the app's,
      // which nothing in the app can, and SQLite then refuses the call.
      app.evaluate(async (_e, a) => {
        await new Promise((r) => setImmediate(r))
        return (globalThis as unknown as { __review716rpc: (m: string, p: unknown) => Promise<{ ok: boolean; result?: { id?: string } }> }).__review716rpc(a.method, a.params)
      }, { method, params }),
    got: (tag: string) => runs(tag).filter((x) => x.got).map((x) => x.who ?? x.by),
    done: (tag: string) => runs(tag).filter((x) => x.done).map((x) => x.by),
    row: (sql: string) => execFileSync('/usr/bin/sqlite3', ['-readonly', join(r.data, 'cove.db'), sql], { encoding: 'utf8' }).trim()
  }
}

for (const part of ['switch', 'model', 'rest', 'window'])
test(`the queue follows the chat to the agent it is given: ${part}`, async () => {
  test.setTimeout(120_000)
  const { r, app, page, bare } = await start()
  try {
    test.skip(bare, 'needs the build with the phone’s door')
    const { rpc, got, done, row } = tools(r, app)
    const project = await page.evaluate(async () => {
      const on = (await window.cove.conductorOverview())[0]
      if (on) return on.workspaceId
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.kind === 'app' || w.path)!
      await window.cove.conductorEnable(ws.id, [])
      return ws.id
    })
    const make = async (kind: string, tag: string): Promise<string> => {
      const copy = join(r.tmp, 'proj', '.worktrees', tag)
      if (kind === 'copy') execFileSync('git', ['worktree', 'add', '-q', '-b', tag, copy], { cwd: join(r.tmp, 'proj') })
      const id = await page.evaluate(async ({ kind, tag, copy, project }) => {
        if (kind === 'app') {
          const m = await window.cove.userApps.make(`${tag}-make page:one`, 'codex')
          return (await window.cove.userApps.list()).find((a) => a.id === m!.id)!.chatId
        }
        const ws = kind === 'plain' ? (await window.cove.desktopChatHome()).workspaceId : project
        const id = await window.cove.chatCreate(ws, kind === 'copy' ? copy : undefined)
        await window.cove.chatUpdate(id, { provider: 'codex' })
        if (kind === 'conductor' && !(await window.cove.conductorConnect(ws, id))) throw new Error('not connected')
        return id
      }, { kind, tag, copy, project })
      if (kind === 'app') await expect.poll(() => done(`${tag}-make`).length, { timeout: 40_000 }).toBe(1)
      await expect.poll(async () => (await page.evaluate((id) => window.cove.agentPhase(id), id))?.inTurn ?? false).toBe(false)
      return id
    }
    const queued = (chatId: string): number => Number(row(`select count(*) from queued_sends where chatId='${chatId}'`))
    const provider = (chatId: string): string => row(`select provider from chats where id='${chatId}'`)
    const working = async (chatId: string, tag: string): Promise<void> => {
      await rpc('chat.send', { chatId, text: `${tag}-first LONG`, localId: `${tag}-l1` })
      await expect.poll(() => got(`${tag}-first`).length, { timeout: 40_000 }).toBe(1)
      const q = await rpc('chat.queueSend', { chatId, text: `${tag}-queued page:two` })
      expect(q.result?.id, `${tag} really queued: ${JSON.stringify(q)}`).toBeTruthy()
    }
    const settled = async (chatId: string, tag: string, by: string[]): Promise<void> => {
      await expect.poll(() => done(`${tag}-queued`), { timeout: 40_000, message: `${tag} finished by` }).toEqual(by)
      await expect.poll(() => queued(chatId), { message: `${tag} rows left` }).toBe(0)
    }
    const report: string[] = []
    const kinds = ['plain', 'copy', 'conductor', 'app']
    await Promise.all([
      ...(part === 'switch' ? kinds : []).map(async (kind) => {
        const tag = `sw-${kind}`, chatId = await make(kind, tag)
        await working(chatId, tag)
        await rpc('chat.setAgent', { chatId, provider: 'claude' })
        await settled(chatId, tag, ['claude'])
        await rpc('chat.send', { chatId, text: `${tag}-next`, localId: `${tag}-l2` })
        await expect.poll(() => done(`${tag}-next`), { timeout: 30_000 }).toEqual(['claude'])
        expect(provider(chatId)).toBe('claude')
        // Claude's recap of the chat names it too.
        expect(done(`${tag}-first`), 'the agent that was left finished nothing').not.toContain('codex')
        expect(got(`${tag}-queued`)).toEqual(['login'])
        report.push(`switch ${kind}: queued message by claude once, next by claude, stored claude`)
      }),
      ...(part === 'model' ? kinds : []).map(async (kind) => {
        const tag = `mo-${kind}`, chatId = await make(kind, tag)
        await working(chatId, tag)
        await rpc('chat.send', { chatId, text: `${tag}-other`, model: 'gpt-5.3-codex', localId: `${tag}-l2` })
        await settled(chatId, tag, ['codex'])
        expect(done(`${tag}-other`)).toEqual(['codex'])
        expect(got(`${tag}-queued`)).toEqual(['codex'])
        report.push(`model ${kind}: both messages finished once, queue empty`)
      }),
      part === 'rest' && (async () => {
        const tag = 'twice', chatId = await make('plain', tag)
        await working(chatId, tag)
        await rpc('chat.setAgent', { chatId, provider: 'claude' })
        await rpc('chat.setAgent', { chatId, provider: 'codex' })
        await settled(chatId, tag, ['codex'])
        expect(provider(chatId)).toBe('codex')
        report.push('twice quickly: finished once, by the last pick')
      })(),
      part === 'rest' && (async () => {
        const tag = 'stop', chatId = await make('plain', tag)
        await working(chatId, tag)
        await rpc('chat.interrupt', { chatId })
        await page.waitForTimeout(5000)
        expect(got(`${tag}-queued`)).toEqual([])
        expect(queued(chatId)).toBe(1)
        await rpc('chat.send', { chatId, text: `${tag}-next`, localId: `${tag}-l2` })
        await settled(chatId, tag, ['codex'])
        report.push('plain Stop: stays queued, goes after the next turn')
      })()
    ])
    if (part !== 'window') return console.log(report.join('\n'))
    // The same with the chat open on the Mac: its window owns the agent and restarts it itself.
    const tag = 'win', chatId = await make('plain', tag)
    const workspaceId = row(`select workspaceId from chats where id='${chatId}'`)
    await app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', t), { chatId, workspaceId })
    const box = page.locator(`[data-chat-view="${chatId}"] textarea.easy-input:visible`).first()
    await box.fill(`${tag}-first LONG`)
    await box.press('Enter')
    await expect.poll(() => got(`${tag}-first`).length, { timeout: 30_000 }).toBe(1)
    await rpc('chat.queueSend', { chatId, text: `${tag}-queued` })
    await rpc('chat.setAgent', { chatId, provider: 'claude' })
    await settled(chatId, tag, ['claude'])
    expect(provider(chatId)).toBe('claude')
    report.push('open on the Mac, switched from the phone: by claude once')
    if (SHOTS)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
        await page.reload()
        await page.waitForSelector('.sidebar')
        await app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', t), { chatId, workspaceId })
        await expect(page.locator(`[data-chat-view="${chatId}"]`).getByText('Claude did it.')).toBeVisible()
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme)
        await shoot(app, page, null, join(SHOTS, `phone-queue-switched-${theme}.png`))
      }
    console.log(report.join('\n'))
  } finally {
    await app.close().catch(() => {})
    if (process.env.QUEUE_DEBUG) execFileSync('sh', ['-c', `cp '${r.log}' '${process.env.QUEUE_DEBUG}/${part}-runs.log'; cp '${r.data}'/*.log '${process.env.QUEUE_DEBUG}/'; ls -R '${r.data}' | grep -i log > '${process.env.QUEUE_DEBUG}/ls'`])
  }
})

for (const [to, by] of [['another account', 'second'], ['another agent', 'codex'], ['nobody: all are out', '']])
  test(`a usage limit moves the chat to ${to}: the queue goes after what was cut off, or stays`, async () => {
    test.setTimeout(90_000)
    const { r, app, page, bare } = await start({ FAKE_LIMIT: '1', ...(by ? {} : { FAKE_NO_CODEX: '1' }) })
    try {
      test.skip(bare, 'needs the build with the phone’s door')
      const { rpc, got, done, row } = tools(r, app)
      if (by === 'second') await page.evaluate((t) => window.cove.accountsAddClaude('Second account', t), 'sk-ant-oat01-' + 'e2e'.repeat(14))
      const chatId = await page.evaluate(async () => {
        const id = await window.cove.chatCreate((await window.cove.desktopChatHome()).workspaceId)
        await window.cove.chatUpdate(id, { provider: 'claude' })
        return id
      })
      await rpc('chat.send', { chatId, text: 'lim-first', localId: 'l1' })
      await expect.poll(() => got('lim-first').length, { timeout: 30_000 }).toBe(1)
      for (const t of ['lim-queued-a', 'lim-queued-b']) expect((await rpc('chat.queueSend', { chatId, text: t })).result?.id).toBeTruthy()
      const left = (): number => Number(row(`select count(*) from queued_sends where chatId='${chatId}'`))
      if (by) {
        await expect.poll(() => [done('lim-queued-a'), done('lim-queued-b')], { timeout: 40_000 }).toEqual(Array(2).fill([by === 'codex' ? 'codex' : 'claude']))
        expect(got('lim-queued-a')).toEqual([by])
        expect(got('lim-queued-b')).toEqual([by])
        await expect.poll(left).toBe(0)
        expect(done('lim-first').length, 'what was cut off runs again on its own').toBeLessThanOrEqual(1)
      } else {
        await page.waitForTimeout(9000)
        console.log('no other account: reached', got('lim-queued'), 'left', left())
        expect(got('lim-queued')).toEqual([])
        expect(left()).toBe(2)
      }
    } finally {
      await app.close().catch(() => {})
    }
  })
