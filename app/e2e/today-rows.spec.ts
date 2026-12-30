import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * What a Today row says and does when its project is not the simple case: a browser project, the
 * same name in two workspaces, a chat of another workspace or an archived one, a deleted project.
 * Made-up data in a store of its own; claude is a stand-in. TODAY_SHOTS=<folder> saves pictures,
 * light and dark, at 1440 and 900 px. COVE_APP_OUT runs another build.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const OUT = process.env.TODAY_SHOTS

const COMMAND =
  'git push origin release/2027-01-importer-rewrite --force-with-lease --follow-tags --set-upstream --push-option=ci.variable=RELEASE_NOTES=full --verbose --progress --atomic --signed=if-asked'
const LONG_NAME = 'harbour film festival website and ticket shop relaunch'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => console.log(JSON.stringify({ session_id: 's-w', parent_tool_use_id: null, ...o }))
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user' || !JSON.stringify(m.message.content).includes('PERMIT')) continue
    const url = fs.readFileSync(process.env.MCP_URL_FILE, 'utf8')
    for (const chat of fs.readFileSync(process.env.CHAT_FILE, 'utf8').split('\\n'))
      void fetch(url + '?' + chat, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'permission_prompt', arguments: { tool_name: 'Bash', input: { command: process.env.COMMAND } } } }) })
  }
})
setInterval(() => {}, 1000)
`

/** A red square with a J, as a site's favicon. */
const FAVICON = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#c0392b"/><text x="16" y="24" font-size="22" font-family="Helvetica" fill="#fff" text-anchor="middle">J</text></svg>'
).toString('base64')}`

let app: ElectronApplication
let page: Page
let tmp: string
let db: string

const sql = (q: string): void => {
  execFileSync('/usr/bin/sqlite3', [db, q])
}

async function launch(): Promise<void> {
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: join(tmp, 'data'),
      COVE_E2E_PROJECT: join(tmp, 'proj'),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url'),
      MCP_URL_FILE: join(tmp, 'mcp-url'),
      CHAT_FILE: join(tmp, 'chat'),
      COMMAND,
      HOME: join(tmp, 'home'),
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate((icon) => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.sidebarCollapsed', '0')
    localStorage.setItem('favicon:p-web', icon)
  }, FAVICON)
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 30_000 })
}

async function openToday(): Promise<void> {
  await page.locator('.sidebar-dash-row', { hasText: 'Today' }).click()
  await expect(page.locator('.today h1')).toHaveText('Today')
}

const activeSpace = (): Promise<string | null> =>
  page.evaluate(async () => (await window.cove.spacesList()).active)

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cove-today-rows-'))
  for (const d of ['data', 'proj', 'home/.claude']) mkdirSync(join(tmp, d), { recursive: true })
  writeFileSync(join(tmp, 'home', '.claude', 'settings.json'), '{}')
  writeFileSync(join(tmp, 'home', '.claude.json'), '{}')
  writeFileSync(join(tmp, 'proj', 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  db = join(tmp, 'data', 'cove.db')

  // Once to make the store, then the made-up projects go into it.
  await launch()
  // Made on first use.
  await page.evaluate(() => window.cove.contactsDue('2026-01-01'))
  await app.close()
  const now = Date.now()
  const proj = join(tmp, 'proj')
  const project = (id: string, name: string, space: string, kind: string, at: number): string =>
    `insert into workspaces (id, groupId, name, path, position, kind, spaceId)
       select '${id}', groupId, '${name}', '${proj}', ${at}, '${kind}', '${space}' from workspaces where name = 'e2e-project';`
  const chat = (id: string, ws: string, title: string, archived: number | null = null): string =>
    `insert into chats (id, workspaceId, title, provider, position, updatedAt, data, archivedAt)
       values ('${id}', '${ws}', '${title}', 'claude', 1, ${now}, '[]', ${archived ?? 'null'});`
  const card = (id: string, ws: string, title: string, chatId = ''): string =>
    `insert into cards (id, workspaceId, title, status, chatId, createdAt, updatedAt)
       values ('${id}', '${ws}', '${title}', 'doing', ${chatId ? `'${chatId}'` : 'null'}, ${now}, ${now});`
  const contact = (id: string, ws: string, name: string): string =>
    `insert into contacts (id, workspaceId, name, ask, status, followUp, createdAt, updatedAt)
       values ('${id}', '${ws}', '${name}', 'A venue for the opening?', 'sent', '2026-01-01', ${now}, ${now});`
  sql(`insert into spaces (id, name, position) values ('work', 'Work', 1);
    ${project('p-home', 'portal', 'default', 'app', 10)}
    ${project('p-work', 'portal', 'work', 'app', 11)}
    ${project('p-web', 'Hiring', 'default', 'browser', 12)}
    ${project('p-long', LONG_NAME, 'default', 'app', 13)}
    ${chat('c-work', 'p-work', 'Nightly import')}
    ${chat('c-old', 'p-home', 'Old plan', now)}
    ${chat('c-long', 'p-long', 'Ticket shop release')}
    ${card('k-home', 'p-home', 'Fix the header')}
    ${card('k-work', 'p-work', 'Rewrite the importer', 'c-work')}
    ${card('k-web', 'p-web', 'Answer the applicants')}
    ${contact('f-work', 'p-work', 'Ada Example')}
    ${contact('f-gone', 'p-gone', 'Grace Example')}`)

  await launch()
  writeFileSync(
    join(tmp, 'chat'),
    ['ws=p-work&chat=c-work', 'ws=p-home&chat=c-old', 'ws=p-long&chat=c-long'].join('\n')
  )
  await page.evaluate(() => window.cove.todayAsk('PERMIT'))
  await openToday()
  await expect(page.locator('.tr-ask')).toHaveCount(3, { timeout: 30_000 })
  await page.waitForTimeout(1500)
})

