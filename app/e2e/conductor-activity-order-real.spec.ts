import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Inside each section of the agents list the most recently active agent comes first
 * (`byActivity`), on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of
 * cove.db and transcripts.sqlite). Opt-in; ORDER_SHOTS=<folder> saves the list light and dark.
 * ORDER_BEFORE=1 (with COVE_APP_OUT for an old build): pictures and the order only, no checks.
 * Keep COVE_APP_OUT inside app/ (e.g. app/out-before) so the build finds node_modules.
 * The live part writes `chats.updatedAt` of the copy (sqlite3) to make an old agent active, and
 * checks the list holds still while the pointer is on it, then moves it to the top of its section.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ORDER_SHOTS
const BEFORE = !!process.env.ORDER_BEFORE
const PROJECT = process.env.ORDER_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ORDER_SHOTS')

/** quiet-launch.cjs copied beside the build's main/index.js; returns its path. */
function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

type Row = { chatId: string; state: string; ticket: number | null; at: number }

test('real data: latest activity first inside each section', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-order-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    // Through quiet-launch.cjs: no native dialog can reach the screen, even from an old build.
    // Placed next to the app's index.js so the app's own path and modules are as in a normal run.
    args: [quietEntry(APP_OUT)],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',

      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const tag = BEFORE ? 'before' : 'after'
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)
    const ws = await page.evaluate(async (name) => {
      const o = (await window.cove.conductorOverview()) as { workspaceId: string; name: string }[]
      return o.find((x) => x.name.toLowerCase().includes(name))?.workspaceId ?? ''
    }, PROJECT)
    expect(ws).not.toBe('')

    // The list as shown, with each agent's activity time from the same state the panel reads.
    const shown = async (): Promise<Row[]> => {
      const times = await page.evaluate(async (w) => {
        const st = await window.cove.conductorGet(w)
        return Object.fromEntries(
          (st?.sessions ?? []).map((s) => [
            s.chatId,
            {
              at: Math.max(s.updatedAt || 0, s.latestAt || 0, s.hand?.at || 0),
              ticket: s.ticket ?? null
            }
          ])
        )
      }, ws)
      const ids = await panel
        .locator('[data-testid=conductor-session]')
        .evaluateAll((els) =>
          els.map((e) => [e.getAttribute('data-chat') ?? '', e.getAttribute('data-state') ?? ''])
        )
      return ids.map(([chatId, state]) => ({ chatId, state, ...times[chatId] }))
    }
    const describe = (r: Row[]): string =>
      r
        .map((x) => `${x.state}:#${x.ticket}@${new Date(x.at).toISOString().slice(5, 16)}`)
        .join('\n')
    const sorted = (r: Row[]): void => {
      for (let i = 1; i < r.length; i++)
        if (r[i].state === r[i - 1].state)
          expect(r[i].at, `#${r[i].ticket} after #${r[i - 1].ticket}`).toBeLessThanOrEqual(
            r[i - 1].at
          )
    }
    const tree = panel.getByTestId('conductor-tree')
    const crop = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
        await panel.screenshot({ path: join(OUT!, `${name}-list-${dark ? 'dark' : 'light'}.png`) })
      }
    }

    const all = await shown()
    console.log(`ALL (${tag}) ${all.length} agents\n${describe(all)}`)
    writeFileSync(join(OUT!, `order-all-${tag}.txt`), describe(all))
    await crop(`order-all-${tag}`)
    // The Waiting tab (the screenshot's section) and Done; wide enough for the segments.
    const size = (w: number): Promise<void> =>
      app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), w)
    await size(1920)
    await page.waitForTimeout(600)
    for (const f of ['waiting', 'done', 'closed']) {
      await panel.getByTestId(`conductor-filter-${f}`).click()
      await page.waitForTimeout(700)
      const r = await shown()
      writeFileSync(join(OUT!, `order-${f}-${tag}.txt`), describe(r))
      if (!BEFORE) sorted(r)
      if (f === 'waiting') await crop(`order-waiting-${tag}`)
    }
    await panel.getByTestId('conductor-filter-active').click()
    await size(1440)
    await page.waitForTimeout(700)
    if (BEFORE) return
    sorted(all)

    // Live: the oldest Waiting agent becomes the most recent while the pointer is on the list.
    const waiting = (await shown()).filter((x) => x.state === 'waiting')
    test.skip(waiting.length < 2, 'needs two waiting agents')
    const last = waiting[waiting.length - 1]
    const order0 = (await shown()).map((x) => x.chatId)
    const box = (await tree.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 60)
    await expect(tree).toHaveAttribute('data-held', 'true')
    execFileSync('sqlite3', [
      join(DATA!, 'cove.db'),
      `UPDATE chats SET updatedAt = ${Date.now() + 60_000} WHERE id = '${last.chatId}'`
    ])
    // Pushed changes and the 30 s safety poll both reload; wait for the new times to arrive.
    await expect
      .poll(async () => (await shown()).find((x) => x.chatId === last.chatId)?.at, {
        timeout: 45_000
      })
      .toBeGreaterThan(Date.now())
    await page.waitForTimeout(1000)
    expect(
      (await shown()).map((x) => x.chatId),
      'held while the pointer is on the list'
    ).toEqual(order0)
    await crop('live-held')
    // Let go: it glides to the top of Waiting.
    await page.mouse.move(5, 5)
    await expect(tree).not.toHaveAttribute('data-held', 'true')
    await page.waitForTimeout(120)
    await page.screenshot({ path: join(OUT!, 'live-moving.png') })
    await page.waitForTimeout(600)
    const after = await shown()
    expect(after.filter((x) => x.state === 'waiting')[0].chatId).toBe(last.chatId)
    sorted(after)
    await crop('live-moved')

    // Keyboard: the selection stays on its agent while the order changes under it.
    const sel = (): Promise<string | null> =>
      panel.locator('.kb-sel').first().getAttribute('data-chat')
    for (let i = 0; i < 4; i++) await page.keyboard.press('Alt+ArrowDown')
    const picked = await sel()
    console.log('KB', picked)
    if (picked) {
      await expect(tree).toHaveAttribute('data-held', 'true')
      const target = after.filter((x) => x.state === 'waiting').at(-1)!
      execFileSync('sqlite3', [
        join(DATA!, 'cove.db'),
        `UPDATE chats SET updatedAt = ${Date.now() + 120_000} WHERE id = '${target.chatId}'`
      ])
      await expect
        .poll(
          async () =>
            (await shown()).filter((x) => x.state === 'waiting')[0]?.chatId === target.chatId,
          { timeout: 45_000 }
        )
        .toBe(true)
      expect(await sel()).toBe(picked)
      await crop('kb-kept')
    }
  } finally {
    await app.close()
  }
})
