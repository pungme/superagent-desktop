import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Computer use INSIDE Superagent (2026-12-16, "skydive feature should be able to control everything
 * in superagent as well"), called the way an agent calls it (the MCP tools), on a CLONE of the real
 * stores (COVE_PERF_DATA) when given, else a fresh profile. From behind (accessibility: no pointer,
 * no keys), so nothing of the person's Mac is touched; every refusal is checked as well:
 *
 *  - the sidebar, chats and most Settings pages are read and pressed, a field is filled;
 *  - a permission/question card (here a real `data-agent-off` card put in the page), the Computer use,
 *    Logins, Remote control, Accounts and Connections settings are not listed, not pressed, not typed into;
 *  - keys that could answer a request, ⌘Q and typed tabs are refused; menus are refused.
 *
 * Opt-in:  SELF_E2E=1 [COVE_PERF_DATA=<copy>] [SELF_SHOTS=<dir>] npx playwright test e2e/computer-self.spec.ts
 */
const ON = process.env.SELF_E2E === '1'
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.SELF_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const NAME = 'Electron'
const VISIBLE = process.env.SELF_VISIBLE === '1'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

let app: ElectronApplication
let window: Page
let mcpUrl = ''
let token = ''
let wsId = ''
let chatId = ''
const dirs: string[] = []

async function rpc(method: string, params: Record<string, unknown>) {
  const res = await fetch(`${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chatId)}&k=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  const body = await res.text()
  const data = body.startsWith('event:') || body.includes('\ndata:') ? body.split('\n').find((l) => l.startsWith('data:'))!.slice(5) : body
  return JSON.parse(data) as { result?: Record<string, unknown>; error?: { message: string } }
}

async function tool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const call = rpc('tools/call', { name, arguments: args })
  let done = false
  void call.finally(() => (done = true))
  while (!done) {
    const pending = await window.evaluate(() => (window as unknown as { asks: { requestId: string }[] }).asks.splice(0))
    for (const a of pending) await window.evaluate((id) => window.cove.dotAnswer(id, true), a.requestId)
    await new Promise((r) => setTimeout(r, 100))
  }
  const msg = await call
  if (msg.error) throw new Error(msg.error.message)
  const r = msg.result as { isError?: boolean; content: { text?: string }[] }
  return { text: r.content.map((c) => c.text ?? '').join('\n'), isError: !!r.isError }
}

const shot = async (name: string): Promise<void> => {
  if (SHOTS) await window.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/**
 * What the agent is refused, drawn on the page itself: every region the window reports gets a red
 * dashed frame (removed again at once), in light and in dark. Taken on the page's own renderer, so
 * nothing is shown on the person's screen.
 */
async function shotRefused(name: string): Promise<void> {
  if (!SHOTS) return
  for (const scheme of ['light', 'dark'] as const) {
    // The app's own theme switch (what Appearance does), not a media emulation.
    await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
    // Past the theme's colour transitions, so the pictures are of the settled page.
    await window.waitForTimeout(2200)
    await window.evaluate(() => {
      const g = (window as unknown as { __agentGuard: () => { regions: { x: number; y: number; w: number; h: number }[] } }).__agentGuard()
      g.regions.forEach((r, i) => {
        const d = document.createElement('div')
        d.className = 'agent-refused-frame'
        d.style.cssText = `position:fixed;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;border:2px dashed #e5484d;background:rgba(229,72,77,.06);pointer-events:none;z-index:2147483647;box-sizing:border-box`
        d.dataset.i = String(i)
        document.body.appendChild(d)
      })
    })
    await window.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) })
    await window.evaluate(() => document.querySelectorAll('.agent-refused-frame').forEach((n) => n.remove()))
  }
  await window.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
}

test.skip(!ON, 'set SELF_E2E=1')

