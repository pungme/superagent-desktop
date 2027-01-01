import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig, shoot, type Rig } from './_user-apps'

/**
 * The landing page's pictures of the Agents page ("There's an agent for that"): the store, and three
 * agents a person had made (their pages are beside this file). A hidden test copy, made-up entries, a stand-in
 * agent. Kept out of the suite: build the app, then in app/
 *   cp scripts/landing-apps/pictures.ts e2e/landing-apps.spec.ts   (and remove it after)
 *   LANDING_APPS=$PWD/scripts/landing-apps LANDING_SHOTS=<out> npx playwright test e2e/landing-apps.spec.ts
 * An agent more in CATALOG: take the store's picture again, and add one <li> under "There's an agent for that" in docs/index.html.
 */
const FROM = process.env.LANDING_APPS!, OUT = process.env.LANDING_SHOTS!
mkdirSync(OUT || '/tmp', { recursive: true })
test.skip(!FROM || !OUT, 'set LANDING_APPS and LANDING_SHOTS')
type Open = Awaited<ReturnType<Rig['launch']>>
/** Projects a visitor could have, with work done this week. The first start makes the test copy's store; they are written into that. */
const PROJECTS: [string, number][] = [['storefront', 23], ['courier-app', 9], ['website', 4]]
async function open(env: Record<string, string> = {}): Promise<Open & { r: Rig }> {
  const r = rig(), at = (n: string): string => join(r.tmp, 'work', n)
  for (const [name, commits] of PROJECTS) {
    mkdirSync(at(name), { recursive: true })
    const git = (...a: string[]): void => void execFileSync('git', ['-C', at(name), '-c', 'user.name=Sam', '-c', 'user.email=sam@example.com', ...a], { stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    for (let i = 0; i < commits; i++) git('commit', '-q', '--allow-empty', '-m', `Change ${i}`)
  }
  await (await r.launch({ COVE_E2E_PROJECT: at('storefront') })).app.close()
  const db = join(r.data, 'cove.db')
  const more = PROJECTS.slice(1).map(([n], i) => `INSERT INTO workspaces (id, groupId, name, path, position) SELECT 'p${i}', groupId, '${n}', '${at(n)}', ${i + 1} FROM workspaces WHERE name = 'storefront';`)
  execFileSync('/usr/bin/sqlite3', [db, `UPDATE workspaces SET name = 'storefront' WHERE name = 'e2e-project'; ${more.join(' ')}`])
  const { app, page } = await r.launch({ COVE_E2E_PROJECT: at('storefront'), ...env })
  await page.evaluate(() => localStorage.setItem('cove.theme', 'light'))
  await page.reload()
  await page.waitForSelector('.sidebar')
  return { app, page, r }
}
/** A tool of the app's own agent, called at the address its chat was given. */
const tool = async (r: Rig, name: string, args: object): Promise<void> => {
  const started = readFileSync(r.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).args as string[] | undefined).filter((x) => x?.includes('--mcp-config')).at(-1)!
  const { url } = Object.values(JSON.parse(readFileSync(started[started.indexOf('--mcp-config') + 1], 'utf8')).mcpServers as Record<string, { url: string }>)[0]
  const said = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((x) => x.text())
  expect(said).toContain('It is now')
}
/** The Conductor's offer put away with its own button; behind the see-through sidebar there is no window here. The window's buttons are drawn where the Mac has them. */
const quiet = async (page: Open['page']): Promise<void> => {
  const no = page.getByTestId('sidebar-conductor-empty').getByRole('button', { name: /close|dismiss|hide|not now/i }).first()
  if (await no.isVisible().catch(() => false)) await no.click()
  await page.addStyleTag({ content: '.sidebar,body{background:#ededee!important}*{caret-color:transparent!important}' })
  await page.evaluate(() => {
    ;['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => document.body.append(Object.assign(document.createElement('i'), { style: `position:fixed;z-index:9999;left:${19 + i * 20}px;top:19px;width:12px;height:12px;border-radius:6px;background:${c}` })))
    ;(document.activeElement as HTMLElement)?.blur()
  })
  await page.waitForTimeout(900)
}

test('the store', async () => {
  test.setTimeout(90_000)
  const { app, page } = await open()
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960)) // all six in sight
    await page.getByTestId('sidebar-apps').click()
    await expect(page.getByTestId('apps-page')).toBeVisible()
    await quiet(page)
    await shoot(app, page, null, join(OUT, 'store.png'))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 1080))
    await page.waitForTimeout(1200)
    await shoot(app, page, null, join(OUT, 'store-small.png'))
  } finally {
    await app.close()
  }
})

