import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * "Default should be superagent browser" on a COPY of the person's real stores (COVE_PERF_DATA, a
 * clone this spec may write). Opt-in; LINK_SHOTS=<dir> for the pictures, LINK_PROJECT (default
 * wepush) for the Conductor to use.
 * - The conversations the store had pinned to Brave are back on the built-in browser after start.
 * - In the real Conductor (thousands of messages, its agents listed), a link in Main's reply opens
 *   in the pane beside it while the turn is still running; ⌘-click goes to the system browser
 *   (recorded by a test run, never opened).
 * - Settings → General → Browser in light and dark.
 * The pane is a native view: pictures are the window and its views stacked (_compose-layers.py).
 * Launched through quiet-launch.cjs; browsers are stand-ins, so nothing of the person's opens.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LINK_SHOTS
const PROJECT = process.env.LINK_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LINK_SHOTS')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-link-real', model: 'claude-sonnet-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    buf = buf.slice(nl + 1)
    const text = 'The checkout preview is up: [open the preview](' + process.env.PAGE_URL + 'checkout). Checking the rest now.'
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 20 } } })
    // The turn keeps running: the link is clicked while the agent works.
    setTimeout(() => out({ type: 'result', subtype: 'success', is_error: false, result: 'done' }), 120000)
  }
})
`

function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

async function layers(app: ElectronApplication, file: string): Promise<void> {
  const parts = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const out: { png: string; x: number; y: number; w: number; h: number }[] = []
    const sz = win.getContentSize()
    out.push({
      png: (await win.webContents.capturePage()).toPNG().toString('base64'),
      x: 0,
      y: 0,
      w: sz[0],
      h: sz[1]
    })
    for (const v of win.contentView.children as Electron.WebContentsView[]) {
      if (!v.webContents || !v.getVisible()) continue
      const b = v.getBounds()
      if (b.width < 2 || b.x < -1000) continue
      const img = await v.webContents.capturePage()
      out.push({ png: img.toPNG().toString('base64'), x: b.x, y: b.y, w: b.width, h: b.height })
    }
    return out
  })
  const json = file.replace(/\.png$/, '.json')
  writeFileSync(json, JSON.stringify(parts))
  execFileSync('python3', [join(__dirname, '..', 'scripts', '_compose-layers.py'), json, file])
  rmSync(json)
}

test('real data: links open beside the chat, Brave picks reset, Settings', async () => {
  test.setTimeout(400_000)
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      `<!doctype html><title>Checkout preview</title><body style="font:20px -apple-system;padding:48px;background:#fafafa">` +
        `<h1>Checkout preview</h1><p>Opened from a link in the Conductor's chat (${req.url}).</p></body>`
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const pageUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/`

  // The stored picks before the app starts (the copy, read-only here).
  const picks = execFileSync('sqlite3', [
    join(DATA!, 'cove.db'),
    "select substr(key, 9) from kv where key like 'browser:%' and value != 'builtin'"
  ])
    .toString()
    .split('\n')
    .filter(Boolean)
  console.log(`stored non-built-in picks before start: ${picks.length}`)

  const fake = mkdtempSync(join(tmpdir(), 'cove-linkreal-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const apps = mkdtempSync(join(tmpdir(), 'cove-linkreal-apps-'))
  for (const [bundle, binary] of [
    ['Brave Browser.app', 'Brave Browser'],
    ['Google Chrome.app', 'Google Chrome']
  ]) {
    const dir = join(apps, bundle, 'Contents', 'MacOS')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, binary), '#!/bin/sh\nexit 0\n')
    chmodSync(join(dir, binary), 0o755)
  }
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry(APP_OUT)],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BROWSER_DIR: apps,
      PAGE_URL: pageUrl,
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

    // Every conversation the store had on Brave is on the built-in browser now, after a reload too
    // (the window's stale copy used to put them back).
    const now = await page.evaluate(
      (scopes) => Promise.all(scopes.map((s) => window.cove.browsersGet(s))),
      picks
    )
    console.log(`after start: ${now.filter((x) => x !== 'builtin').length} not built-in`)
    expect(now.every((x) => x === 'builtin')).toBe(true)

    // The real Conductor.
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const agents = await panel.locator('[data-testid=conductor-session]').count()
    console.log(`agents in the list: ${agents}`)
    const input = page.locator('textarea.easy-input:visible').first()
    await expect(input).toBeVisible({ timeout: 30_000 })
    await input.fill('is the checkout preview up?')
    await input.press('Enter')
    const link = page.locator('.md a', { hasText: 'open the preview' }).last()
    await expect(link).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(800)
    await layers(app, join(OUT!, 'conductor-before-click.png'))

    // ⌘-click: the system browser (recorded), no pane.
    await link.click({ modifiers: ['Meta'] })
    await expect
      .poll(() => page.evaluate(() => window.cove.linkOpenedExternally()))
      .toEqual([`${pageUrl}checkout`])
    // A click: the pane beside the chat, while the turn runs.
    await link.click()
    await expect
      .poll(
        () =>
          app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL())),
        { timeout: 20_000 }
      )
      .toContain(`${pageUrl}checkout`)
    await page.waitForTimeout(1500)
    await layers(app, join(OUT!, 'conductor-link-pane-light.png'))

    // Settings → General → Browser, then dark through Appearance (the window's own theme, so the
    // sidebar's backdrop follows), and the pane again in dark.
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("General")')
    await page.getByTestId('agent-browser-builtin').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('link-target-pane')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('agent-browser-builtin')).toHaveAttribute('aria-checked', 'true')
    await page.waitForTimeout(500)
    await layers(app, join(OUT!, 'settings-light.png'))
    await page.locator('.mode-switch-btn', { hasText: 'Dark' }).first().click()
    await page.waitForTimeout(800)
    await layers(app, join(OUT!, 'settings-dark.png'))
    await page.locator('.settings-done, button:has-text("Done"):visible').first().click()
    await page.waitForTimeout(1500)
    await layers(app, join(OUT!, 'conductor-link-pane-dark.png'))
  } finally {
    await app.close()
    server.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(apps, { recursive: true, force: true })
  }
})
