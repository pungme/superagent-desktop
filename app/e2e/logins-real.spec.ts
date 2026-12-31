import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { pressAsk } from './stand-in'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  readFileSync,
  existsSync,
  copyFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * Real data: Settings → Logins and the ask card, on a copy of the person's projects.
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite (cloned per run, `cp -c`).
 * LOGINS_SHOTS=<folder> keeps the pictures (light and dark). LOGINS_PROJECT: the project used
 * (default superagent). Every login here is made up; the test site is on this Mac.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LOGINS_SHOTS
const PROJECT = process.env.LOGINS_PROJECT ?? 'superagent'
const PW = 'real-data-pw-9F2k'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-l', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const out = join(__dirname, '..', 'out')
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test('real data: Settings → Logins and the ask card, light and dark', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-logins-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-logins-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const site: Server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(`<!doctype html><title>Staging sign in</title><body style="font:14px system-ui;margin:40px">
<h1>Sign in to staging</h1><form action="/session" method="post">
<label>Email <input type="email" name="email" autocomplete="username"></label><br>
<label>Password <input type="password" name="password"></label><br><button>Sign in</button></form>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_STRICT_MCP: '1',
      NODE_ENV: 'production'
    }
  })
  const output: string[] = []
  app.process().stdout?.on('data', (d) => output.push(String(d)))
  app.process().stderr?.on('data', (d) => output.push(String(d)))
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(1500)
    // A folded sidebar (the copy may start that way): unfold it as View → Show Sidebar does.
    if (await page.locator('.app.sidebar-collapsed').count()) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:toggle-sidebar')))
      await expect(page.locator('.app.sidebar-collapsed')).toHaveCount(0)
    }
    const theme = async (dark: boolean): Promise<void> => {
      await app.evaluate(({ nativeTheme }, d) => {
        nativeTheme.themeSource = d ? 'dark' : 'light'
      }, dark)
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(400)
    }
    const shoot = async (name: string, sel?: string): Promise<void> => {
      if (!OUT) return
      for (const d of [false, true]) {
        await theme(d)
        const path = join(OUT, `${name}-${d ? 'dark' : 'light'}.png`)
        if (sel) await page.locator(sel).first().screenshot({ path })
        else await page.screenshot({ path })
      }
      await theme(false)
    }

    // Three made-up logins: one everywhere, two scoped to real projects of the copy.
    const ids = await page.evaluate(
      async ([p, site, pw]) => {
        const tree = await window.cove.storeTree()
        const all = tree.flatMap((g) => g.workspaces)
        const ws = all.find((w) => w.name === p) ?? all[0]
        const other = all.find((w) => w.id !== ws.id) ?? ws
        await window.cove.loginsSave({
          name: 'Staging admin',
          origins: [site],
          username: 'qa@example.com',
          password: pw,
          totp: 'JBSWY3DPEHPK3PXP',
          scope: 'global'
        })
        await window.cove.loginsSave({
          name: 'GitHub (work)',
          origins: ['github.com'],
          username: 'octo-bot',
          password: 'x-made-up-1',
          scope: [ws.id]
        })
        await window.cove.loginsSave({
          name: 'App Store Connect',
          origins: ['appstoreconnect.apple.com'],
          username: 'releases@example.com',
          password: 'x-made-up-2',
          scope: [ws.id, other.id]
        })
        return {
          ws: ws.id,
          name: ws.name,
          chat: await window.cove.chatCreate(ws.id),
          projects: all.length
        }
      },
      [PROJECT, siteUrl, PW] as const
    )
    console.log(`project ${ids.name}, ${ids.projects} projects in the copy`)

    // Settings → Logins with the real projects in its scope list.
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Logins")')
    await expect(page.getByTestId('login-row')).toHaveCount(3)
    await shoot('real-settings-logins')
    await page.getByTestId('logins-add').click()
    await expect(page.getByTestId('logins-form')).toBeVisible()
    await page
      .getByTestId('logins-form')
      .getByText('Only agents in these projects')
      .click()
      .catch(() => {})
    await shoot('real-settings-logins-form')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    // The ask card in a chat of the real project. The real store may bring up another
    // project's Conductor after start, so keep selecting until this chat is the one on screen.
    const showChat = (): Promise<boolean> =>
      page.evaluate(
        ([ws, chat]) => {
          const s = (
            window as unknown as {
              __store: {
                getState(): {
                  activeWorkspaceId: string | null
                  activeChatId: Record<string, string>
                  selectChat(w: string, c: string): void
                  setActive(w: string): void
                }
              }
            }
          ).__store.getState()
          const shown = s.activeWorkspaceId === ws && s.activeChatId[ws] === chat
          if (!shown) {
            s.setActive(ws)
            s.selectChat(ws, chat)
          }
          return shown
        },
        [ids.ws, ids.chat] as const
      )
    await expect.poll(showChat, { timeout: 15_000 }).toBe(true)
    await page.click('.toolbar-btn[data-tab="browser"]:visible')
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8')
    const token = await app.evaluate(
      (_e, [ws, chat]) =>
        (globalThis as unknown as { __mcpToken: (ws: string, chat: string) => string }).__mcpToken(
          ws,
          chat
        ),
      [ids.ws, ids.chat]
    )
    // This test's process stands in for the chat's agent process.
    await app.evaluate(
      (_e, [chat, pid]) =>
        (
          globalThis as unknown as { __loginTestCaller: (c: string, p: number) => void }
        ).__loginTestCaller(chat as string, pid as number),
      [ids.chat, process.pid]
    )
    const tool = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
      const res = await fetch(
        `${mcpUrl}?ws=${encodeURIComponent(ids.ws)}&chat=${encodeURIComponent(ids.chat)}&k=${token}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Connection: 'close'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args }
          })
        }
      )
      const t = await res.text()
      const j = t.startsWith('{')
        ? t
        : t
            .split('\n')
            .find((l) => l.startsWith('data: '))!
            .slice(6)
      const m = JSON.parse(j) as {
        result?: { content: { text?: string }[] }
        error?: { message: string }
      }
      return m.error
        ? `ERROR: ${m.error.message}`
        : m.result!.content.map((c) => c.text ?? '').join('\n')
    }
    expect(await tool('browser_navigate', { url: siteUrl })).toContain('Now at')
    const signing = tool('sign_in', { login: 'Staging admin' })
    await expect.poll(showChat).toBe(true)
    await expect(page.getByTestId('login-ask')).toBeVisible({ timeout: 20_000 })
    await shoot('real-ask-card')
    await shoot('real-ask-card-close', '[data-testid="login-ask"]')
    await pressAsk(page.getByTestId('login-deny'))
    expect(await signing).toMatch(/said no/)
    expect(output.join('')).not.toContain(PW)
  } finally {
    await app.close()
    site.close()
  }
})
