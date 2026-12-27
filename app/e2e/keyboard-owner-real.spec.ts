import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'

/**
 * Real data: someone types in a real Conductor's message box while one of its agents browses out
 * of sight, its page taking the keyboard over and over (pane-key-guard.spec.ts is the fixture
 * version, and says what is modelled). COVE_PERF_DATA = a folder with copies of cove.db and
 * transcripts.sqlite, cloned per run. KEYS_SHOTS=<folder> keeps the pictures. KEYS_WS = the project.
 * No real agent runs: every CLI is a stand-in and HOME is an empty folder.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.KEYS_SHOTS
const WS = process.env.KEYS_WS ?? 'superagent'
const OUT = process.env.COVE_E2E_OUT ?? 'out'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-6', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

type Os = { holder: Electron.WebContents; to: (c: Electron.WebContents) => void; steals: number }

test('real data: an agent browsing never takes the keyboard from the Conductor', async () => {
  test.setTimeout(150_000)
  const dir = mkdtempSync(join(tmpdir(), 'cove-keysr-'))
  const data = join(dir, 'data')
  const bin = join(dir, 'bin')
  const home = join(dir, 'home')
  for (const d of [data, bin, home]) mkdirSync(d)
  for (const n of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(bin, n), FAKE)
    chmodSync(join(bin, n), 0o755)
  }
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const site = createServer((_q, r) => {
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end('<!doctype html><title>console</title><input id="q" autofocus><button>Go</button>')
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: WS }).first()
    await row.locator('.sidebar-conductor-name').click()
    const cards = page.getByTestId('conductor-session').filter({ visible: true })
    await expect(cards.first()).toBeVisible({ timeout: 30_000 })
    const box = page.locator('[data-conductor-main] textarea.easy-input').filter({ visible: true })
    await box.click()
    await box.fill('')
    const [ws, agent, agents] = await page.evaluate(async (name) => {
      const w = (await window.cove.storeTree())
        .flatMap((g) => g.workspaces)
        .find((x) => x.name === name)!
      const s = (await window.cove.conductorGet(w.id))!.sessions
      return [w.id, s.find((x) => x.status !== 'closed')!.chatId, s.length] as const
    }, WS)
    // What macOS does with the keyboard (see pane-key-guard.spec.ts).
    await app.evaluate(({ app: a, webContents, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const os: Os = {
        holder: win.webContents,
        steals: 0,
        to(c) {
          if (os.holder === c) return
          if (c !== win.webContents) os.steals++
          os.holder = c
          c.emit('focus')
        }
      }
      ;(globalThis as Record<string, unknown>).__os = os
      win.isFocused = () => true
      const wire = (c: Electron.WebContents): void => {
        c.focus = () => os.to(c)
        c.isFocused = () => os.holder === c
        // A page finishing its load takes the keyboard.
        if (c !== win.webContents) c.on('did-stop-loading', () => os.to(c))
      }
      webContents.getAllWebContents().forEach(wire)
      a.on('web-contents-created', (_e, c) => wire(c))
    })
    const mcp = readFileSync(urlFile, 'utf8')
    const tool = async (name: string, args: object): Promise<string> =>
      (
        await fetch(`${mcp}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(agent)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args }
          })
        })
      ).text()
    let working = true
    const said: string[] = []
    const browse = (async () => {
      while (working) {
        said.push(await tool('browser_navigate', { url: `${url}?${said.length}` }))
        said.push(await tool('browser_click', { text: 'Go' }))
        said.push(await tool('browser_reload', {}))
      }
    })().catch((e) => void said.push(`isError ${e}`))
    const text =
      'the quick brown fox keeps typing while an agent works in the browser and nothing goes missing '
    // Typed from inside main: hundreds of small evaluates lose one to its garbage collector.
    await app.evaluate((_e, keys) => {
      const g = globalThis as unknown as { __os: Os; __typed: number }
      g.__typed = 0
      const next = (): void => {
        const k = keys[g.__typed]
        if (!k) return
        const { holder } = g.__os
        const keyCode = k === ' ' ? 'Space' : k
        holder.sendInputEvent({ type: 'keyDown', keyCode })
        holder.sendInputEvent({ type: 'char', keyCode: k })
        holder.sendInputEvent({ type: 'keyUp', keyCode })
        g.__typed++
        // A thinking pause now and then.
        setTimeout(next, g.__typed % 60 === 0 ? 2600 : 60)
      }
      next()
    }, text + text)
    await expect
      .poll(
        () =>
          app
            .evaluate(() => (globalThis as unknown as { __typed: number }).__typed)
            .catch(() => -1),
        { timeout: 60_000 }
      )
      .toBe(text.length * 2)
    working = false
    await browse
    let steals = -1
    await expect
      .poll(async () => {
        steals = await app
          .evaluate(() => (globalThis as unknown as { __os: Os }).__os.steals)
          .catch(() => -1)
        return steals
      })
      .toBeGreaterThan(3)
    const got = await box.inputValue()
    console.log(
      'REPORT',
      JSON.stringify({
        agents,
        cards: await cards.count(),
        agentActions: said.length,
        failed: said.filter((s) => s.includes('isError')).length,
        steals,
        typed: text.length * 2,
        arrived: got.length,
        intact: got === text + text
      })
    )
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(400)
      if (SHOTS)
        await page.screenshot({ path: join(SHOTS, `keyboard-real-${dark ? 'dark' : 'light'}.png`) })
    }
    expect(got).toBe(text + text)
  } finally {
    await app.close().catch(() => undefined)
    site.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