test.afterAll(async () => {
  await app?.close()
})

const todo = (title: string): ReturnType<Page['locator']> =>
  page.locator('.today-td', { hasText: title })
const ask = (words: string): ReturnType<Page['locator']> =>
  page.locator('.tr-ask', { hasText: words })

test('the rows say which project, and which chat', async () => {
  if (OUT) {
    mkdirSync(OUT, { recursive: true })
    for (const w of [1440, 900]) {
      await app.evaluate(
        ({ BrowserWindow }, ww) => BrowserWindow.getAllWindows()[0].setSize(ww, 900),
        w
      )
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.addStyleTag({
          content: `.sidebar{background:${theme === 'dark' ? '#26272e' : '#ececef'}!important}`
        })
        for (const [name, at] of [
          ['asks', '[data-testid="today-needs-you"]'],
          ['todo', '.today-col[aria-label="To-do"]']
        ]) {
          await page.locator(at).evaluate((el) => el.scrollIntoView({ block: 'start' }))
          await page.waitForTimeout(500)
          await page.screenshot({ path: join(OUT, `rows-${w}-${theme}-${name}.png`) })
        }
      }
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  }
  // A browser project wears the site's icon, as in the sidebar.
  await expect.soft(todo('Answer the applicants').locator('.project-tile img')).toHaveCount(1)
  // The same name in two workspaces: each says which.
  await expect.soft(todo('Fix the header')).toContainText('Default')
  await expect.soft(todo('Rewrite the importer')).toContainText('Work')
  // A chat of another workspace, and an archived one, keep their titles.
  await expect.soft(ask('Nightly import')).toHaveCount(1)
  await expect.soft(ask('Old plan')).toHaveCount(1)
  // The project has its own line, so the command keeps both of its lines.
  const lines = ask('Ticket shop release').locator('.tr-line')
  await expect.soft(lines).toHaveCount(2)
  await expect.soft(lines.last()).not.toContainText('harbour')
  await expect.soft(lines.last()).toContainText('git push origin release')
  // A follow-up whose project is gone.
  await expect.soft(page.getByTestId('today-followups')).toContainText('Deleted project')
  // A to-do of the other workspace that has its chat: no second one.
  await expect.soft(todo('Rewrite the importer').locator('.today-pill')).toHaveText('Open chat')
})

test('Open chat and a follow-up go to the other workspace', async () => {
  test.skip((await todo('Rewrite the importer').locator('.today-pill').innerText()) !== 'Open chat')
  expect(await activeSpace()).toBe('default')
  await todo('Rewrite the importer').locator('.today-pill').click()
  await expect.poll(activeSpace).toBe('work')
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('activeChat:p-work')))
    .toBe('c-work')
})

test('a follow-up switches workspace to the project’s contacts', async () => {
  await page.evaluate(() => window.cove.spacesSwitch('default'))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 30_000 })
  await openToday()
  await page.locator('.today-follow-row', { hasText: 'Ada Example' }).click()
  await expect.poll(activeSpace).toBe('work')
  await expect(page.locator('.today')).toHaveCount(0)
  await expect(page.getByText('Ada Example').first()).toBeVisible()
})
