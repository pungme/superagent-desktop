import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * "Keep going until done" on a COPY of the user's real stores (COVE_PERF_DATA = a CLONE of the
 * data_copy folder: cove.db and transcripts.sqlite; the app runs on the clone and spawns only a
 * stand-in claude). Opt-in. KEEP_SHOTS=<folder> saves the pictures, KEEP_PROJECT picks the project.
 * Switches it on for one waiting and one done agent: the chip, the card menu and the opened
 * agent's header, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.KEEP_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.KEEP_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-real', model: 'claude-opus-5-5', tools: [] })
let buf = ''
let n = 0
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    buf = buf.slice(nl + 1)
    n++
    out({ type: 'assistant', message: { id: 'a' + n, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Step ' + n + ' is in. Next I will do step ' + (n + 1) + '.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
setTimeout(() => process.exit(0), 120_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and KEEP_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: keep going until done, the switch and the chip', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-keepreal-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_KEEP_SCALE: '0.05',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const get = (): Promise<{ ws: string; sessions: Record<string, any>[] }> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return { ws: w.id, sessions: st.sessions as Record<string, any>[] }
      }, PROJECT)
    mkdirSync(OUT!, { recursive: true })
    const info = await get()
    const live = info.sessions.filter((s) => s.status !== 'closed')
    console.log('AGENTS', info.sessions.length, 'live', live.length)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await expect(panel.locator('[data-testid=conductor-session]').first()).toBeVisible({
      timeout: 60_000
    })
    await page.waitForTimeout(1500)
    const shown = await panel
      .locator('[data-testid=conductor-session]')
      .evaluateAll((els) =>
        els.map((e) => [e.getAttribute('data-chat'), e.getAttribute('data-state')])
      )
    const pick = (state: string): Record<string, any> | undefined =>
      live.find(
        (s) => s.state === state && shown.some(([id, st]) => id === s.chatId && st === state)
      )
    const waitingAll = live.filter(
      (s) => s.state === 'waiting' && shown.some(([id, st]) => id === s.chatId && st === 'waiting')
    )
    let waiting = pick('waiting')!
    const done = pick('done')
    expect(waiting).toBeTruthy()
    console.log('WAITING', waiting.title, '| DONE', done?.title)
    const card = (id: string): ReturnType<typeof panel.locator> =>
      panel.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    const theme = async (dark: boolean): Promise<void> => {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(300)
    }

    // The menu, before the switch is on.
    await card(waiting.chatId).scrollIntoViewIfNeeded()
    await card(waiting.chatId).hover()
    await page.waitForTimeout(800)
    console.log('CLASS', await card(waiting.chatId).getAttribute('class'), await card(waiting.chatId).getByTestId('agent-state-menu').count())
    await card(waiting.chatId).getByTestId('agent-state-menu').first().click({ force: true })
    const item = page.getByTestId('agent-keep-until-done')
    await expect(item).toBeVisible()
    await expect(item).toHaveAttribute('aria-checked', 'false')
    for (const dark of [false, true]) {
      await theme(dark)
      await page.screenshot({ path: join(OUT!, `menu-off-${dark ? 'dark' : 'light'}.png`) })
    }
    await item.click()
    // A real agent that waits on the person is left alone (the right thing); switch several on and
    // use the one that really stopped early.
    await page.evaluate(
      ([ws, ids]) => Promise.all((ids as string[]).map((id) => window.cove.conductorSetKeepUntilDone(ws as string, id, true))),
      [info.ws, waitingAll.slice(0, 8).map((s) => s.chatId)] as [string, string[]]
    )
    if (done) {
      await card(done.chatId).scrollIntoViewIfNeeded()
      await page.evaluate(
        ([ws, id]) => window.cove.conductorSetKeepUntilDone(ws, id, true),
        [info.ws, done.chatId]
      )
    }
    await expect
      .poll(
        async () =>
          (await get()).sessions.filter((s) => (s.keepRunCount ?? 0) >= 3).length,
        { timeout: 120_000 }
      )
      .toBeGreaterThan(0)
    const states = (await get()).sessions.filter((s) => s.keepUntilDone)
    console.log('SWITCHED', states.map((s) => `${s.title}:${s.keepRunCount ?? 0}:${s.keepRunNote ?? ''}`))
    waiting = states.find((s) => (s.keepRunCount ?? 0) >= 3)!
    await card(waiting.chatId).scrollIntoViewIfNeeded()
    await card(waiting.chatId).hover()
    await expect(card(waiting.chatId).getByTestId('conductor-keeps-going')).toBeVisible()
    for (const dark of [false, true]) {
      await theme(dark)
      await page.locator('.sidebar').hover({ position: { x: 5, y: 5 } })
      await page.waitForTimeout(400)
      await card(waiting.chatId).screenshot({
        path: join(OUT!, `chip-waiting-${dark ? 'dark' : 'light'}.png`)
      })
      if (done) {
        await card(done.chatId).scrollIntoViewIfNeeded()
        await card(done.chatId).screenshot({
          path: join(OUT!, `chip-done-${dark ? 'dark' : 'light'}.png`)
        })
      }
      await panel.screenshot({ path: join(OUT!, `list-${dark ? 'dark' : 'light'}.png`) })
    }
    // The menu with the switch on.
    await card(waiting.chatId).scrollIntoViewIfNeeded()
    await card(waiting.chatId).hover()
    await page.waitForTimeout(800)
    await card(waiting.chatId).getByTestId('agent-state-menu').first().click({ force: true })
    await expect(page.getByTestId('agent-keep-until-done')).toHaveAttribute('aria-checked', 'true')
    for (const dark of [false, true]) {
      await theme(dark)
      await page.screenshot({ path: join(OUT!, `menu-on-${dark ? 'dark' : 'light'}.png`) })
    }
    await page.getByTestId('agent-state-pop').press('Escape')
    // The opened agent's header.
    await card(waiting.chatId).click({ position: { x: 60, y: 14 } })
    const head = page.getByTestId('conductor-inspector-keep')
    await expect(head).toHaveAttribute('aria-pressed', 'true')
    for (const dark of [false, true]) {
      await theme(dark)
      await page.screenshot({ path: join(OUT!, `header-${dark ? 'dark' : 'light'}.png`) })
    }
  } finally {
    await app.close()
  }
})
