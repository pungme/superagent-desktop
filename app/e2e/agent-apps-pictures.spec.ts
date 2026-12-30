import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { inApp, rig, shoot } from './_user-apps'

/**
 * Pictures of the Apps page and of apps at work, with made-up entries and a stand-in agent.
 *   AGENT_SHOTS=<folder> [COVE_APP_OUT=<another build>] npx playwright test e2e/agent-apps-pictures.spec.ts
 */
const SHOTS = process.env.AGENT_SHOTS
test.skip(!SHOTS, 'set AGENT_SHOTS')
/** A build from before the agents has none of their strip. */
const NEW = !process.env.COVE_APP_OUT
const JOBS = [
  ['follow-ups', 'Draft the next message for Hanna Lindqvist'],
  ['weekly-report', 'Write my report for this week'],
  ...(process.env.COVE_APP_OUT ? [] : [['release-notes', 'Write the notes for what changed since the last release']])
]

for (const theme of ['light', 'dark'] as const)
  test(`pictures, ${theme}`, async () => {
    test.setTimeout(240_000)
    mkdirSync(SHOTS!, { recursive: true })
    const r = rig()
    const { app, page } = await r.launch({
      FAKE_MS: '3000',
      FAKE_MAP: JSON.stringify([
        [JOBS[0][1], '', 'Drafted a reminder to Hanna. It asks about part one and offers the second week of January.'],
        [JOBS[1][1], '', 'This week’s report is on the front page: 3 done, 2 stuck, 2 next.'],
        ['since the last release', '', 'The notes for 2.4.0 are in: 2 new, 2 better, 2 fixed. I left out 14 commits nobody will notice.']
      ])
    })
    const at = (n: string): string => join(SHOTS!, `${n}-${theme}.png`)
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.reload()
      await page.waitForSelector('.sidebar')
      // A page capture has no vibrancy behind the sidebar.
      await page.addStyleTag({
        content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}`
      })
      await page.getByTestId('sidebar-apps').click()
      await expect(page.getByTestId('apps-page')).toBeVisible()
      await page.waitForTimeout(700)
      await shoot(app, page, null, at('1-page-new'))
      // The whole page in one picture: as tall as what is in it.
      const tall = await page.locator('.appsp-scroll').evaluate((e) => e.scrollHeight - e.clientHeight)
      if (tall > 0) {
        const was = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
        await page.setViewportSize({ width: was.width, height: was.height + tall })
        await page.waitForTimeout(700)
        await page.screenshot({ path: at('0-whole-page') })
        await page.setViewportSize(was)
        await page.waitForTimeout(400)
      }
      await page.locator('[data-app="weekly-report"] .appsp-open').click()
      await page.waitForTimeout(700)
      await shoot(app, page, null, at('2-about-weekly-report'))
      await page.getByTestId('make-own').click()
      await page.waitForTimeout(500)
      await shoot(app, page, null, at('3-create'))
      await page.getByRole('button', { name: 'Cancel' }).click()

      for (const [c, job] of JOBS) {
        const { id } = (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!
        await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 20_000 }).toBe('complete')
        await page.waitForTimeout(900)
        await shoot(app, page, id, at(`4-${c}-first`))
        const entries = JSON.stringify((DATA as Record<string, object>)[c])
        await inApp(app, id, `(()=>{for(const [k,v] of Object.entries(${entries}))superagent.data.set(k,v)})()`)
        await page.waitForTimeout(900)
        await page.evaluate((id) => window.cove.userApps.reload(id), id)
        // A quiet window is never in front, and an app draws anew when its window is.
        await page.waitForTimeout(300)
        await app.evaluate(({ app, BrowserWindow }) => void app.emit('browser-window-focus', {}, BrowserWindow.getAllWindows()[0]))
        await page.waitForTimeout(1200)
        await page.locator('.uapp-desk textarea.easy-input:visible').fill(job)
        await page.locator('.uapp-desk button.easy-send:visible').click()
        // The new build says what goes on above the app.
        const strip = page.getByTestId('app-agent').filter({ visible: true })
        if (NEW) {
          await expect(strip).toHaveAttribute('data-state', 'now')
          await page.waitForTimeout(300)
          await shoot(app, page, id, at(`5-${c}-at-work`))
        }
        await page.waitForTimeout(3500)
        await shoot(app, page, id, at(`5-${c}-after-a-job`))
        if (NEW) {
          await expect(strip).toHaveAttribute('data-state', 'last')
          await strip.getByRole('button', { name: 'Let it work by itself…' }).click()
          await page.waitForTimeout(500)
          await shoot(app, page, id, at(`7-${c}-by-itself`))
          await page.getByRole('button', { name: 'Switch it on' }).click()
          await expect(strip).toContainText('By itself')
          await page.waitForTimeout(600)
          await shoot(app, page, id, at(`8-${c}-switched-on`))
        }
      }
      await page.getByTestId('sidebar-apps').click()
      await page.waitForTimeout(600)
      await shoot(app, page, null, at('6-page-in-use'))
    } finally {
      await app.close()
    }
  })

for (const theme of ['light', 'dark'] as const)
  test(`pictures: small windows, a question, an app somebody made, ${theme}`, async () => {
    test.skip(!NEW, 'the strip is new')
    test.setTimeout(120_000)
    const r = rig()
    writeFileSync(
      join(r.pages, 'one.html'),
      '<!doctype html><title>Freezer</title><style>:root{color-scheme:light dark}body{font:17px system-ui;margin:48px}</style><h1>Freezer</h1><p>Nothing in it yet.</p>'
    )
    const { app, page } = await r.launch({
      FAKE_MAP: JSON.stringify([
        ['Which week', '', 'Which week?\n```ask\n{"question":"Which week?","next":"I write it","multiple":false,"options":[{"label":"This one"},{"label":"Last one"}]}\n```']
      ])
    })
    const at = (n: string): string => join(SHOTS!, `${n}-${theme}.png`)
    const strip = page.getByTestId('app-agent').filter({ visible: true })
    const wide = (w: number): Promise<void> =>
      app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 800), w)
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
      const { id } = (await page.evaluate(() => window.cove.userApps.addOurs('weekly-report')))!
      await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 20_000 }).toBe('complete')
      await page.locator('.uapp-desk textarea.easy-input:visible').fill('Which week')
      await page.locator('.uapp-desk button.easy-send:visible').click()
      await expect(strip).toHaveAttribute('data-state', 'needs', { timeout: 20_000 })
      await page.waitForTimeout(600)
      await shoot(app, page, id, at('9-needs-you'))
      for (const w of [1000, 800]) {
        await wide(w)
        await page.waitForTimeout(900)
        await shoot(app, page, id, at(`9-needs-you-${w}`))
        // Nothing of the strip is cut off or pushed out.
        expect(await strip.evaluate((e) => e.scrollWidth - e.clientWidth), `strip at ${w}`).toBeLessThanOrEqual(0)
      }
      await wide(1440)
      const made = (await page.evaluate(() => window.cove.userApps.make('A freezer list page:one')))!
      await expect(strip).toHaveAttribute('data-state', 'last', { timeout: 30_000 })
      await page.waitForTimeout(900)
      await shoot(app, page, made.id, at('9-made-app'))
    } finally {
      await app.close()
    }
  })