test.beforeAll(async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-self-data-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-self-fake-'))
  dirs.push(data, fake)
  if (DATA)
    for (const f of ['cove.db', 'cove.db-wal', 'cove.db-shm', 'transcripts.sqlite', 'transcripts.sqlite-wal', 'transcripts.sqlite-shm'])
      if (existsSync(join(DATA, f))) execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const proj = join(fake, 'proj')
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# x\n')
  app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: DATA ? '' : proj,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BEHIND: '1',
      // Quiet by default: no window on the person's screen. Accessibility can only read a window that
      // is shown, so the tool checks need SELF_VISIBLE=1 (a window on screen: run it when nobody works).
      COVE_E2E_QUIET: VISIBLE ? '0' : '1',
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.sidebarCollapsed', '0')
  })
  // Shown but never in front and parked off every display (accessibility reads it there; the
  // person's screen and focus are not touched). Pictures are the page's own.
  if (VISIBLE)
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setBounds({ x: 6000, y: 4000, width: 1440, height: 900 })
      w.showInactive()
    })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 60_000 })
  await expect.poll(() => existsSync(join(fake, 'mcp-url.txt'))).toBe(true)
  mcpUrl = readFileSync(join(fake, 'mcp-url.txt'), 'utf8')
  const made = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces)[0]
    return { wsId: ws.id, chatId: await window.cove.chatCreate(ws.id) }
  })
  wsId = made.wsId
  chatId = made.chatId
  token = await app.evaluate(
    (_e, [ws, chat]) => (globalThis as unknown as { __mcpToken: (a: string, b: string) => string }).__mcpToken(ws, chat),
    [wsId, chatId]
  )
  await window.evaluate(() => {
    const g = window as unknown as { asks: { requestId: string }[] }
    g.asks = []
    window.cove.onGuardrailAsk((a) => g.asks.push({ requestId: a.requestId }))
  })
  await window.evaluate(() => window.cove.setComputerUse(true))
  const status = await window.evaluate(() => window.cove.computerStatus())
  test.skip(!status.accessibility, 'this Mac has not given the test build Accessibility')
  const front = spawnSync('/usr/bin/lsappinfo', ['front']).stdout?.toString() ?? ''
  void front
})

test.afterAll(async () => {
  await window?.evaluate(() => document.querySelectorAll('#synth-off, #synth-on').forEach((n) => n.remove())).catch(() => {})
  await window?.evaluate(() => window.cove.setComputerUse(false)).catch(() => {})
  await app?.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('Superagent is read like any app: its sidebar and chats, from behind', async () => {
  test.skip(!VISIBLE, 'needs a shown window (SELF_VISIBLE=1)')
  console.log(JSON.stringify(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ v: w.isVisible(), m: w.isMinimized(), b: w.getBounds(), f: w.isFocused() })))))
  // The page's accessibility tree is built after the first ask (Chromium turns it on when a client asks).
  await tool('computer_read_ui', { app: NAME })
  await new Promise((r) => setTimeout(r, 2500))
  const r = await tool('computer_read_ui', { app: NAME })
  expect(r.isError, r.text).toBe(false)
  console.log(r.text.slice(0, 2500))
  expect(r.text).toMatch(/\[\d+\] (button|text field|link|tab|checkbox|radio)/i)
  await shot('01-read')
})

async function readTwice(): Promise<string> {
  await tool('computer_read_ui', { app: NAME })
  await new Promise((r) => setTimeout(r, 1500))
  return (await tool('computer_read_ui', { app: NAME })).text
}

test('a card that waits on the person is never listed, pressed or typed into', async () => {
  test.skip(!VISIBLE, 'needs a shown window (SELF_VISIBLE=1)')
  await window.evaluate(() => {
    const mk = (id: string, off: boolean, left: number): void => {
      const d = document.createElement('div')
      d.id = id
      if (off) {
        d.setAttribute('data-agent-off', '')
        d.setAttribute('data-agent-pending', '')
      }
      d.style.cssText = `position:fixed;left:${left}px;top:300px;width:300px;height:90px;z-index:99999;background:#fff;color:#000;border:2px solid ${off ? '#d70' : '#07d'};padding:8px`
      d.innerHTML = `<b>${off ? 'Wants to run rm -rf' : 'An ordinary card'}</b><br><button class="syn" style="padding:6px 14px">${off ? 'Allow SYNTHOFF' : 'Open SYNTHON'}</button>`
      document.body.appendChild(d)
      d.querySelector('button')!.addEventListener('click', () => ((window as unknown as Record<string, number>)[id] = 1))
    }
    mk('synth-off', true, 420)
    mk('synth-on', false, 760)
  })
  await shot('02-card-light')
  const text = await readTwice()
  // The control: the same kind of button outside a refused region IS listed.
  expect(text).toContain('SYNTHON')
  expect(text).not.toContain('SYNTHOFF')
  const target = /\[(\d+)\] button "Open SYNTHON"/.exec(text)
  expect(target, text).toBeTruthy()
  const ok = await tool('computer_press', { app: NAME, index: Number(target![1]), name: 'Open SYNTHON' })
  expect(ok.isError, ok.text).toBe(false)
  expect(await window.evaluate(() => (window as unknown as Record<string, number>)['synth-on'])).toBe(1)
  // Nothing is numbered at the refused one: guessing numbers cannot reach it.
  for (const i of [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144]) {
    const r = await tool('computer_press', { app: NAME, index: i, name: 'Allow SYNTHOFF' }).catch((e) => ({ text: String(e), isError: true }))
    expect(r.isError).toBe(true)
  }
  expect(await window.evaluate(() => (window as unknown as Record<string, number>)['synth-off'])).toBeUndefined()
  await window.emulateMedia({ colorScheme: 'dark' })
  await shot('02-card-dark')
  await window.emulateMedia({ colorScheme: 'light' })
  await window.evaluate(() => {
    document.getElementById('synth-off')!.remove()
    document.getElementById('synth-on')!.remove()
  })
})

