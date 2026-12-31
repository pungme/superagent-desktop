import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { pressAsk } from './stand-in'
import { join } from 'path'
import { execFileSync } from 'child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { checkSite } from '../src/test/check-site'
import { BRAVE, quietBrave } from '../src/test/quiet-brave'

/**
 * A sign-in page whose "verify you are human" box fails in a browser under remote control, opened by an
 * agent in a real (headless) Brave, on a CLONE of the person's stores (COVE_PERF_DATA; never the live
 * files): the card, "Open Brave" (the page again, without the agent), Done, and the pane's own
 * "Sign in yourself". CHECK_PROJECT names a project with a chat; CHECK_SHOTS=<folder> saves pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CHECK_SHOTS
const PROJECT = process.env.CHECK_PROJECT ?? 'opencrew'
test.skip(!DATA || !existsSync(BRAVE), 'set COVE_PERF_DATA; needs Brave')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') console.log('2.1.314 (Claude Code)')
if (cmd === 'auth' && sub === 'status') console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' }))
process.exit(0)
`

test('real data: a check that fails for the agent goes to the person, without the agent', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-check-'))
  const data = join(tmp, 'data')
  const home = join(tmp, 'home')
  mkdirSync(data)
  mkdirSync(home)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const [wsId, chatId] = execFileSync('sqlite3', [
    join(data, 'cove.db'),
    `select w.id, c.id from workspaces w join chats c on c.workspaceId=w.id where w.name='${PROJECT}' and c.id != ifnull(w.conductorChatId,'') order by c.updatedAt desc limit 1`
  ])
    .toString()
    .trim()
    .split('|')
  expect(chatId, `a chat of ${PROJECT} in the copy`).toBeTruthy()
  // No real agent may wake on the copy.
  const bin = join(tmp, 'bin')
  mkdirSync(bin)
  for (const name of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, name), FAKE)
    chmodSync(join(bin, name), 0o755)
  }
  const site = await checkSite()
  const urlFile = join(data, 'mcp-url.txt')
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_CODEX_BIN: join(bin, 'codex'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_BROWSER_DIR: quietBrave(join(tmp, 'apps')),
      COVE_E2E_CHECK_HOST: site.checkHost,
      NODE_ENV: 'production'
    }
  })
  const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const res = await fetch(
      `${readFileSync(urlFile, 'utf8')}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chatId)}`,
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
    const json = JSON.parse(
      text.startsWith('{')
        ? text
        : text
            .split('\n')
            .find((l) => l.startsWith('data: '))!
            .slice(6)
    )
    if (json.error) throw new Error(json.error.message)
    return (json.result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n')
  }
  const shoot = async (page: Page, name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const theme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
        const st =
          document.getElementById('check-bg') ??
          document.head.appendChild(document.createElement('style'))
        st.id = 'check-bg'
        st.textContent = `.sidebar{background:${t === 'dark' ? '#26272e' : '#ececef'}!important}`
      }, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
    }
  }
  const profile = join(data, 'browsers', 'brave')
  /** How Brave runs on our profile now: under remote control, or not. */
  const brave = (): 'agent' | 'person' | 'none' => {
    const lines = execFileSync('ps', ['-axo', 'args'], { maxBuffer: 1 << 26 })
      .toString()
      .split('\n')
      .filter((l) => l.includes(`--user-data-dir=${profile}`) && !l.includes('--type='))
    if (!lines.length) return 'none'
    return lines.some((l) => l.includes('remote-debugging')) ? 'agent' : 'person'
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered', 'cove.e2e'])
        localStorage.setItem(k, '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const show = (): Promise<boolean> =>
      page.evaluate(
        ([w, c]) => {
          type S = {
            activeWorkspaceId: string | null
            activeChatId: Record<string, string>
            selectChat(w: string, c: string): void
            setActive(w: string): void
          }
          const st = (window as unknown as { __store: { getState(): S } }).__store.getState()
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

    await tool('browser_use', { which: 'yours', site: '127.0.0.1' })
    const url = `${site.url}/login?state=1`
    expect(await tool('browser_navigate', { url })).toContain('(in Brave)')
    const card = page.locator('.easy-handoff:visible')
    await expect(card).toContainText('Sign in to 127.0.0.1 yourself', { timeout: 20_000 })
    await expect(page.locator('.external-pane-view img:visible')).toBeVisible({ timeout: 15_000 })
    expect(brave()).toBe('agent')
    await shoot(page, '1-asked')

    await pressAsk(card.getByRole('button', { name: 'Open Brave' }))
    const line = page.locator('.external-pane-signin:visible')
    await expect(line).toContainText('open without the agent', { timeout: 20_000 })
    await expect.poll(brave, { timeout: 20_000 }).toBe('person')
    await expect.poll(() => site.asked.length, { timeout: 15_000 }).toBe(2)
    expect(site.asked[1]).toBe('/login?state=1')
    // Only the person ends it: Superagent's own notes to agents keep coming meanwhile.
    await page.waitForTimeout(8000)
    await expect(line).toContainText('open without the agent')
    await shoot(page, '2-open-without-agent')

    // Done on the card closes that window; the agent's next step has the browser again.
    await card.getByRole('button', { name: 'Done' }).click()
    await expect(line).toContainText('Saving your sign-in')
    await expect(line).toHaveCount(0, { timeout: 45_000 })
    await expect(card).toHaveCount(0)
    expect(await tool('browser_navigate', { url: `${site.url}/contact` })).toContain('(in Brave)')
    expect(brave()).toBe('agent')

    // By hand, on any page.
    const byHand = page
      .locator('.external-pane-bar:visible')
      .getByRole('button', { name: 'Sign in yourself' })
    await expect(byHand).toBeVisible()
    await shoot(page, '3-by-hand')
    await byHand.click()
    await expect.poll(brave, { timeout: 20_000 }).toBe('person')
    await expect(line).toContainText('press I’m signed in')
  } finally {
    await app.close()
    site.close()
    await expect.poll(brave, { timeout: 15_000 }).toBe('none')
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
