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
import { tmpdir } from 'os'

/**
 * The agent moves a conversation to the user's own browser by itself (the person,
 * 2026-12-12: "agent should be able to switch the browser!"). browser_use('yours') is
 * called over the tool server as Claude Code calls it; the pill follows at once, the
 * chat gets one quiet line, and nothing launches until the agent's next navigate.
 *
 * No real browser: Brave, Chrome and Edge are stand-ins (COVE_E2E_BROWSER_DIR)
 * whose "binary" only writes down that it was started, so a launch cannot go
 * unnoticed and the test runs where none is installed.
 */

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
let fakeApps: string
let launched: string
let mcpUrl: string
let wsId: string
let chatId: string

async function tool(name: string, args: Record<string, unknown>, chat = chatId): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`,
    {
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
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

const browserOf = (chat = chatId): Promise<string> =>
  window.evaluate((scope) => window.cove.browsersGet(scope), `${wsId}::${chat}`)
const launches = (): string => (existsSync(launched) ? readFileSync(launched, 'utf8') : '')

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-bask-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-bask-proj-'))
  fakeApps = mkdtempSync(join(tmpdir(), 'cove-e2e-bask-apps-'))
  launched = join(fakeApps, 'launched.txt')
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  // Whichever one counts as "yours" on this Mac, it is a stand-in.
  for (const [bundle, binary] of [
    ['Brave Browser.app', 'Brave Browser'],
    ['Google Chrome.app', 'Google Chrome'],
    ['Microsoft Edge.app', 'Microsoft Edge']
  ]) {
    const dir = join(fakeApps, bundle, 'Contents', 'MacOS')
    mkdirSync(dir, { recursive: true })
    const bin = join(dir, binary)
    writeFileSync(bin, `#!/bin/sh\necho "${binary}" >> '${launched}'\n`)
    chmodSync(bin, 0o755)
  }

  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_BROWSER_DIR: fakeApps,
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
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
  const tree = await window.evaluate(() => window.cove.storeTree())
  wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
  await window.click('.sidebar-item:has-text("e2e-project")')
  // A conversation on screen, made the way a person would: ⌘K → New chat.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
  )
  await window.waitForSelector('.cmdk-panel')
  await window.keyboard.type('New chat')
  await window.keyboard.press('Enter')
  await expect
    .poll(async () => (await window.evaluate((id) => window.cove.chatList(id), wsId)).length)
    .toBeGreaterThan(0)
  chatId = (await window.evaluate((id) => window.cove.chatList(id), wsId))[0].id
})

test.afterAll(async () => {
  await app?.close()
  for (const dir of [userDataDir, projectDir, fakeApps])
    if (dir) rmSync(dir, { recursive: true, force: true })
})

test('the agent switches itself, the chat says so, and nothing launches yet', async () => {
  const said = await tool('browser_use', { which: 'yours', site: 'https://www.namecheap.com/domains' })
  expect(said).toMatch(/now drive (Brave|Chrome|Edge)/)
  expect(said).toContain('do not ask them to switch')
  // No card, and the conversation moved at once.
  await expect(window.locator('.easy-browser-ask')).toHaveCount(0)
  const now = await browserOf()
  expect(now).not.toBe('builtin')
  const name = { brave: 'Brave', chrome: 'Chrome', edge: 'Edge' }[now as 'brave']
  await expect(window.getByText(`Switched to ${name} for namecheap.com`).first()).toBeVisible({
    timeout: 10_000
  })
  // It opens on the agent's next navigate, as before.
  expect(launches()).toBe('')

  if (process.env.COVE_E2E_SHOTS) {
    mkdirSync(process.env.COVE_E2E_SHOTS, { recursive: true })
    await window.screenshot({ path: join(process.env.COVE_E2E_SHOTS, 'switched.png') })
  }

  // Again: already there, no second line.
  expect(await tool('browser_use', { which: 'yours', site: 'namecheap.com' })).toMatch(/now drive/)
  await expect(window.getByText(`Switched to ${name} for namecheap.com`)).toHaveCount(1)

  // And back, with its own line.
  await tool('browser_use', { which: 'built-in', site: 'namecheap.com' })
  expect(await browserOf()).toBe('builtin')
  await expect(
    window.getByText("Switched back to Superagent's browser for namecheap.com").first()
  ).toBeVisible({ timeout: 10_000 })
})

test('picking a browser in the Browser pill needs no switch call', async () => {
  const other = await window.evaluate((id) => window.cove.chatCreate(id), wsId)
  const list = await window.evaluate(() => window.cove.browsersList())
  const pick = list.find((b) => b.id !== 'builtin')!
  await window.evaluate(
    ([scope, id]) => window.cove.browsersSet(scope, id as 'brave'),
    [`${wsId}::${other}`, pick.id]
  )
  expect(await browserOf(other)).toBe(pick.id)
  expect(await tool('browser_use', { which: 'yours' }, other)).toContain(`now drive ${pick.name}`)
  await expect(window.locator('.easy-browser-ask')).toHaveCount(0)
})