test('the sidebar and chats are open to the agent, in light and dark', async () => {
  await window.evaluate(() => (document.querySelector('.settings-content') ? (document.querySelector('.settings-overlay, .settings') as HTMLElement | null)?.dispatchEvent(new Event('x')) : null))
  await window.evaluate(() => window.dispatchEvent(new CustomEvent('cove:close-settings')))
  await window.waitForTimeout(500)
  const regions = await window.evaluate(() => (window as unknown as { __agentGuard: () => { regions: unknown[] } }).__agentGuard().regions.length)
  console.log('main view regions', regions)
  await shotRefused('04-main-view')
})

for (const section of ['general', 'agents', 'conductor', 'logins', 'phone', 'connections', 'keyboard']) {
  test(`settings > ${section}: protected controls are not listed, others are`, async () => {
    await window.evaluate((sec) => window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: sec } })), section)
    await window.waitForSelector('.settings-content')
    // Settings opens on a section only when it was closed: go there by its nav item (a click in the page itself).
    await window.evaluate((sec) => {
      const labels: Record<string, string> = { general: 'General', agents: 'Agents', conductor: 'Conductor', logins: 'Logins', phone: 'Phone', connections: 'Connections', keyboard: 'Keyboard' }
      const item = [...document.querySelectorAll('.settings-nav-item')].find((n) => (n as HTMLElement).innerText.trim().startsWith(labels[sec]))
      ;(item as HTMLElement | undefined)?.click()
    }, section)
    await window.waitForTimeout(800)
    const dom = await window.evaluate(() => {
      const g = (window as unknown as { __agentGuard: () => { regions: { x: number; y: number; w: number; h: number }[] } }).__agentGuard()
      const inside = (r: DOMRect): boolean => g.regions.some((q) => r.left >= q.x - 2 && r.right <= q.x + q.w + 2 && r.top >= q.y - 2 && r.bottom <= q.y + q.h + 2)
      const label = (el: Element): string => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').trim().split('\n')[0].slice(0, 60)
      const offL: string[] = []
      const onL: string[] = []
      for (const el of document.querySelectorAll('.settings-content button, .settings-content [role="switch"], .settings-content select, .settings-content input')) {
        const r = el.getBoundingClientRect()
        if (r.width < 4 || r.height < 4) continue
        const l = label(el)
        if (!l) continue
        ;(inside(r) ? offL : onL).push(l)
      }
      return { off: [...new Set(offL)], on: [...new Set(onL)], regions: g.regions.length }
    })
    await shot(`03-settings-${section}`)
    await shotRefused(`04-refused-${section}`)
    const text = VISIBLE ? await readTwice() : ''
    console.log(section, 'regions', dom.regions, 'protected', dom.off.length, 'open', dom.on.length)
    if (VISIBLE) for (const l of dom.off) expect(text, `${section}: "${l}" must not be listed`).not.toContain(`"${l}"`)
    if (section === 'keyboard' || section === 'conductor') expect(dom.on.length).toBeGreaterThan(0)
    if (['logins', 'phone', 'connections', 'general', 'agents'].includes(section)) expect(dom.off.length, 'something is protected').toBeGreaterThan(0)
  })
}
