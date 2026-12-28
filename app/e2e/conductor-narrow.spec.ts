import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { narrowReport, sizeWindow } from './narrow-checks'
import { CHAT_MIN } from '../src/shared/conductor-split'

/**
 * The Conductor in a narrow window (review #236, beta.88: at the 800px minimum the chat column was
 * ~230px with "M e s s a g e" one letter per line; at 900–1100 the approval strip cut Deny off; the
 * compact card's Allow touched its edge). A project with four agents (an ask with long hints, a
 * permission request, a plain one, a done one), Main's own ask with long hints, at 800 / 900 / 1100
 * / 1440 px, the full view and with To-dos beside the chat. Fails when the chat column is under
 * CHAT_MIN, the message box is narrow, a button is clipped, text is squeezed a few letters wide, or
 * a resize closes an opened agent. Real data: conductor-narrow-real.spec.ts.
 */
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`

const ASK = (q: string): string =>
  '```ask\n' +
  JSON.stringify({
    question: q,
    next: 'After you choose, I build the one you pick, test it on a copy of the real stores and push it to main.',
    multiple: false,
    options: [
      {
        label: 'Pictures out of chat state',
        hint: 'Biggest RAM and disk win (~100 MB heap, ~400 MB disk). Rewrites transcripts, so I would design it carefully first.'
      },
      {
        label: 'List safe deletions',
        hint: 'A dry-run list of old store copies, DerivedData and simulators, with sizes and last use, for you to approve.'
      },
      { label: 'Nothing more' }
    ]
  }) +
  '\n```'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-n', model: 'claude-opus-5-5', tools: [] })
