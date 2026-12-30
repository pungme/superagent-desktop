import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { onAppsPage, openFromPage, rig } from './_user-apps'

/**
 * Apps as agents, in the hidden test copy with a stand-in agent: the first job, what the line above
 * an app says while it works, when it is done and when it waits, and working by itself.
 */
type Run = Awaited<ReturnType<ReturnType<typeof rig>['launch']>>
const told = (log: string): string[] =>
  readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text).filter(Boolean)
const ASK = 'Which week?\n```ask\n{"question":"Which week?","next":"I write it","multiple":false,"options":[{"label":"This one"},{"label":"Last one"}]}\n```'
const MAP = JSON.stringify([
  ['Which one do you mean', '', ASK],
  ['works by itself now', '', 'The report for this week is ready.'],
  ['What happened', '', 'I kept 3 lines.']
])
const strip = (page: Run['page']): ReturnType<Run['page']['locator']> => page.getByTestId('app-agent').filter({ visible: true })
const box = (page: Run['page']): ReturnType<Run['page']['locator']> => page.locator('.uapp-desk textarea.easy-input:visible')
const weekly = (page: Run['page']): Promise<string> =>
  page.evaluate(async () => (await window.cove.userApps.list()).find((a) => a.catalogId === 'weekly-report')!.id)

test('the first job, and what the agent is at', async () => {
  test.setTimeout(120_000)
  const r = rig()
  const { app, page } = await r.launch({ FAKE_MS: '2500', FAKE_MAP: MAP })
  try {
    await page.getByTestId('sidebar-apps').click()
    const card = page.locator('[data-app="weekly-report"]')
    await expect(card).toContainText('Writes your weekly report')
    // One press: added, open, and the first job in the message box. Nothing is sent.
    await card.getByRole('button', { name: 'Tell it what happened' }).click()
    await expect(box(page)).toHaveValue(/^Note what happened this week:/, { timeout: 30_000 })
    await expect(box(page)).toBeFocused()
    await expect(strip(page)).toHaveAttribute('data-state', 'ready')
    expect(told(r.log)).toEqual([])
    // Words the person has written are never replaced by a button's.
    await box(page).fill('What happened: checkout is live')
    await strip(page).getByRole('button', { name: 'Tell it what happened' }).click()
    await page.waitForTimeout(500)
    await expect(box(page)).toHaveValue('What happened: checkout is live')

    await page.locator('.uapp-desk button.easy-send:visible').click()
    await expect(strip(page)).toHaveAttribute('data-state', 'now')
    await expect(strip(page).locator('.uapp-job')).toBeDisabled()
    await expect(strip(page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
    await expect(strip(page)).toContainText('I kept 3 lines.')
    await expect(strip(page)).toContainText('just now')
    // The next job, one press away; folded away, the chat comes back for it.
    await page.getByRole('button', { name: 'Hide the chat' }).click()
    await strip(page).getByRole('button', { name: 'Write this week’s report' }).click()
    await expect(box(page)).toHaveValue('Write my report for this week')

    // It asks something: that is said above the app, on the Apps page, and answered in its chat.
    await box(page).fill('Which one do you mean')
    await page.locator('.uapp-desk button.easy-send:visible').click()
    await expect(strip(page)).toHaveAttribute('data-state', 'needs', { timeout: 20_000 })
    await expect(strip(page).getByRole('button', { name: 'Answer it' })).toBeVisible()
    const id = await weekly(page)
    await expect(await onAppsPage(page, id)).toContainText('Needs you')
  } finally {
    await app.close()
  }
})

test('by itself: off until switched on, in its own chat, one press to stop', async () => {
  test.setTimeout(240_000)
  const r = rig()
  const env = { FAKE_MS: '1500', FAKE_MAP: MAP }
  let { app, page } = await r.launch(env)
  try {
    await page.evaluate(() => window.cove.userApps.addOurs('weekly-report'))
    await expect(strip(page)).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate(() => window.cove.routinesList())).toEqual([])
    await strip(page).getByRole('button', { name: 'Let it work by itself…' }).click()
    const sheet = page.getByTestId('own-time-sheet')
    await expect(sheet).toContainText('It works while Superagent is open')
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    expect(await page.evaluate(() => window.cove.routinesList())).toEqual([])
    await strip(page).getByRole('button', { name: 'Let it work by itself…' }).click()
    await sheet.getByLabel('Day').selectOption('thu')
    await sheet.getByLabel('Time').selectOption('16:30')
    await sheet.getByRole('button', { name: 'Switch it on' }).click()
    await expect(strip(page)).toContainText('Thursdays at')
    const [routine] = await page.evaluate(() => window.cove.routinesList())
    const next = new Date(routine.nextRunAt)
    expect([next.getDay(), next.getHours(), next.getMinutes()]).toEqual([4, 16, 30])

    // Run from the Routines list: in the app's chat, marked as Superagent's, answered above the app.
    await page.evaluate((id) => window.cove.routinesRunNow(id), routine.id)
    await expect(strip(page)).toContainText('The report for this week is ready.', { timeout: 30_000 })
    expect(told(r.log).filter((t) => t.includes('works by itself now'))).toHaveLength(1)
    await expect(page.locator('.uapp-desk')).toContainText('By itself: the job for')
    await expect.poll(async () => (await page.evaluate(() => window.cove.routinesList()))[0].lastRunStatus).toBe('ok')

    // Its hour passes while Superagent is closed: it is done once after the next start.
    await app.close()
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), `update routines set nextRunAt=${Date.now() - 3 * 864e5}`])
    ;({ app, page } = await r.launch(env))
    await expect.poll(() => told(r.log).filter((t) => t.includes('works by itself now')).length, { timeout: 100_000 }).toBe(2)
    await expect.poll(async () => (await page.evaluate(() => window.cove.routinesList()))[0].lastRunStatus, { timeout: 20_000 }).toBe('ok')
    expect((await page.evaluate(() => window.cove.routinesList()))[0].nextRunAt).toBeGreaterThan(Date.now())

    const id = await weekly(page)
    await expect(await onAppsPage(page, id)).toContainText('Thursdays at')
    await openFromPage(page, id)
    await strip(page).getByRole('button', { name: 'Stop working by itself' }).click()
    await expect(strip(page)).toContainText('Let it work by itself…')
    expect((await page.evaluate(() => window.cove.routinesList()))[0].enabled).toBe(0)
    // On again, then taken off the list: it must not go on out of sight.
    await page.evaluate((id) => window.cove.userApps.ownTime(id, 'fri 15:00'), id)
    await (await onAppsPage(page, id)).getByRole('button', { name: 'Remove Weekly report' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.cove.routinesList()))[0].enabled).toBe(0)
  } finally {
    await app.close()
  }
})
