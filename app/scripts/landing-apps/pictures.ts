import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { begin } from './_app-start'
import { inApp, rig, shoot, type Rig } from './_user-apps'

/**
 * The landing page's pictures of the Agents page ("There's an agent for that"): the store, three ready agents with their work
 * done, and three agents a person had made (their pages are beside this file). A hidden test copy, made-up entries, a stand-in
 * agent. Kept out of the suite: build the app, then in app/
 *   cp scripts/landing-apps/pictures.ts e2e/landing-apps.spec.ts   (and remove it after)
 *   LANDING_APPS=$PWD/scripts/landing-apps LANDING_SHOTS=<out> npx playwright test e2e/landing-apps.spec.ts
 *   INBOX_SHOTS=<out>/inbox npx playwright test e2e/inbox.spec.ts -g "one press.*light"   (Inbox: 3-result-light.png)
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

/** As wide as on a desk, and in a small window: that one is read on a phone. */
const both = async (app: Open['app'], page: Open['page'], id: string | null, name: string): Promise<void> => {
  await shoot(app, page, id, join(OUT, `${name}.png`))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 700))
  await page.waitForTimeout(1200)
  // Side by side in a wide window, one at a time in a small one.
  const minutes = page.getByTestId('meetings').getByText('Minutes', { exact: true })
  if (await minutes.isVisible().catch(() => false)) await minutes.click()
  await page.waitForTimeout(500)
  await shoot(app, page, id, join(OUT, `${name}-small.png`))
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

/** Two of the ready agents with their made-up entries (the same as in the store's pictures). */
for (const id of ['bills', 'bug-triage'])
  test(`ready: ${id}`, async () => {
    test.setTimeout(90_000)
    const { run, page, id: at, close } = await begin(id, [], (DATA as Record<string, object>)[id], { theme: 'light' })
    try {
      await run.app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
      await quiet(page)
      await both(run.app, page, at, id)
    } finally {
      await close()
    }
  })

/** Meetings with one meeting that is finished, written into its folder: nothing is recorded, and no button that records is near. */
test('ready: meetings', async () => {
  test.setTimeout(90_000)
  const { app, page, r } = await open()
  try {
    const { id } = (await page.evaluate(() => window.cove.userApps.addOurs('meetings', false)))!
    const at = new Date(2026, 11, 15, 10)
    const m = '2026-12-15-launch32', dir = join(r.data, 'apps', id, 'meetings', m)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'words.jsonl'), TALK.map(([from, side, text]) => JSON.stringify({ from, to: from + 9, text, side }) + '\n').join(''))
    const item = (id: string, text: string, line: number, more: object = {}): object => ({ id, text, at: [line], ...more })
    writeFileSync(join(dir, 'meeting.json'), JSON.stringify({
      id: m, title: 'Launch of version 3.2', titleBy: 'person', startedAt: at.getTime(), seconds: 1125, lang: 'en-US', source: 'recorded', step: 'ready', heardTo: 1125, agent: 'claude', by: 'claude',
      levels: Array.from({ length: 160 }, (_, i) => 22 + Math.round(34 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.23)))),
      minutes: {
        summary: [item('s1', 'Version 3.2 goes out on Thursday. Offline works, and search is twice as fast.', 1), item('s2', 'The price page stays as it is until January.', 5)],
        decisions: [item('d1', 'Release 3.2 on Thursday at 9:00', 2), item('d2', 'No new prices before January', 5)],
        todos: [item('t1', 'Write the email to our readers', 3, { who: 'Mara', due: 'by Wednesday' }), item('t2', 'Test offline mode on an old iPad', 7, { who: 'Jonas' }), item('t3', 'Ask the printer about the stickers', 8)],
        questions: [item('q1', 'Who answers support on Thursday evening?', 9)], dropped: 0
      }
    }))
    await page.evaluate((id) => localStorage.setItem(`appSolo:${id}`, '1'), id)
    await page.evaluate((id) => window.cove.userApps.open(id), id)
    await page.getByTestId('meetings').getByText('Launch of version 3.2').first().click()
    await expect(page.getByTestId('meetings').getByText('Release 3.2 on Thursday at 9:00')).toBeVisible()
    await quiet(page)
    await both(app, page, null, 'meetings')
  } finally {
    await app.close()
  }
})
const TALK: [number, 'here' | 'call', string][] = [
  [4, 'here', 'Good morning. Today is about version 3.2 and the week after.'],
  [38, 'call', 'Offline works now. Search is about twice as fast as before.'],
  [71, 'here', 'Then let us release it on Thursday at nine. Everyone fine with that?'],
  [118, 'here', 'Mara, can you write the email to our readers by Wednesday?'],
  [140, 'call', 'Yes. I will keep it short, with one picture.'],
  [236, 'call', 'I would leave the prices alone until January.'],
  [262, 'here', 'Agreed, nothing changes there before January.'],
  [415, 'here', 'Jonas, can you test offline mode on an old iPad?'],
  [603, 'here', 'Somebody has to ask the printer about the stickers.'],
  [811, 'call', 'And who answers support on Thursday evening? We did not say.']
]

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