process.stdin.on('data', () => {})
`

test('a narrow window never squeezes the Conductor chat or clips a button', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-narrow-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-narrow-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-narrow-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-narrow-home-'))
  const urlFile = join(data, 'mcp-url.txt')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const launch = (withFake: boolean): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        COVE_E2E_MCP_URL_FILE: urlFile,
        ...(withFake ? { COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), HOME: home } : {}),
        NODE_ENV: 'production'
      }
    })
  let app = await launch(false)
  const failures: string[] = []
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const ids: Record<string, string> = {}
      for (const [k, title] of [
        ['ask', 'Cut RAM and disk use'],
        ['perm', 'Sync answered asks to Conductor copies'],
        ['plain', 'Hide heartbeat messages from chat'],
        ['done', 'Scroll fix']
      ]) {
        ids[k] = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(ids[k], { title })
      }
      const st = await window.cove.conductorEnable(w.id, Object.values(ids))
      return { ids, ws: w.id, main: st!.chatId }
    })
    await page.waitForTimeout(500)
    await app.close()
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db')], {
      input: [
        'BEGIN;',
        ev(made.ids.ask, 1, 'user', { text: 'Measure RAM and disk' }),
        ev(made.ids.ask, 2, 'assistant', { text: `I measured RAM and disk.\n\n${ASK('Which of these should I do next?')}` }),
        ev(made.ids.perm, 1, 'user', { text: 'Sync the asks' }),
        ev(made.ids.perm, 2, 'assistant', { text: 'Cleaning the build first.' }),
        ev(made.ids.plain, 1, 'user', { text: 'Hide heartbeats' }),
        ev(made.ids.plain, 2, 'assistant', { text: 'Working on the filter.' }),
        ev(made.ids.done, 1, 'user', { text: 'Fix the scroll' }),
        ev(made.ids.done, 2, 'assistant', { text: 'Fixed and pushed to main as 4fa59ca.\n\nDONE' }),
        ev(made.main, 1, 'user', { text: 'what next for RAM?' }),
        ev(made.main, 2, 'assistant', {
          text: `#237 measured it. The biggest wins it found are below.\n\n${ASK('#237 Cut RAM and disk use: Which of these should I do next?')}`
        }),
        'COMMIT;'
      ].join('\n')
    })

    app = await launch(true)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.removeItem('cove.sidebarCollapsed')
      // A wide sidebar, like a person's: the narrow window has to fold it to keep the chat.
      localStorage.setItem('cove.sidebarWidth', '320')
      // The plain agent has no report, so it is Stopped, which the list folds away (rules v10).
      localStorage.setItem('cove.stoppedOpen', '1')
    })
    await sizeWindow(app, page, 1440)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')
    void fetch(`${mcp}?ws=${encodeURIComponent(made.ws)}&chat=${encodeURIComponent(made.ids.perm)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'permission_prompt',
          arguments: { tool_name: 'Bash', input: { command: 'rm -rf node_modules && npm install' } }
        }
      })
    }).catch(() => '')
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-escalations')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(800)

    const STEPS = [...Array.from({ length: 13 }, (_, i) => 800 + i * 50), 1440]
    const sweep = async (surface: string, widths = [800, 900, 1100, 1440]): Promise<void> => {
      for (const w of widths) {
        await sizeWindow(app, page, w)
        const r = await narrowReport(page)
        const tag = `${surface}@${w}`
        console.log('NARROW', tag, JSON.stringify(r))
        if (!r.mainAside && r.chat < CHAT_MIN - 1) failures.push(`${tag}: chat ${r.chat}px < ${CHAT_MIN}`)
        if (r.box > 0 ? r.box < 200 : !r.mainAside) failures.push(`${tag}: message box ${r.box}px`)
        // Every message box on screen, an opened agent's own included (review #245: "Messag / e").
        if (r.boxMin > 0 && r.boxMin < 300) failures.push(`${tag}: a message box is ${r.boxMin}px`)
        if (surface === 'opened' && r.open < CHAT_MIN - 1)
          failures.push(`${tag}: the opened agent's chat ${r.open}px < ${CHAT_MIN}`)
        // Main steps aside only when both chats cannot have their room.
        if (r.mainAside && w >= 1050) failures.push(`${tag}: Main stepped aside with room for both`)
        // The tabs' strip (46px) comes out of the pane, not the chat, in the smallest window.
        if (r.view > 0 && r.view < (w <= 800 ? 274 : 300)) failures.push(`${tag}: view beside the chat ${r.view}px`)
        for (const c of r.clipped) failures.push(`${tag}: clipped ${c}`)
        for (const s of r.squeezed) failures.push(`${tag}: squeezed ${s}`)
        if (surface === 'opened' && (await page.locator('[data-testid=conductor-inspector]:visible').count()) !== 1)
          failures.push(`${tag}: the opened agent closed on a resize`)
      }
    }
    await sweep('conductor')
    // The sidebar comes back by itself with the room (it was folded for the narrow window only).
    expect(await page.evaluate(() => localStorage.getItem('cove.sidebarCollapsed'))).not.toBe('1')
    expect((await narrowReport(page)).sidebar).toBeGreaterThan(200)

    // Showing the folded sidebar at 800 lays it over the content: the chat keeps its width, and a
    // click on the content puts it away again.
    await sizeWindow(app, page, 800)
    await page.locator('.sidebar-show').click()
    await expect(page.locator('.app.sidebar-peek')).toHaveCount(1)
    await page.waitForTimeout(400)
    const peek = await narrowReport(page)
    expect(peek.sidebar).toBeGreaterThan(200)
    expect(peek.chat).toBeGreaterThanOrEqual(CHAT_MIN - 1)
    // On the agents, right of the sidebar laid over the chat.
    await page.locator('.split-main.conductor > .split-side.desk:visible').first().click({ position: { x: 200, y: 20 } })
    await expect(page.locator('.app.sidebar-peek')).toHaveCount(0)
    // The person's own setting was never touched.
    expect(await page.evaluate(() => localStorage.getItem('cove.sidebarCollapsed'))).not.toBe('1')
    await sizeWindow(app, page, 1440)

    await page.locator('.tile-todo-btn:visible').first().click()
    await page.waitForTimeout(800)
    await sweep('beside-todo')
    await page.locator('.tile-todo-btn:visible').first().click()
    await page.waitForTimeout(600)

    await page
      .locator(`[data-testid=conductor-panel]:visible .cr[data-chat="${made.ids.plain}"] .cr-open`)
      .first()
      .click()
    await expect(page.locator('[data-testid=conductor-inspector]:visible')).toHaveCount(1, {
      timeout: 15_000
    })
    await sweep('opened', STEPS)
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
  expect(failures).toEqual([])
})
