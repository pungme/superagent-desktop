import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Strict Done (rules v6) on a COPY of the user's real stores: the agents column of a Conductor
 * (DONE_PROJECT, default superagent) under All and under the Done filter, light and dark, with one
 * agent running. Opt-in:
 *
 *   COVE_PERF_DATA=<copy> DONE_SHOTS=<dir> [DONE_TAG=after] npx playwright test e2e/conductor-done-strict-real.spec.ts
 *   DONE_TAG=before COVE_APP_OUT=<an old build's out/> … for the pictures before the fix.
 *
 * The app runs on the copy (it re-judges and saves states there) and spawns nothing real.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DONE_SHOTS
const TAG = process.env.DONE_TAG ?? 'after'
const PROJECT = process.env.DONE_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 120_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and DONE_SHOTS')

test('real data: Done only when the agent said DONE and left nothing open', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-done-fake-'))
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
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const read = () =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        const ov = (await window.cove.conductorOverview()).find((o) => o.workspaceId === w.id)!
        return {
          overview: ov,
          sessions: st.sessions
            .filter((s) => s.status !== 'closed')
            .map((s) => ({
              id: s.chatId,
              ticket: s.ticket,
              title: s.title,
              state: s.state,
              why: s.stateWhy ?? ''
            }))
        }
      }, PROJECT)
    let info = await read()
    // One agent running beside the rest: a Waiting one gets a message (in the copy only).
    const run = info.sessions.find((s) => s.state === 'waiting')
    if (run) {
      await page.evaluate((id) => window.cove.conductorSend(id, 'status?'), run.id)
      await page.waitForTimeout(2000)
      info = await read()
    }
    for (const s of info.sessions)
      console.log(
        `${TAG} STATE ${String(s.state).padEnd(9)} #${s.ticket} ${s.title.slice(0, 44).padEnd(44)} ${s.why}`
      )
    console.log(`${TAG} OVERVIEW`, JSON.stringify(info.overview))
    // Counts are the list's states, whatever the build.
    const n = (k: string): number => info.sessions.filter((s) => s.state === k).length
    expect(info.overview.done ?? 0).toBe(n('done'))
    expect(info.overview.waiting ?? 0).toBe(n('waiting'))
    expect(info.overview.needsYou).toBe(n('needs-you'))
    if (TAG === 'after') {
      expect(n('working')).toBeGreaterThanOrEqual(run ? 1 : 0)
      for (const s of info.sessions) if (s.state === 'waiting') expect(s.why, s.title).not.toBe('')
    }

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)

    mkdirSync(OUT!, { recursive: true })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    await shoot('all')
    // The Done group at the end of the list.
    const cards = panel.locator('[data-testid=conductor-session]')
    if (await cards.count()) {
      await cards.last().scrollIntoViewIfNeeded()
      await shoot('all-end')
    }
    // The Done filter: exactly the agents counted Done.
    const seg = panel.getByTestId('conductor-filter-done')
    if (await seg.count()) {
      await seg.click()
      await page.waitForTimeout(600)
      await expect(panel.locator('[data-testid=conductor-session]')).toHaveCount(n('done'))
      await shoot('done-filter')
    }
    const row = rows.filter({ hasText: PROJECT }).first()
    console.log(`${TAG} SIDEBAR`, await row.getByTestId('sidebar-conductor-count').textContent())
    await row.screenshot({ path: join(OUT!, `${TAG}-sidebar-row.png`) })

    // Auto-close (after only, COVE_E2E_AUTOCLOSE_GRACE=0): open a Done agent (the person saw its
    // report), it closes with one quiet line in Main's chat; a follow-up brings it back.
    if (TAG === 'after' && process.env.COVE_E2E_AUTOCLOSE_GRACE) {
      const all = panel.getByTestId('conductor-filter-active')
      if (await all.count()) await all.click()
      const done = info.sessions.find((s) => s.state === 'done')
      expect(done, 'a Done agent to open').toBeTruthy()
      // The slim row's chevron sits over its open button: a DOM click, as the row's own handler.
      await panel
        .locator(`.cr[data-chat="${done!.id}"] .cr-open`)
        .evaluate((b) => (b as HTMLButtonElement).click())
      await expect(
        page.locator(`[data-testid=conductor-inspector][data-chat="${done!.id}"]`)
      ).toBeVisible()
      await page.waitForTimeout(1500)
      const closedNow = async (): Promise<boolean> =>
        page.evaluate(
          async ([name, id]) => {
            const tree = await window.cove.storeTree()
            const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
            const st = (await window.cove.conductorGet(w.id))!
            return st.sessions.find((s) => s.chatId === id)?.status === 'closed'
          },
          [PROJECT, done!.id] as const
        )
      await expect.poll(closedNow, { timeout: 60_000, intervals: [2000] }).toBe(true)
      console.log(`${TAG} AUTOCLOSED #${done!.ticket} ${done!.title}`)
      // Back to the Conductor: the quiet line in Main's chat.
      await page.getByRole('button', { name: 'Back to all agents' }).click()
      await expect(
        page.getByText(new RegExp(`Closed #${done!.ticket} .*A follow-up reopens it`)).first()
      ).toBeVisible({
        timeout: 15_000
      })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(400)
        await page.screenshot({
          path: join(OUT!, `${TAG}-autoclosed-${dark ? 'dark' : 'light'}.png`)
        })
      }
      // A follow-up reopens it.
      await page.evaluate(
        (id) => window.cove.conductorSend(id, 'One more thing: check the footer too.'),
        done!.id
      )
      await expect.poll(async () => !(await closedNow()), { timeout: 20_000 }).toBe(true)
      console.log(`${TAG} REOPENED #${done!.ticket}`)
    }
  } finally {
    await app.close()
  }
})
