// Opens the BUILT app (out/) as a hidden test copy with made-up projects and stand-in agents, so the landing hero can be
// copied from the real thing: its pictures (to compare) and its own markup and styles (docs/hero-app.js, see
// landing-hero-capture.mjs). Nothing of the person's is read: empty home, empty stores, invented names.
import { _electron as electron } from 'playwright'
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'sam@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-6', tools: [] }) + '\\n')
const fs = require('fs'), dir = process.env.HERO_SCRIPT
let script = '', sent = 0
// Which chat this is: the one whose first message was just sent to it.
process.stdin.on('data', (d) => { if (!script) for (const [file, words] of JSON.parse(fs.readFileSync(dir + '/chats.json', 'utf8'))) if (String(d).includes(words)) script = dir + '/' + file })
// A real turn, as far as the app can tell: lines appended to the script file are what the agent says and does.
setInterval(() => { if (!script || !fs.existsSync(script)) return; const all = fs.readFileSync(script, 'utf8').split('\\n').slice(0, -1); for (; sent < all.length; sent++) process.stdout.write(all[sent] + '\\n') }, 100)
`

/** projects: [{ name, chats: [title], events: { main: [data], [i]: [data] } }] */
export async function openDemo(projects) {
  const tmp = mkdtempSync(join(tmpdir(), 'hero-app-'))
  const dir = (n) => { const d = join(tmp, n); mkdirSync(d, { recursive: true }); return d }
  const data = dir('data'), home = dir('home'), bin = dir('bin')
  dir('home/.claude'); dir('home/.Trash')
  writeFileSync(join(home, '.claude/settings.json'), '{}'); writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(tmp, 'claude'), FAKE); chmodSync(join(tmp, 'claude'), 0o755)
  for (const b of ['codex', 'agy', 'gemini']) { writeFileSync(join(bin, b), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, b), 0o755) }
  const paths = projects.map((p) => { const d = dir('home/' + p.name.toLowerCase()); writeFileSync(join(d, 'README.md'), `# ${p.name}\n`); return d })
  const entry = join(appDir, 'out/main/quiet-launch.cjs')
  copyFileSync(join(appDir, 'e2e/quiet-launch.cjs'), entry)
  const launch = () => electron.launch({
    colorScheme: null, args: ['--use-mock-keychain', '--password-store=basic', '--force-device-scale-factor=2', entry],
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COVE_E2E_QUIET: '1', COVE_MCP_URL: '', COVE_HOOK_URL: '', COVE_NO_GIT_FETCH: '1', COVE_USER_DATA: data,
      COVE_E2E_PROJECT: paths[0], COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), COVE_E2E_AGY_BIN: '/usr/bin/false', HERO_SCRIPT: dir('turns'), COVE_RELAY_URL: 'ws://127.0.0.1:9', HOME: home, NODE_ENV: 'production' }
  })
  const ready = async (app) => {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => { for (const k of ['cove.onboarded', 'cove.connectionsOffered']) localStorage.setItem(k, '1'); localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.stripApps.v1', JSON.stringify({ builtins: ['files', 'board', 'term', 'browser'], removed: [] })) })
    await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
      await new Promise((r) => setImmediate(r))
      ipcMain.removeHandler('env:detect')
      ipcMain.handle('env:detect', () => ({ claude: { installed: true, loggedIn: true }, codex: { installed: true, loggedIn: false }, antigravity: { installed: false, loggedIn: false } }))
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload(); await page.waitForSelector('.sidebar', { timeout: 60_000 })
    return page
  }
  const app = await launch(), page = await ready(app)
  const made = await page.evaluate(async ({ projects, paths }) => {
    const tree = await window.cove.storeTree(), group = tree[0].id, first = tree.flatMap((g) => g.workspaces)[0], out = []
    for (const [i, p] of projects.entries()) {
      const ws = i === 0 ? first.id : (await window.cove.createWorkspace(group, p.name, paths[i])).workspaceId
      await window.cove.updateWorkspace(ws, { name: p.name })
      const chats = []
      for (const title of p.chats) { const c = await window.cove.chatCreate(ws); await window.cove.chatUpdate(c, { title }); chats.push(c) }
      const st = await window.cove.conductorEnable(ws, chats)
      out.push({ ws, chats, main: st.chatId })
    }
    return out
  }, { projects, paths })

  /** What the sidebar and the agents list are told: [{ agents: [session fields] }], one per project. */
  const state = async (list) => {
    const now = Date.now()
    const full = list.map((agents, i) => ({ ws: made[i].ws, main: made[i].main, name: projects[i].name, sessions: agents.map((a, n) => ({ chatId: made[i].chats[a.i ?? n], ticket: 101 + (a.i ?? n), title: projects[i].chats[a.i ?? n], summary: '', status: a.state === 'working' || a.state === 'needs-you' ? a.state : 'idle', updatedAt: now - n * 1000, ...a })) }))
    await app.evaluate(({ ipcMain, BrowserWindow }, full) => {
      globalThis.__get ??= ipcMain._invokeHandlers?.get('conductor:get')
      for (const c of ['conductor:get', 'conductor:overview']) ipcMain.removeHandler(c)
      ipcMain.handle('conductor:get', (_e, ws) => { const p = full.find((x) => x.ws === ws); return p ? { chatId: p.main, routing: 'auto', sessions: p.sessions, unlinked: [], groups: [], cleanupDays: 0, autoAllow: { on: false, keep: false } } : null })
      const n = (p, s) => p.sessions.filter((x) => x.state === s).length
      ipcMain.handle('conductor:overview', () => full.map((p) => ({ workspaceId: p.ws, name: p.name, mainChatId: p.main, total: p.sessions.length, needsYou: n(p, 'needs-you'), working: n(p, 'working'), waiting: n(p, 'waiting'), later: 0, ready: n(p, 'ready'), idle: 0, done: n(p, 'done'),
        agents: [...p.sessions].sort((a, b) => ['needs-you', 'ready', 'working', 'waiting', 'done'].indexOf(a.state) - ['needs-you', 'ready', 'working', 'waiting', 'done'].indexOf(b.state)).map(({ chatId, title, ticket, state, icon }) => ({ chatId, title, ticket, state, icon })) })))
      for (const p of full) BrowserWindow.getAllWindows()[0].webContents.send('conductor:changed', { workspaceId: p.ws })
    }, full)
    await page.waitForTimeout(1200)
  }
  /** Shows a project's Conductor with these conversations saved: { main: items, [i]: items }. */
  const show = async (i, talk = {}, t = 'light', beside = null) => {
    await page.evaluate(({ t, saved, chat, ws, beside }) => {
      localStorage.setItem(`split:${ws}`, '0.3')
      for (const k of [chat, `${ws}::${chat}`]) { localStorage.setItem(`paneOpen:${k}`, beside ? '1' : '0'); localStorage.setItem(`paneUrl:${k}`, 'about:blank#' + beside) }
      localStorage.setItem('cove.theme', t); localStorage.setItem('cove.conductor.chatWidth', '540')
      for (const [chat, items] of saved) window.cove.chatSave(chat, JSON.stringify(items))
    }, { t, chat: made[i].main, ws: made[i].ws, beside, saved: Object.entries(talk).map(([who, items]) => [who === 'main' ? made[i].main : made[i].chats[Number(who)], items.map((x, n) => 'start' in x
      ? { kind: 'tool', tool: { id: `s${x.start}`, name: 'mcp__cove-browser__conductor_spawn_session', detail: projects[i].chats[x.start], ref: { chatId: made[i].chats[x.start], ticket: 101 + x.start, title: projects[i].chats[x.start] }, outcome: 'ok', done: true } }
      : x.msg ? { ...x, msg: { ...x.msg, at: Date.now() - (items.length - n) * 1000 } } : x)]) })
    await page.waitForTimeout(400)
    await page.reload(); await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const recents = page.locator('.sidebar-chats-toggle', { hasText: 'Recents' }).first()
    if (await page.locator('.sidebar .sidebar-group-title', { hasText: 'Recents' }).count() && (await recents.getAttribute('aria-expanded')) !== 'false') await recents.click()
    await page.getByTestId('sidebar-conductor-row').nth(i).locator('.sidebar-conductor-name').click()
    await page.waitForTimeout(900)
    const skip = page.getByTestId('icon-offer-skip')
    if (await skip.isVisible().catch(() => false)) await skip.click()
    await page.mouse.move(900, 20); await page.waitForTimeout(1600)
  }
  /** A person's own workspace: no Conductor, one folder, a few chats. What it asks for is sent for real.
   *  p: { space, project, chats: [titles], before: [[question, answer, …] per chat], others: [other chats], pane, address }. One handle per chat comes back. */
  const spaces = {}, talks = []
  let count = 0
  const plainChats = async (p) => {
    await state([]); const at = dir('home/' + p.project.toLowerCase().replace(/\W+/g, '-') + '-files')
    const r = await page.evaluate(async ({ at, p, known }) => {
      const now = (await window.cove.spacesList()).active, mine = (await window.cove.storeTree()).flatMap((g) => g.workspaces)
      const sp = known || (await window.cove.spacesCreate(p.space, false)).id
      if (!known) for (const w of mine) await window.cove.spacesAssign(w.id, now) // the projects of before stay in their workspace
      await window.cove.spacesSwitch(sp)
      const ws = (await window.cove.createWorkspace(await window.cove.flatGroup(), p.project, at)).workspaceId
      await window.cove.spacesAssign(ws, sp)
      const chats = []
      for (const [i, t] of p.chats.entries()) {
        const c = await window.cove.chatCreate(ws); await window.cove.chatUpdate(c, { title: t }); chats.push(c)
        const b = p.before?.[i]; if (b) window.cove.chatSave(c, JSON.stringify(b.map((text, n) => ({ kind: 'msg', msg: { id: `b${n}`, role: n % 2 ? 'assistant' : 'user', text, at: Date.now() - (b.length - n) * 20 * 1000 } }))))
      }
      const home = p.home ? (await window.cove.desktopChatHome()).workspaceId : ws
      for (const t of p.home ? [...p.others].reverse() : p.others) { const c = await window.cove.chatCreate(home); await window.cove.chatUpdate(c, { title: t }) }
      localStorage.setItem(`split:${ws}`, p.pane === 'sim' ? '0.42' : '0.5'); localStorage.setItem('cove.theme', 'light'); localStorage.setItem('cove.permissionMode', 'ask')
      if (p.pane === 'sim') { localStorage.setItem('cove.simDevice', 'HERO'); for (const k of [ws, chats[0], `${ws}::${chats[0]}`]) { localStorage.setItem(`cove.simDevice:${k}`, 'HERO'); localStorage.setItem(`simOpen:${k}`, '1') } }
      localStorage.setItem('cove.splits', chats.length > 1 ? JSON.stringify([{ id: 's1', tiles: chats.map((chat) => ({ ws, chat })), focus: chats.length - 1, orient: 'row', fr: null, name: p.name }]) : '[]')
      localStorage.setItem('cove.split', chats.length > 1 ? 's1' : '')
      return { ws, chats, sp }
    }, { at, p, known: spaces[p.space] })
    spaces[p.space] = r.sp
    await page.reload(); await page.waitForSelector('.sidebar', { timeout: 60_000 }); await page.waitForTimeout(1500)
    if (r.chats.length === 1) { await page.locator('.sidebar').getByText(p.project, { exact: true }).filter({ visible: true }).last().click(); await page.waitForTimeout(1200)
      const row = page.locator('.sidebar').getByText(p.chats[0], { exact: true }).filter({ visible: true }).last(); if (await row.count()) { await row.click(); await page.waitForTimeout(800) } }
    const recents = page.locator('.sidebar-chats-toggle', { hasText: 'Recents' }).first()
    if (await recents.count() && (await recents.getAttribute('aria-expanded')) !== 'false') await recents.click()
    const send = (channel, data) => app.evaluate(({ BrowserWindow }, [c, x]) => BrowserWindow.getAllWindows()[0].webContents.send(c, x), [channel, data])
    const talk = (chat, i) => {
      const key = `t${++count}`, file = `${key}.jsonl`
      const say = (o) => appendFileSync(join(tmp, 'turns', file), JSON.stringify({ session_id: 's-' + key, parent_tool_use_id: null, ...o }) + '\n')
      let n = 0
      const words = (text) => say({ type: 'assistant', message: { id: `${key}m${++n}`, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } })
      const result = (id, content) => say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
      const tool = (name, input, done) => { const id = `${key}t${++n}`
        say({ type: 'assistant', message: { id: `${key}m${n}`, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id, name, input }] } })
        if (done !== undefined) result(id, done)
        return id }
      const end = () => say({ type: 'result', subtype: 'success', is_error: false, result: '', duration_ms: 61000, num_turns: 1 })
      const ask = async (text) => {
        talks.push([file, text]); writeFileSync(join(tmp, 'turns', 'chats.json'), JSON.stringify(talks))
        const box = page.locator('textarea:visible').nth(i); await box.fill(text); await box.press('Enter'); await page.waitForTimeout(1200)
      }
      return { chat, ask, words, tool, result, end }
    }
    return { ws: r.ws, send, talks: r.chats.map(talk) }
  }
  /** A simulator that is not there: the pane draws its own toolbar and device around a screen the landing page fills in. */
  const simulator = () => app.evaluate(({ ipcMain }) => {
    const swap = (c, v) => { ipcMain.removeHandler(c); ipcMain.handle(c, () => v) }
    swap('sim:list', [{ udid: 'HERO', name: 'iPhone 17', state: 'Booted', runtime: 'iOS 27' }]); swap('sim:view-attach', { ok: true, width: 1206, height: 2622 }); swap('sim:view-detach', undefined)
    for (const [c, v] of [['sim:screens', []], ['sim:orientation', 'portrait'], ['sim:hid-ready', true], ['sim:has-input', true], ['sim:for-chat', 'HERO'], ['sim:note-open', true], ['sim:set-current', true], ['sim:boot', false], ['sim:shutdown', false]]) swap(c, v)
    for (const c of ['sim:stream-start', 'sim:stream-stop', 'sim:view-bounds', 'sim:view-visible', 'sim:view-detach']) ipcMain.removeAllListeners(c)
  })
  return { app, page, made, state, show, plainChats, simulator, close: async () => { await app.close().catch(() => {}); rmSync(tmp, { recursive: true, force: true }) } }
}
