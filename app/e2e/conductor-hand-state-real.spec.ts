import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Hand-set agent states on a COPY of the user's real stores (COVE_PERF_DATA = a folder with copies
 * of cove.db and transcripts.sqlite; the app runs on the copy and spawns nothing real). Opt-in.
 * HAND_SHOTS=<folder> saves the pictures. HAND_BEFORE=1 + COVE_APP_OUT=<an old build's out/> takes
 * the same crops of a build without the feature (no checks). HAND_PROJECT picks the project.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HAND_SHOTS
const BEFORE = !!process.env.HAND_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.HAND_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 90_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and HAND_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: set an agent state by hand, it sticks until a new turn', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-hand-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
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
    })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const get = (): Promise<{ ws: string; sessions: Record<string, any>[] }> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return { ws: w.id, sessions: st.sessions as Record<string, any>[] }
      }, PROJECT)
    const info = await get()
    const live = info.sessions.filter((s) => s.status !== 'closed')
    console.log('AGENTS', info.sessions.length, 'live', live.length)
    mkdirSync(OUT!, { recursive: true })

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    // Its own segment (a dropdown when the column is narrow, segments when it fits).
    const filterTo = async (f: string): Promise<void> => {
      const box = panel.getByTestId('conductor-filters')
      if ((await box.getAttribute('data-mode')) === 'menu')
        await box.getByLabel('Show agents').selectOption(f)
      else await panel.getByTestId(`conductor-filter-${f}`).click()
      await page.waitForTimeout(400)
    }
    await filterTo('active')
    // The first click can land while the sidebar is still ordering its rows: click again if empty.
    if (
      !(await panel
        .locator('[data-testid=conductor-session]')
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await page.waitForTimeout(8000)
      await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    }
    await expect(panel.locator('[data-testid=conductor-session]').first()).toBeVisible({
      timeout: 60_000
    })
    await page.waitForTimeout(1500)
    const theme = async (dark: boolean): Promise<void> => {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(300)
    }
    const card = (id: string): ReturnType<typeof panel.locator> =>
      panel.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    const shoot = async (name: string, id?: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        const path = join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`)
        if (id) {
          await card(id).scrollIntoViewIfNeeded()
          await card(id).screenshot({ path })
        } else await panel.screenshot({ path })
      }
    }

    // Two agents: one Waiting (becomes Later), one Done (becomes Not finished).
    // Picked from what the list really shows (a card the panel does not draw cannot be used).
    const shown = await panel
      .locator('[data-testid=conductor-session]')
      .evaluateAll((els) =>
        els.map((e) => [e.getAttribute('data-chat'), e.getAttribute('data-state')])
      )
    const pickOf = (state: string): Record<string, any> | undefined =>
      live.find(
        (s) => s.state === state && shown.some(([id, st]) => id === s.chatId && st === state)
      )
    const waiting = pickOf('waiting')!
    const done = pickOf('done')
    expect(waiting).toBeTruthy()
    console.log('WAITING', waiting.title, '| DONE', done?.title)
    await shoot('list-before-marks')
    await shoot('card-waiting-before', waiting.chatId)
    if (done) await shoot('card-done-before', done.chatId)
    if (BEFORE) return

    // The ⋯ menu, from the keyboard: focus it, Down opens, Down moves, Esc closes and gives the focus back.
    const menuBtn = card(waiting.chatId).getByTestId('agent-state-menu')
    await card(waiting.chatId).scrollIntoViewIfNeeded()
    await menuBtn.focus()
    await expect(menuBtn).toBeFocused()
    await page.keyboard.press('ArrowDown')
    const pop = page.getByTestId('agent-state-pop')
    await expect(pop).toBeVisible()
    await expect(page.getByTestId('agent-state-idle')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('agent-state-later')).toBeFocused()
    // The list is drawn in a portal, so take the picture of the page around the card.
    const box = (await card(waiting.chatId).boundingBox())!
    for (const dark of [false, true]) {
      await theme(dark)
      await page.screenshot({
        path: join(OUT!, `menu-open-${dark ? 'dark' : 'light'}.png`),
        clip: { x: box.x - 20, y: box.y - 10, width: box.width + 40, height: box.height + 150 }
      })
    }
    await page.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)
    await expect(menuBtn).toBeFocused()

    // Later, with a note, from the keyboard.
    await page.keyboard.press('ArrowDown')
    await page.getByTestId('agent-state-later').focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('agent-state-note').fill('still need the iPad check')
    await page.keyboard.press('Enter')
    await expect(pop).toHaveCount(0)
    await expect(card(waiting.chatId)).toHaveAttribute('data-state', 'later', { timeout: 10_000 })
    await expect(card(waiting.chatId).getByTestId('conductor-hand-note')).toHaveText(
      'still need the iPad check'
    )
    await shoot('card-later', waiting.chatId)

    // Sticky: a later read (the periodic refresh) does not flip it back.
    await page.waitForTimeout(6000)
    const again = (await get()).sessions.find((s) => s.chatId === waiting.chatId)!
    expect(again.state).toBe('later')
    expect(again.hand).toMatchObject({
      state: 'later',
      by: 'person',
      note: 'still need the iPad check'
    })
    expect(again.hand.at).toBeGreaterThan(Date.now() - 120_000)
    await expect(card(waiting.chatId)).toHaveAttribute('data-state', 'later')

    // Order: Needs you, Working, Later, Waiting, Done.
    const order = await panel
      .locator('[data-testid=conductor-session]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))
    console.log('ORDER', JSON.stringify(order))
    const rank: Record<string, number> = {
      'needs-you': 0,
      working: 1,
      later: 2,
      waiting: 3,
      idle: 3,
      done: 4
    }
    const ranks = order.map((o) => rank[o!] ?? 9)
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks)

    await filterTo('later')
    await expect(panel.locator('[data-testid=conductor-session]')).toHaveCount(1)
    await shoot('filter-later')
    await filterTo('active')

    // A finished agent is set to Not finished with a note, then back to Finished.
    if (done) {
      await card(done.chatId).hover()
      await card(done.chatId).getByTestId('agent-state-menu').click()
      await page.getByTestId('agent-state-idle').click()
      await page.getByTestId('agent-state-note').fill('CI went red after this')
      await page.getByTestId('agent-state-save').click()
      await expect(card(done.chatId)).toHaveAttribute('data-state', 'waiting', { timeout: 10_000 })
      await shoot('card-not-finished', done.chatId)
      await card(done.chatId).hover()
      await card(done.chatId).getByTestId('agent-state-menu').click()
      await page.getByTestId('agent-state-done').click()
      await expect(card(done.chatId)).toHaveAttribute('data-state', 'done', { timeout: 10_000 })
    }

    // The sidebar counts it.
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first()
    console.log('SIDEBAR', await row.getAttribute('title'))
    await row.screenshot({ path: join(OUT!, 'sidebar-row.png') })
    await shoot('list-after-marks')

    // A new turn clears it: the agent is sent a message, and the mark, note and time are gone.
    await page.evaluate((id) => window.cove.conductorSend(id, 'status?'), waiting.chatId)
    await page.waitForTimeout(2500)
    const after = (await get()).sessions.find((s) => s.chatId === waiting.chatId)!
    console.log('AFTER NEW TURN', after.state, JSON.stringify(after.hand ?? null))
    expect(after.hand).toBeUndefined()
    expect(after.state).not.toBe('later')
    await shoot('list-after-new-turn')

    // Reopen from the menu of a closed agent (and nothing else is offered there).
    const closed = info.sessions.find((s) => s.status === 'closed')
    if (closed) {
      await filterTo('closed')
      await card(closed.chatId).hover()
      await card(closed.chatId).getByTestId('agent-state-menu').click()
      await expect(page.getByTestId('agent-state-reopen')).toBeVisible()
      await expect(page.getByTestId('agent-state-later')).toHaveCount(0)
      await shoot('menu-closed', closed.chatId)
      await page.keyboard.press('Escape')
    }
  } finally {
    await app.close()
  }
})
