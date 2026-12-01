import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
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
import { createServer, type Server } from 'http'
import { tmpdir } from 'os'

/**
 * "Default should be superagent browser" (2026-12-01), for agents and for links the person clicks:
 * - a new chat's browser tools drive the built-in pane; "Agents use: My browser" changes that;
 * - a link in an agent's reply or in an ask card opens in the pane beside the chat;
 * - ⌘-click sends it to the system browser (recorded in a test run, never opened);
 * - "Open links in: System browser" sends a plain click there too.
 * (The agent asking before it moves to the person's browser is browser-ask.spec.ts.)
 *
 * No real browser: Brave, Chrome and Edge are stand-ins that only write down a launch, and the
 * page is a local server. SHOTS=<dir> saves the pane and Settings in light and dark.
 */

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-link', model: 'claude-sonnet-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    buf = buf.slice(nl + 1)
    const page = process.env.PAGE_URL
    const text = 'The preview is up: [open the preview](' + page + 'hello). Write to [the team](mailto:team@example.com).\\n\\n' +
      '\`\`\`ask\\n' + JSON.stringify({ question: 'Does ' + page + 'ask look right?', multiple: false, options: [{ label: 'Yes' }, { label: 'No' }] }) + '\\n\`\`\`'
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 20 } } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

let app: ElectronApplication
let window: Page
let server: Server
let pageUrl: string
let wsId: string
let chatId: string
const dirs: string[] = []
let launched: string
const shots = process.env.SHOTS

const paneUrls = (): Promise<string[]> =>
  app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()))
const external = (): Promise<string[]> => window.evaluate(() => window.cove.linkOpenedExternally())
const launches = (): string => (existsSync(launched) ? readFileSync(launched, 'utf8') : '')

test.beforeAll(async () => {
  test.setTimeout(120_000)
  server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      `<!doctype html><title>Preview</title><body style="font:32px -apple-system;padding:60px">` +
        `<h1>Preview page</h1><p>Opened from a link in the chat: ${req.url}</p></body>`
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  pageUrl = `http://127.0.0.1:${port}/`

  const mk = (p: string): string => {
    const d = mkdtempSync(join(tmpdir(), p))
    dirs.push(d)
    return d
  }
  const data = mk('cove-link-data-')
  const proj = mk('cove-link-proj-')
  const fake = mk('cove-link-cli-')
  const home = mk('cove-link-home-')
  const apps = mk('cove-link-apps-')
  launched = join(apps, 'launched.txt')
  for (const [bundle, binary] of [
    ['Brave Browser.app', 'Brave Browser'],
    ['Google Chrome.app', 'Google Chrome'],
    ['Microsoft Edge.app', 'Microsoft Edge']
  ]) {
    const dir = join(apps, bundle, 'Contents', 'MacOS')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, binary), `#!/bin/sh\necho "${binary}" >> '${launched}'\n`)
    chmodSync(join(dir, binary), 0o755)
  }
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# links\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)

  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BROWSER_DIR: apps,
      PAGE_URL: pageUrl,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  const ids = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
    return { ws: w.id, chat: await window.cove.chatCreate(w.id) }
  })
  wsId = ids.ws
  chatId = ids.chat
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.click('.sidebar-item:has-text("e2e-project")')
})

