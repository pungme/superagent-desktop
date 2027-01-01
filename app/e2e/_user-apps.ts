import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A quiet Superagent for the app specs. Its agent is a stand-in that writes the page the message
 * names: "… page:notes" copies pages/notes.html to index.html in its working folder.
 */
const FAKE = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
// Asked with no tools what a paper says, it says that the company gets the money; FAKE_GETS (JSON: words on the paper to
// a whole answer) says otherwise, and "slow:" before it takes two seconds. FAKE_READS: it also names its first line as who issued it.
if (args.includes('-p') && !args.includes('stream-json')) {
  const asked = fs.readFileSync(0, 'utf8')
  const doc = asked.split(/^(=====[\\w-]+=====)$/m.exec(asked)?.[1])[1]
  const [, told] = Object.entries(JSON.parse(process.env.FAKE_GETS && fs.existsSync(process.env.FAKE_GETS) ? fs.readFileSync(process.env.FAKE_GETS, 'utf8') : '{}')).find(([w]) => doc?.includes(w)) ?? []
  if (told?.startsWith('slow:')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000)
  const other = told?.replace('slow:', '')
  const company = process.env.FAKE_READS && doc ? { company: doc.trim().split('\\n')[0].trim() } : {}
  if (doc && other !== '') console.log(!other || /^(company|reader|unclear)$/.test(other) ? JSON.stringify({ ...company, gets: other || 'company' }) : other)
  process.exit(0)
}
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ start: true, pid: process.pid, cwd: process.cwd(), args }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buf = '', ms = 0
const mcp = args.includes('--mcp-config') ? Object.values(JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers)[0].url : ''
const wait = (n) => new Promise((r) => setTimeout(r, n))
const speak = (content) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [content] } })
async function work(plan) {
  for (const [after, name, input, file] of plan.steps || []) {
    await wait(after)
    // Not before the test says so.
    while (file && !fs.existsSync(file)) await wait(50)
    const id = 't' + Math.random()
    speak({ type: 'tool_use', id, name, input })
    let said = 'ok'
    if (/__(apps_hand_in|invoices_\\w+)$/.test(name)) said = await fetch(mcp, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: name.split('__').pop(), arguments: input } }) }).then((r) => r.text(), String)
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: name, said }) + '\\n')
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: said }] } })
  }
  // As long as the test itself plays the agent's tools.
  while (plan.until && !fs.existsSync(plan.until)) await wait(100)
  await wait(plan.last ?? 300)
  if (plan.end === 'die') process.exit(1)
  const bad = { auth: 'Not logged in · Please run /login', limit: "You've hit your weekly limit · resets 9pm (Europe/Berlin)", net: 'API Error: Connection error.' }[plan.end]
  if (!bad) speak({ type: 'text', text: plan.say || 'Done.' })
  out({ type: 'result', subtype: bad ? 'error_during_execution' : 'success', is_error: !!bad, result: bad || 'done', duration_api_ms: (ms += 900) })
}
process.on('SIGINT', () => process.exit(0))
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ text, pid: process.pid, cwd: process.cwd() }) + '\\n')
    // FAKE_PLAN: [{ when, steps: [[ms, tool, input], …], say, end: 'auth' | 'limit' | 'die' }], read anew each time: an agent
    // that works in steps. apps_hand_in and the invoices_ tools are really called, at the address this chat was given.
    let plan
    try { plan = JSON.parse(fs.readFileSync(process.env.FAKE_PLAN, 'utf8')).find((k) => text.includes(k.when)) } catch {}
    if (plan) { void work(plan); continue }
    // FAKE_MAP: [[words, page, answer], …] for a run whose words are looked at.
    const known = JSON.parse(process.env.FAKE_MAP || '[]').find((k) => text.includes(k[0]))
    const page = known ? known[1] : (/page:([a-z0-9]+)/.exec(text) || [])[1]
    setTimeout(() => {
      if (page && path.basename(process.cwd()) === 'files') fs.copyFileSync(path.join(process.env.FAKE_PAGES, page + '.html'), 'index.html')
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: known ? known[2] : 'It is ready, beside this chat.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_api_ms: (ms += 900) })
    }, Number(process.env.FAKE_MS || 600))
  }
})
`

export interface Rig {
  tmp: string
  data: string
  pages: string
  log: string
  launch: (env?: Record<string, string>, args?: string[]) => Promise<{ app: ElectronApplication; page: Page }>
}

export function rig(): Rig {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-apps-'))
  const [data, home, pages, proj] = ['data', 'home', 'pages', 'proj'].map((d) => join(tmp, d))
  for (const d of [data, pages, proj, join(home, '.claude'), join(home, '.Trash')])
    mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  // Every other agent is a stand-in that ends: a copy of real data must never wake a real one.
  const bin = join(tmp, 'bin')
  mkdirSync(bin)
  for (const b of ['codex', 'agy', 'gemini']) {
    writeFileSync(join(bin, b), '#!/bin/sh\nexit 1\n')
    chmodSync(join(bin, b), 0o755)
  }
  const log = join(tmp, 'log')
  writeFileSync(log, '')
  return {
    tmp,
    data,
    pages,
    log,
    launch: async (env = {}, args = []) => {
      const entry = join(
        process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'),
        'main',
        'quiet-launch.cjs'
      )
      copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
      const start = (): Promise<ElectronApplication> => electron.launch({
        // Playwright makes every page light unless told not to; an app must follow Superagent's own.
        colorScheme: null,
        args: ['--use-mock-keychain', '--password-store=basic', ...args, entry],
        env: {
          ...(process.env as Record<string, string>),
          PATH: `${bin}:${process.env.PATH}`,
          COVE_E2E_QUIET: '1',
          // Run by an agent, a spec inherits the address of the Superagent in use: never ask that one.
          COVE_MCP_URL: '',
          COVE_HOOK_URL: '',
          COVE_NO_GIT_FETCH: '1',
          COVE_USER_DATA: data,
          COVE_E2E_PROJECT: proj,
          COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
          COVE_E2E_AGY_BIN: '/usr/bin/false',
          FAKE_LOG: log,
          FAKE_PAGES: pages,
          HOME: home,
          NODE_ENV: 'production',
          ...env
        }
      })
      let app = await start()
      let page = await app.firstWindow({ timeout: 12_000 }).catch(() => null)
      if (!page && !(await app.evaluate((e) => e.app.isReady()))) {
        // Now and then macOS never tells a freshly started Electron that it is ready, always two runs
        // side by side in the same second: none of our code has run yet. Only then is it started again.
        console.log('[e2e] Electron never became ready: started once more')
        app.process().kill('SIGKILL')
        app = await start()
      }
      page ??= await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.sidebarCollapsed', '0')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      // The stand-in is signed in: the "What should your app do?" sheet starts no agent that is not.
      // Answered a moment later: at once, it failed now and then with "promise was garbage collected".
      await app.evaluate(async ({ ipcMain }) => {
        await new Promise((r) => setImmediate(r))
        ipcMain.removeHandler('env:detect')
        ipcMain.handle('env:detect', () => ({
          claude: { installed: true, loggedIn: true },
          codex: { installed: true, loggedIn: false },
          antigravity: { installed: false, loggedIn: false }
        }))
      })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      return { app, page }
    }
  }
}

/** One of the person's apps on the Apps page, which the sidebar's one row opens. */
export async function onAppsPage(page: Page, id: string): Promise<Locator> {
  if (!(await page.getByTestId('apps-page').isVisible())) await page.getByTestId('sidebar-apps').click()
  return page.locator(`.appsp-mine[data-app-id="${id}"]`)
}
/** Opened from there, the way a person does. */
export async function openFromPage(page: Page, id: string): Promise<void> {
  await (await onAppsPage(page, id)).locator('.appsp-tile').click()
}

/** A ready app's own page, also while it is empty: there its first screen shows, with a way to the page. */
export async function openPage(app: ElectronApplication, page: Page, id: string): Promise<void> {
  await expect(async () => {
    if ((await inApp(app, id, '1')) === '(not open)') await page.evaluate((id) => window.cove.userApps.open(id), id)
    const byHand = page.getByRole('button', { name: 'Fill it in by hand' }).filter({ visible: true })
    await expect.poll(async () => (await byHand.count()) > 0 || (await inApp(app, id, '1')) !== '(not open)', { timeout: 5000 }).toBe(true)
    if (await byHand.count()) await byHand.click()
    await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 5000 }).toBe('complete')
  }).toPass({ timeout: 40_000 }).catch(async (e: Error) => {
    // What was there instead, for whoever reads the failure.
    const seen = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="app"]')].map((x) => `${x.getAttribute('data-testid')} ${x.getAttribute('data-app-id') ?? ''} ${(x as HTMLElement).offsetWidth}: ${(x as HTMLElement).innerText.slice(0, 80)}`).join('\n'))
    throw new Error(`${e.message}\n${id} did not open. On screen:\n${seen}`)
  })
}

/** The same from its first screen with one press and one wait: a press that does nothing fails here. */
export async function pressToPage(app: ElectronApplication, page: Page, id: string): Promise<void> {
  await page.getByRole('button', { name: 'Fill it in by hand' }).filter({ visible: true }).click()
  await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 30_000, message: `${id}: one press opens its page` }).toBe('complete')
}

/** Runs a script in an app's own page (its main world, as its own code would run). `limit`: how long it may take, for one that waits longer by itself. */
export const inApp = (app: ElectronApplication, id: string, code: string, limit = 4000): Promise<unknown> =>
  app.evaluate(
    async ({ webContents }, { id, code, limit }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`sa-app://${id}/`))
      if (!wc) return '(not open)'
      // Asked just as the page loads, it never answers: then the next look does.
      return Promise.race([
        wc.executeJavaScript(code, true).catch((e: Error) => `threw: ${e.message}`),
        new Promise((r) => setTimeout(r, limit, '(no answer)'))
      ])
    },
    { id, code, limit }
  )

