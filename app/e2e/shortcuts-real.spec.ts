import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The keyboard on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of
 * cove.db and transcripts.sqlite; cloned again here, so the folder itself is never written). The
 * clone's closed agents are opened again (30+ on the list) and two are set running by a stand-in
 * `claude` that never finishes. KEYS_SHOTS=<folder> saves a numbered frame sequence, light and
 * dark: ↑/↓ through the list (it scrolls), Return, Esc back (the running agent keeps running),
 * ⌘⇧I, the next project's Conductor, the agents column hidden, the cheat sheet.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.KEYS_SHOTS
const PROJECT = process.env.KEYS_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-k', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {
  n++
  out({ type: 'assistant', session_id: 's-k', message: { id: 'a' + n, role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'Working through the screens one by one and checking each against the spec.' }] } })
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and KEYS_SHOTS')

test('real data: the keyboard through 30+ agents, light and dark', async () => {
  test.setTimeout(420_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-keys-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-keys-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    'UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL'
  ])
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
      localStorage.removeItem('cove.agentsHidden')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    // The sidebar's vibrancy is the window's: a quiet run has none, so paint it as the app does.
    await page.addStyleTag({
      content:
        'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
    })
    let frame = 0
    const shot = async (name: string): Promise<void> => {
      frame++
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(350)
        await page.screenshot({
          path: join(
            OUT!,
            `${String(frame).padStart(2, '0')}-${name}-${dark ? 'dark' : 'light'}.png`
          )
        })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    const menu = (c: string): Promise<void> =>
      app.evaluate(({ BrowserWindow }, ch) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send(ch)
      }, c)

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        ws: w.id,
        live: live.length,
        idle: live.filter((s) => s.status === 'idle' || s.status === 'done').map((s) => s.chatId)
      }
    }, PROJECT)
    console.log('KEYS agents', JSON.stringify(info))
    expect(info.live).toBeGreaterThanOrEqual(17)
    // Two agents running (the stand-in never finishes).
    const running = info.idle.slice(0, 2)
    for (const id of running)
      await page.evaluate(([c]) => void window.cove.conductorSend(c, 'Keep going.'), [id])

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const list = page.locator('[data-testid=conductor-panel]:visible .cd-view:not(.cd-out)')
    await expect(list.getByTestId('conductor-session').first()).toBeVisible({ timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect
      .poll(() => list.locator('.cr.hero, .cr[data-state=working]').count(), { timeout: 20_000 })
      .toBeGreaterThan(0)
    await page.waitForTimeout(1200)
    await shot('list')

    const selected = (): Promise<string | null> =>
      list
        .locator('.cr.kb-sel')
        .first()
        .getAttribute('data-chat', { timeout: 2000 })
        .catch(() => null)
    const order = await list
      .getByTestId('conductor-session')
      .evaluateAll((r) => r.map((x) => (x as HTMLElement).dataset.chat!))
    console.log('KEYS rows on the list', order.length)
    const composer = page.locator('[data-conductor-main] textarea.easy-input:visible').first()
    const draft = await composer.inputValue()
    console.log('KEYS Main draft length', draft.length)
    // A draft in the box (the real store has one): plain arrows are the box's, and do nothing here.
    if (draft.trim()) {
      await composer.click()
      await page.keyboard.press('ArrowDown')
      await expect.poll(selected).toBeNull()
    }
    // The box not focused: the arrows walk the list.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ArrowDown')
    await expect.poll(selected).toBe(order[0])
    await shot('down-1')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
    await expect.poll(selected).toBe(order[4])
    await shot('down-5')
    // Far down the list: the selected row is scrolled into view.
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown')
    const far = order[Math.min(24, order.length - 1)]
    await expect.poll(selected).toBe(far)
    await page.waitForTimeout(600)
    const inView = await list.locator(`.cr[data-chat="${far}"]`).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.top >= 0 && r.bottom <= window.innerHeight
    })
    expect(inView).toBe(true)
    await shot('down-25-scrolled')
    // Typing: plain ↑ stays the box's, ⌥↑ walks, Esc keeps the draft.
    await composer.click()
    if (!draft.trim()) await page.keyboard.type('draft for later')
    const typed = await composer.inputValue()
    await page.keyboard.press('ArrowUp')
    await expect.poll(selected).toBe(far)
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(selected).toBe(order[order.indexOf(far) - 1])
    await page.keyboard.press('Escape')
    await expect(composer).toHaveValue(typed)
    await shot('alt-up-over-draft')
    if (!draft.trim()) await composer.fill('')

    // Open a running agent with Return, Esc back: it keeps running.
    const run = running.find((id) => order.includes(id)) ?? order[0]
    const idx = order.indexOf(run)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Escape')
    for (let i = 0; i <= idx; i++) await page.keyboard.press('ArrowDown')
    await expect.poll(selected).toBe(run)
    await page.keyboard.press('Enter')
    const insp = page.getByTestId('conductor-inspector')
    await expect(insp).toHaveAttribute('data-chat', run, { timeout: 10_000 })
    await page.waitForTimeout(1500)
    await shot('opened-running-agent')
    const docked = page
      .locator('[data-testid=agent-docked-chat] textarea.easy-input:visible')
      .first()
    if (await docked.count()) await docked.click()
    await page.keyboard.press('Escape')
    await expect(insp).toHaveCount(0)
    await expect.poll(selected).toBe(run)
    const stillRunning = await page.evaluate(
      async ([ws, id]) => {
        const st = await window.cove.conductorGet(ws)
        return st?.sessions.find((s) => s.chatId === id)?.state ?? null
      },
      [info.ws, run]
    )
    console.log('KEYS state after Esc', stillRunning)
    expect(stillRunning).toBe('working')
    await shot('back-selection-kept')

    // ⌘⇧I: the newest question, when the real list has one.
    if (await list.getByTestId('conductor-card-ask').count()) {
      await menu('menu:question')
      await page.waitForTimeout(800)
      await shot('question')
      await page.keyboard.press('Tab')
    }

    // The next project's Conductor and back.
    await menu('menu:conductor-next')
    await page.waitForTimeout(2000)
    await shot('next-project-conductor')
    await menu('menu:conductor-prev')
    await page.waitForTimeout(1500)

    await menu('menu:toggle-agents')
    await page.waitForTimeout(800)
    await shot('agents-hidden')
    await menu('menu:toggle-agents')
    await page.waitForTimeout(800)

    await menu('menu:shortcuts')
    await expect(page.getByTestId('shortcut-sheet')).toBeVisible()
    await shot('cheat-sheet')
    await page.keyboard.press('Escape')
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
  }
})
