import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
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
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { backdrop, narrowReport, sizeWindow, type NarrowReport } from './narrow-checks'
import { CHAT_MIN } from '../src/shared/conductor-split'

/**
 * Every Conductor surface at 800 / 900 / 1000 / 1100 / 1440 px, light and dark, on a COPY of the
 * person's real stores (COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite,
 * cloned again here so the folder is never written). Review #236 (beta.88) failed it: at 800 the
 * chat was ~230px with "M e s s a g e" one letter per line, at 900–1100 the approval strip cut
 * Deny off, and the compact card's Allow touched its edge.
 *
 * Surfaces: superagent's Conductor with every agent reopened (31), one running, three permission
 * requests (strip + cards); wepush's Conductor (ask cards); the compact column (To-dos open); an
 * opened agent; Settings → Statistics and → Conductor. Checks at every width: the chat column is
 * never under CHAT_MIN, the message box is wide, no button is clipped, no text is squeezed into a
 * few letters per line. NARROW_SHOTS=<dir> saves 2x pictures, NARROW_LABEL names them
 * (before/after); NARROW_BEFORE=1 only takes pictures (an old build through COVE_APP_OUT).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NARROW_SHOTS
const LABEL = process.env.NARROW_LABEL ?? 'after'
const BEFORE = !!process.env.NARROW_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const WIDTHS = (process.env.NARROW_WIDTHS ?? '800,900,1000,1100,1440').split(',').map(Number)
/** Every 50px from the 800px minimum to 1440: the sidebar's fold point flips in between (#245). */
const STEPS = process.env.NARROW_WIDTHS
  ? WIDTHS
  : [...Array.from({ length: 13 }, (_, i) => 800 + i * 50), 1440]

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
process.stdin.on('data', () => {
  let i = 0
  setInterval(() => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking the layout at width ' + (i++) + '. ' } } }), 400)
})
`

function quietMain(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and NARROW_SHOTS')

test('real data: every Conductor surface holds at 800–1440px, light and dark', async () => {
  test.setTimeout(900_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-narrow-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-narrow-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-narrow-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const wsOf = (name: string): { ws: string; main: string } => {
    const ws = sql(`SELECT id FROM workspaces WHERE name = '${name}' AND conductorChatId IS NOT NULL`)
    return { ws, main: sql(`SELECT conductorChatId FROM workspaces WHERE id = '${ws}'`) }
  }
  const sa = wsOf('superagent')
  const idOf = (n: number): string =>
    sql(`SELECT id FROM chats WHERE conductorParentId = '${sa.main}' AND ticketNumber = ${n}`)
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${sa.main}'`)
  console.log('AGENTS', sql(`SELECT COUNT(*) FROM chats WHERE conductorParentId='${sa.main}'`))

  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', quietMain(APP_OUT)],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const reports: Record<string, NarrowReport> = {}
  const failures: string[] = []
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.removeItem('cove.sidebarCollapsed')
      localStorage.removeItem('cove.conductor.chatWidth')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const mcp = readFileSync(join(fake, 'mcp-url.txt'), 'utf8')
    const ask = (chat: string, command: string): void => {
      void fetch(`${mcp}?ws=${encodeURIComponent(sa.ws)}&chat=${encodeURIComponent(chat)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'permission_prompt', arguments: { tool_name: 'Bash', input: { command } } }
        })
      }).catch(() => '')
    }

    const sweep = async (surface: string, chatCheck: boolean, widths = WIDTHS): Promise<void> => {
      for (const w of widths) {
        await sizeWindow(app, page, w)
        for (const dark of [false, true]) {
          await backdrop(page, dark)
          const tag = `${surface}-w${w}-${dark ? 'dark' : 'light'}`
          // A resize (and the sidebar folding) never closes an opened agent.
          if (surface.startsWith('opened') && !dark) {
            const n = await page.locator('[data-testid=conductor-inspector]:visible').count()
            if (n !== 1) failures.push(`${tag}: the opened agent closed while the window was resized`)
          }
          writeFileSync(join(OUT!, `${LABEL}-${tag}.png`), await page.screenshot())
          if (dark) continue
          const r = await narrowReport(page)
          reports[tag] = r
          console.log('NARROW', tag, JSON.stringify(r))
          if (chatCheck && r.chat > 0 && r.chat < CHAT_MIN - 1)
            failures.push(`${tag}: chat ${r.chat}px < ${CHAT_MIN}`)
          if (chatCheck && r.box > 0 && r.box < 200) failures.push(`${tag}: message box ${r.box}px`)
          // Every message box on screen, an opened agent's docked chat included (#245: "Messag / e").
          if (chatCheck && r.boxMin > 0 && r.boxMin < 300)
            failures.push(`${tag}: a message box is ${r.boxMin}px`)
          if (surface.startsWith('opened') && !BEFORE && r.open > 0 && r.open < CHAT_MIN - 1)
            failures.push(`${tag}: the opened agent's chat ${r.open}px < ${CHAT_MIN}`)
          // The tabs' strip (46px) comes out of the pane, not the chat, in the smallest window.
          if (chatCheck && r.view > 0 && r.view < (w <= 800 ? 274 : 300)) failures.push(`${tag}: view beside the chat ${r.view}px`)
          for (const c of r.clipped) failures.push(`${tag}: clipped ${c}`)
          for (const s of r.squeezed) failures.push(`${tag}: squeezed ${s}`)
        }
      }
      await sizeWindow(app, page, 1440)
    }
    const open = async (name: string): Promise<void> => {
      // The project may sit in another space of the copy: switch to its space first.
      await page.evaluate(async (n) => {
        const has = (t: Awaited<ReturnType<typeof window.cove.storeTree>>): boolean =>
          t.flatMap((g) => g.workspaces).some((x) => x.name === n)
        if (has(await window.cove.storeTree())) return
        const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
        for (const sp of st.spaces) {
          await window.cove.spacesSwitch(sp.id)
          if (has(await window.cove.storeTree())) return
        }
      }, name)
      await page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: name })
        .first()
        .locator('.sidebar-conductor-name')
        .click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
      await page.waitForTimeout(1500)
    }

    // superagent: a running agent and three permission requests.
    await page.evaluate((id) => window.cove.conductorSend(id, 'go on'), idOf(214))
    await open('superagent')
    ask(
      idOf(217),
      "cd /Users/x/film && sed -i '' '/^const THUMB = /d;/^const LIGHT = /d' index.html && node build.mjs --scenes 1-12 --out ./render"
    )
    await expect(page.getByTestId('conductor-escalations')).toContainText('landing video', {
      timeout: 15_000
    })
    ask(idOf(216), 'git push origin main')
    ask(idOf(212), 'rm -rf node_modules && npm install')
    await page.waitForTimeout(1500)
    await sweep('conductor', true, STEPS)
    if (!BEFORE) {
      // The folded sidebar shown anyway at 800: laid over the content, the chat keeps its width.
      await sizeWindow(app, page, 800)
      await page.locator('.sidebar-show').click()
      await page.waitForTimeout(600)
      for (const dark of [false, true]) {
        await backdrop(page, dark)
        writeFileSync(join(OUT!, `${LABEL}-sidebar-peek-w800-${dark ? 'dark' : 'light'}.png`), await page.screenshot())
      }
      const r = await narrowReport(page)
      if (r.chat < CHAT_MIN - 1) failures.push(`peek: chat ${r.chat}px`)
      await page.locator('.split-main.conductor > .split-side.desk:visible').first().click({ position: { x: 200, y: 20 } })
      await sizeWindow(app, page, 1440)
    }

    // The compact column: To-dos take the desk, the agents move beside the chat.
    await page.locator('.tile-todo-btn:visible').first().click()
    await page.waitForTimeout(1200)
    await sweep('compact', true)
    await page.locator('.tile-todo-btn:visible').first().click()
    await page.waitForTimeout(800)

    // An opened agent beside Main (the running one).
    await page
      .locator(`[data-testid=conductor-panel]:visible .cr[data-chat="${idOf(214)}"] .cr-open`)
      .first()
      .click()
    await expect(page.locator('[data-testid=conductor-inspector]:visible')).toHaveCount(1, {
      timeout: 15_000
    })
    await page.waitForTimeout(1500)
    await sweep('opened', true, STEPS)
    await page.locator('[aria-label="Back to all agents"]').first().click().catch(() => undefined)

    // wepush: ask cards.
    await open('wepush')
    await sweep('wepush', true, STEPS)

    // An opened agent with a question on it (an ask card inside its own chat).
    const asking = page.locator(
      '[data-testid=conductor-panel]:visible .cr[data-state="needs-you"] .cr-open'
    )
    if ((await asking.count()) > 0) {
      await asking.first().click()
      await expect(page.locator('[data-testid=conductor-inspector]:visible')).toHaveCount(1, {
        timeout: 15_000
      })
      await page.waitForTimeout(1500)
      await sweep('opened-ask', true, STEPS)
      await page.locator('[aria-label="Back to all agents"]').first().click().catch(() => undefined)
    } else failures.push('wepush: no agent with a question to open')

    // Settings.
    for (const section of ['statistics', 'conductor']) {
      await page.evaluate(
        (s) => window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: s } })),
        section
      )
      await page.waitForSelector('.settings-page', { timeout: 10_000 })
      if (section === 'conductor')
        await page.locator('.settings-nav button', { hasText: 'Conductor' }).first().click()
      await page.waitForTimeout(1500)
      await sweep(`settings-${section}`, false)
      await page.locator('.settings-done').click()
      await page.waitForTimeout(600)
    }
  } finally {
    writeFileSync(join(OUT!, `${LABEL}-report.json`), JSON.stringify({ reports, failures }, null, 2))
    await app.close().catch(() => undefined)
    for (const d of [fake, home, data]) rmSync(d, { recursive: true, force: true })
  }
  console.log('FAILURES', failures.length, '\n' + failures.join('\n'))
  if (!BEFORE) expect(failures).toEqual([])
})