test.afterAll(async () => {
  await app?.close()
  server?.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test("a new chat's agent browses in the built-in pane; My browser changes only new chats", async () => {
  const browserOf = (scope: string): Promise<string> =>
    window.evaluate((s) => window.cove.browsersGet(s), scope)
  expect(await browserOf(`${wsId}::${chatId}`)).toBe('builtin')
  expect(await browserOf(`${wsId}::a-new-chat`)).toBe('builtin')
  // Settings → General → Agents use: My browser.
  await window.evaluate(() => localStorage.setItem('cove.agentBrowser', 'yours'))
  await expect.poll(() => browserOf(`${wsId}::another-new-chat`)).not.toBe('builtin')
  // A chat that picked the built-in browser on its pill keeps it.
  await window.evaluate((s) => window.cove.browsersSet(s, 'builtin'), `${wsId}::${chatId}`)
  expect(await browserOf(`${wsId}::${chatId}`)).toBe('builtin')
  await window.evaluate(() => localStorage.removeItem('cove.agentBrowser'))
  await expect.poll(() => browserOf(`${wsId}::another-new-chat`)).toBe('builtin')
  // Nothing of the person's was started.
  expect(launches()).toBe('')
})

test('a link in a reply opens in the pane; ⌘-click goes to the system browser', async () => {
  test.setTimeout(90_000)
  const input = window.locator('textarea.easy-input:visible').first()
  await expect(input).toBeVisible({ timeout: 20_000 })
  await input.fill('where is the preview?')
  await input.press('Enter')
  const link = window.locator('.md a', { hasText: 'open the preview' }).first()
  await expect(link).toBeVisible({ timeout: 30_000 })

  // ⌘-click: the Mac's default browser (recorded in a test run), and no pane.
  await link.click({ modifiers: ['Meta'] })
  await expect.poll(external).toEqual([`${pageUrl}hello`])
  expect(await paneUrls()).not.toContain(`${pageUrl}hello`)

  // A plain click: the pane beside the chat.
  await link.click()
  await expect.poll(paneUrls, { timeout: 15_000 }).toContain(`${pageUrl}hello`)
  expect(await external()).toEqual([`${pageUrl}hello`])

  // A mailto: link is not ours: it never goes to the pane or the web-link path.
  const urls = await paneUrls()
  expect(urls.some((u) => u.startsWith('mailto:'))).toBe(false)

  if (shots) {
    mkdirSync(shots, { recursive: true })
    for (const theme of ['light', 'dark'] as const) {
      await window.evaluate((t) => {
        localStorage.setItem('cove.theme', t)
        document.documentElement.setAttribute('data-theme', t)
        document.documentElement.classList.toggle('dark', t === 'dark')
      }, theme)
      await window.waitForTimeout(600)
      await window.screenshot({ path: join(shots, `link-pane-${theme}.png`) })
    }
  }
})

test('an address in an ask card is a link that opens in the pane too', async () => {
  const q = window.locator('.easy-choices-q a').first()
  await expect(q).toBeVisible({ timeout: 15_000 })
  await expect(q).toHaveText(`${pageUrl}ask`)
  await q.click()
  await expect.poll(paneUrls, { timeout: 15_000 }).toContain(`${pageUrl}ask`)
  // The question is still open: clicking its link is not an answer.
  await expect(window.locator('.easy-choices-q').first()).toBeVisible()
})

test('"Open links in: System browser" sends a plain click outside, and Settings shows both', async () => {
  await window.click('.sidebar-settings[title="Settings"]')
  await window.click('.settings-nav-item:has-text("General")')
  await expect(window.getByTestId('link-target-pane')).toHaveAttribute('aria-checked', 'true')
  await expect(window.getByTestId('agent-browser-builtin')).toHaveAttribute('aria-checked', 'true')
  if (shots) {
    const row = window.locator('.settings-section').first()
    await window.getByTestId('agent-browser-builtin').scrollIntoViewIfNeeded()
    for (const theme of ['light', 'dark'] as const) {
      await window.evaluate((t) => {
        localStorage.setItem('cove.theme', t)
        document.documentElement.setAttribute('data-theme', t)
        document.documentElement.classList.toggle('dark', t === 'dark')
      }, theme)
      await window.waitForTimeout(400)
      await window.screenshot({ path: join(shots, `settings-${theme}.png`) })
    }
    void row
  }
  await window.getByTestId('link-target-system').click()
  expect(await window.evaluate(() => localStorage.getItem('cove.linkTarget'))).toBe('system')
  await window.keyboard.press('Escape')
  await window.click('.sidebar-item:has-text("e2e-project")')
  const link = window.locator('.md a', { hasText: 'open the preview' }).first()
  await expect(link).toBeVisible({ timeout: 15_000 })
  const before = (await external()).length
  await link.click()
  await expect.poll(async () => (await external()).length).toBe(before + 1)
  await window.evaluate(() => localStorage.removeItem('cove.linkTarget'))
})
