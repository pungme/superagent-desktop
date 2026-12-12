import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * An agent switches its own conversation's browser (browser_use) on a CLONE of the person's real
 * stores (COVE_PERF_DATA = a folder with cove.db + transcripts.sqlite; never the live files).
 * BSW_PROJECT (default opencrew, the screenshot's project) names a project with a chat; BSW_SHOTS=<folder> saves light and
 * dark pictures: the pill on Brave with the chat's one quiet line, then back on Superagent's browser.
 * Brave, Chrome and Edge are stand-ins (COVE_E2E_BROWSER_DIR) that only write down a launch.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.BSW_SHOTS
const PROJECT = process.env.BSW_PROJECT ?? 'opencrew'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test('real data: an agent switches its browser to Brave and back by itself', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-bsw-'))
  const data = join(tmp, 'data')
  const apps = join(tmp, 'apps')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const launched = join(apps, 'launched.txt')
  for (const [bundle, binary] of [['Brave Browser.app', 'Brave Browser']]) {
    const dir = join(apps, bundle, 'Contents', 'MacOS')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, binary), `#!/bin/sh\necho "${binary}" >> '${launched}'\n`)
    chmodSync(join(dir, binary), 0o755)
  }
  const [wsId, chatId] = execFileSync('sqlite3', [
    join(data, 'cove.db'),
    `select w.id, c.id from workspaces w join chats c on c.workspaceId=w.id where w.name='${PROJECT}' and c.id != ifnull(w.conductorChatId,'') order by c.updatedAt desc limit 1`
  ])
    .toString()
    .trim()
    .split('|')
  expect(chatId, `a chat of ${PROJECT} in the copy`).toBeTruthy()
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app: ElectronApplication = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_BROWSER_DIR: apps,
      NODE_ENV: 'production'
    }
  })
  const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const url = readFileSync(urlFile, 'utf8')
    const res = await fetch(`${url}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chatId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    })
    const text = await res.text()
    const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
    if (json.error) throw new Error(json.error.message)
    return (json.result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n')
  }
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      let st = document.getElementById('bsw-backdrop')
      if (!st) {
        st = document.createElement('style')
        st.id = 'bsw-backdrop'
        document.head.appendChild(st)
      }
      st.textContent = `.sidebar{background:${d ? '#26272e' : '#ececef'}!important}`
    }, dark)
  const shoot = async (page: Page, name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
    await theme(page, false)
  }
  const scope = `${wsId}::${chatId}`
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    // Show that chat (the real store may bring up a Conductor after start: keep selecting).
    const show = (): Promise<boolean> =>
      page.evaluate(
        ([w, c]) => {
          const st = (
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
          const shown = st.activeWorkspaceId === w && st.activeChatId[w] === c
          if (!shown) {
            st.setActive(w)
            st.selectChat(w, c)
          }
          return shown
        },
        [wsId, chatId] as const
      )
    await expect.poll(show, { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(1500)
    expect(await page.evaluate((s) => window.cove.browsersGet(s), scope)).toBe('builtin')
    await shoot(page, '1-before-builtin')

    const said = await tool('browser_use', { which: 'yours', site: 'namecheap.com' })
    expect(said).toContain('now drive Brave')
    expect(await page.evaluate((s) => window.cove.browsersGet(s), scope)).toBe('brave')
    expect(existsSync(launched)).toBe(false)
    await page.waitForTimeout(800)
    await shoot(page, '2-switched-brave')

    await tool('browser_use', { which: 'built-in', site: 'namecheap.com' })
    expect(await page.evaluate((s) => window.cove.browsersGet(s), scope)).toBe('builtin')
    await page.waitForTimeout(800)
    await shoot(page, '3-back-builtin')
  } finally {
    await app.close()
  }
})
