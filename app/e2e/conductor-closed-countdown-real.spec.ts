import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "In closed maybe we show auto delete in x days" on a COPY of the person's real stores
 * (COVE_PERF_DATA = a CLONE of the data_copy folder; the setting is switched in it). Opt-in:
 *
 *   COVE_PERF_DATA=<clone> COUNTDOWN_SHOTS=<dir> [COUNTDOWN_PROJECT=wepush] [COUNTDOWN_TAG=after]
 *     [COVE_APP_OUT=<build inside app/>]  npx playwright test e2e/conductor-closed-countdown-real.spec.ts
 *
 * The Closed filter of the project's agents list, light and dark, with "delete closed agents after"
 * on (30 days) and Off. After the change: the line on top of Closed says the rule, each closed card
 * says when it goes ("deletes in 5 days") or why it is kept ("kept: unmerged work"), and with the
 * setting Off no card has a countdown. Launched through quiet-launch.cjs. To see today / tomorrow /
 * overdue on real agents, move a few closes back in the clone first (sqlite3 on the CLONE only).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.COUNTDOWN_SHOTS
const TAG = process.env.COUNTDOWN_TAG ?? 'after'
const PROJECT = process.env.COUNTDOWN_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 120_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and COUNTDOWN_SHOTS')

test('real data: closed agents say when they are deleted', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-countdown-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const wsId = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      return tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!.id
    }, PROJECT)
    await page.evaluate((w) => {
      localStorage.setItem(`cove.conductor.filter:${w}`, 'closed')
      window.dispatchEvent(new Event('cove:agent-filter'))
    }, wsId)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(700)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    const cards = (): Promise<{ title: string; meta: string; seen: boolean }[]> =>
      panel.locator('[data-testid=conductor-session][data-status=closed]').evaluateAll((els) =>
        els.map((e) => ({
          title: e.querySelector('.cr-title')?.textContent ?? '',
          meta: e.querySelector('.cr-gone')?.textContent ?? '',
          // Really on screen: its row is unfolded and it has size (a folded row 2 hid every word
          // on 2026-12-04 while the DOM still held it).
          seen: (() => {
            const g = e.querySelector('.cr-gone') as HTMLElement | null
            if (!g) return false
            const rest = g.closest('.cr-rest') as HTMLElement | null
            const r = g.getBoundingClientRect()
            const c = e.getBoundingClientRect()
            return (
              r.height > 8 &&
              r.width > 20 &&
              r.bottom <= c.bottom + 1 &&
              Number(getComputedStyle(rest ?? g).opacity) > 0.9
            )
          })()
        }))
      )

    const setDays = async (d: number): Promise<void> => {
      await page.evaluate((n) => window.cove.conductorCleanupSetDays(n), d)
      await page.waitForTimeout(1500)
    }

    await setDays(30)
    const dump = await page.evaluate(async (w) => {
      const st = (await window.cove.conductorGet(w))!
      return {
        days: st.cleanupDays,
        asks: st.cleanupAsks,
        rows: st.sessions
          .filter((x) => x.status === 'closed')
          .map(
            (x) =>
              `${x.ticket} deletesAt=${x.deletesAt ? new Date(x.deletesAt).toISOString() : '-'} kept=${x.keptReason ?? '-'}`
          )
      }
    }, wsId)
    console.log(`${TAG} STATE days=${dump.days} asks=${dump.asks}\n  ${dump.rows.join('\n  ')}`)
    // COUNTDOWN_DUMP=<file>: the project's agents as the phone gets them ({"w-site": [...]}), for the
    // iOS harness (CONDUCTOR_STATES, with CONDUCTOR_CLEANUP_DAYS / CONDUCTOR_CLEANUP_ASKS).
    if (process.env.COUNTDOWN_DUMP) {
      const sessions = await page.evaluate(
        async (w) => (await window.cove.conductorGet(w))!.sessions,
        wsId
      )
      writeFileSync(process.env.COUNTDOWN_DUMP, JSON.stringify({ 'w-site': sessions }))
    }
    const on = await cards()
    console.log(`${TAG} ON (${on.length} closed)`)
    for (const c of on) console.log(`${TAG}   ${c.title.slice(0, 40).padEnd(40)} | ${c.meta}`)
    await shoot('closed-on')

    if (TAG === 'after') {
      expect(on.length).toBeGreaterThanOrEqual(15)
      await expect(panel.getByTestId('closed-rule')).toContainText(
        'Closed agents are deleted after 30 days'
      )
      // Every closed card says either when it goes or why it stays, never both, and it is visible.
      for (const c of on) {
        expect(c.meta, `${c.title} has no word`).not.toBe('')
        expect(c.seen, `${c.title}: "${c.meta}" is not visible`).toBe(true)
        // 2026-12-09: a closed card reads only its countdown, never a "kept" word of any kind.
        expect(c.meta, `${c.title}: ${c.meta}`).toMatch(/^(deletes |waits for your OK)/)
        expect(c.meta, c.title).not.toMatch(/kept/i)
      }
      // The same words the main process computes from its own rule.
      const state = await page.evaluate((w) => window.cove.conductorGet(w), wsId)
      expect(state!.cleanupDays).toBe(30)
    }

    await setDays(7)
    const week = await cards()
    console.log(`${TAG} 7 DAYS`)
    for (const c of week) console.log(`${TAG}   ${c.title.slice(0, 40).padEnd(40)} | ${c.meta}`)
    await shoot('closed-7days')

    await setDays(0)
    const off = await cards()
    console.log(`${TAG} OFF`)
    for (const c of off) console.log(`${TAG}   ${c.title.slice(0, 40).padEnd(40)} | ${c.meta}`)
    await shoot('closed-off')
    if (TAG === 'after') {
      await expect(panel.getByTestId('closed-rule')).toContainText('Kept until you delete them')
      for (const c of off) expect(c.meta, c.title).toBe('')
      // The link opens the setting.
      await setDays(30)
      await panel.getByTestId('closed-rule-setting').click()
      await expect(page.getByText('Clean up closed agents after')).toBeInViewport({
        timeout: 10_000
      })
      await page.waitForTimeout(1200)
      await expect(page.getByText('Clean up closed agents after')).toBeInViewport()
      await shoot('setting')
    }
  } finally {
    await app.close()
  }
})