/**
 * The window as the person sees it: a page's own picture leaves out the native views above it, so
 * the app's is taken from its view and laid over at its place.
 */
export async function shoot(app: ElectronApplication, page: Page, id: string | null, to: string): Promise<void> {
  await page.screenshot({ path: to })
  if (!id) return
  const over = await app.evaluate(async ({ BrowserWindow }, id) => {
    const w = BrowserWindow.getAllWindows()[0]
    const v = w.contentView.children.find((c) =>
      (c as Electron.WebContentsView).webContents?.getURL().startsWith(`sa-app://${id}/`)
    ) as Electron.WebContentsView | undefined
    if (!v) return null
    // A hidden window draws nothing new by itself: what is captured must be the page as it is now.
    v.webContents.setBackgroundThrottling(false)
    v.webContents.invalidate()
    await new Promise((r) => setTimeout(r, 800))
    const img = await v.webContents.capturePage(undefined, { stayHidden: true })
    return { png: img.toPNG().toString('base64'), b: v.getBounds(), w: w.getContentBounds().width }
  }, id)
  if (!over?.png) return
  const layer = `${to}.layer.png`
  writeFileSync(layer, Buffer.from(over.png, 'base64'))
  execFileSync('/usr/bin/env', [
    'python3',
    '-c',
    `import sys
from PIL import Image
a=Image.open(sys.argv[1]).convert('RGB'); l=Image.open(sys.argv[2]).convert('RGBA'); x,y,w,h,W=map(float,sys.argv[3:8]); k=a.width/W
l=l.resize((round(w*k),round(h*k))); a.paste(l,(round(x*k),round(y*k)),l); a.save(sys.argv[1])`,
    to,
    layer,
    ...[over.b.x, over.b.y, over.b.width, over.b.height, over.w].map(String)
  ])
  rmSync(layer)
}

/** The app's own conversation, with a stand-in agent, and the tools it is given. */
export async function toolsOf(r: Rig, run: { page: Page }, id: string): Promise<(name: string, args: object) => Promise<string>> {
  const chatId = await run.page.evaluate(async (id) => (await window.cove.userApps.list()).find((a) => a.id === id)!.chatId, id)
  const before = existsSync(r.log) ? readFileSync(r.log, 'utf8').length : 0
  await run.page.evaluate((chatId) => window.cove.agentStart({ chatId, workspaceId: '__desktop_chat__' }), chatId)
  let config = ''
  await expect
    .poll(() => {
      for (const l of (existsSync(r.log) ? readFileSync(r.log, 'utf8').slice(before) : '').split('\n').filter(Boolean)) {
        const args: string[] = JSON.parse(l).args ?? []
        if (args.includes('--mcp-config')) config = args[args.indexOf('--mcp-config') + 1]
      }
      return config
    }, { timeout: 20_000 })
    .not.toBe('')
  const { url } = Object.values(JSON.parse(readFileSync(config, 'utf8')).mcpServers as Record<string, { url: string }>)[0]
  return async (name, args) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    }).then((x) => x.text())
}