const MADE = [
  { id: 'pricewatch', name: 'Price watch', icon: 'chart', color: 'orange', make: 'Make an agent that reads our rivals’ pricing pages and shows me what changed', made: 'It is ready. Give me the addresses, and ask me here whenever you want them read again.', ask: 'Read halden.example, orbitdesk.example and tidewater.example', said: 'I read all three. Halden went from €24 to €31, so you are the cheaper one now.' },
  { id: 'leasecheck', name: 'Lease check', icon: 'note', color: 'orange', make: 'Make an agent that reads a contract and shows me what to ask before I sign', made: 'It is ready. Drop a contract here and I read it.', ask: 'Here is the lease for the new studio', said: 'I read all 14 pages and marked four points. The repairs on page 6 could cost you the most.' },
  { id: 'crashreader', name: 'Crash reader', icon: 'check', color: 'red', make: 'Make an agent that reads our crash reports and tells me what to fix first', made: 'It is ready. Tell me where the reports are.', ask: 'They are in ~/crashes, the code is in storefront', said: 'Fix the empty address first: 248 of 312 crashes, all since the one-page checkout.' }
] as const
for (const a of MADE)
  test(`made: ${a.name}`, async () => {
    test.setTimeout(90_000)
    const { app, page, r } = await open({ FAKE_MAP: JSON.stringify([[a.ask, a.id, a.said], [a.make, a.id, a.made]]) })
    writeFileSync(join(r.pages, `${a.id}.html`), readFileSync(join(FROM, `${a.id}.html`), 'utf8').replace('/* style.css */', readFileSync(join(FROM, 'style.css'), 'utf8')))
    try {
      const { id } = (await page.evaluate((brief) => window.cove.userApps.make(brief), a.make))!
      copyFileSync(join(FROM, `${a.id}.json`), join(r.data, 'apps', id, 'files', 'work.json'))
      await expect.poll(() => page.evaluate(async () => (await window.cove.userApps.list()).some((x) => x.working)), { timeout: 30_000 }).toBe(false)
      await page.evaluate((id) => window.cove.userApps.open(id), id)
      await expect.poll(async () => String(await inApp(app, id, 'document.body.innerText')), { timeout: 30_000 }).not.toBe('(not open)')
      // Its name, icon and colour, as the one that builds it gives them on the first build.
      await tool(r, 'apps_change', { id, name: a.name, icon: a.icon, color: a.color })
      const box = page.locator('textarea').filter({ visible: true }).last()
      await box.fill(a.ask)
      await box.press('Enter')
      await expect(page.getByText(a.said.slice(0, 24)).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 })
      await quiet(page)
      await shoot(app, page, id, join(OUT, `${a.id}.png`))
      // For a phone: the agent's own page, in a small window beside a wide sidebar, with its chat closed.
      await page.evaluate((id) => { localStorage.setItem('cove.sidebarWidth', '440'); localStorage.setItem(`appSolo:${id}`, '1') }, id)
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640))
      await page.reload()
      await page.waitForSelector('.sidebar')
      await page.evaluate((id) => window.cove.userApps.open(id), id)
      await page.waitForTimeout(2500)
      await quiet(page)
      await shoot(app, page, id, join(OUT, `${a.id}-phone.png`))
    } finally {
      await app.close()
    }
  })
