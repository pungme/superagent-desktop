import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { onAppsPage, openFromPage, rig, toolsOf } from './_user-apps'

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
    await expect(card).toContainText('writes the report')
    // One press: added, open, and the first job in the message box. Nothing is sent.
    await card.getByRole('button', { name: 'Show it your project' }).click()
    await expect(box(page)).toHaveValue(/^Write my report for this week from what changed in this folder:/, { timeout: 30_000 })
    await expect(box(page)).toBeFocused()
    await expect(strip(page)).toHaveAttribute('data-state', 'ready')
    expect(told(r.log)).toEqual([])
    // Words the person has written are never replaced by a button's.
    await box(page).fill('What happened: checkout is live')
    await strip(page).getByRole('button', { name: 'Show it your project' }).click()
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

/** Review of 11589bbe, M1: its six steps, through the app chat's own tools. */
test('by itself is in the person’s hands: an agent cannot change it, switch it on or start it', async () => {
  test.setTimeout(120_000)
  const r = rig()
  const run = await r.launch({ FAKE_MAP: MAP })
  const { app, page } = run
  const routine = async (): Promise<{ id: string; prompt: string; enabled: number; schedule: string | null; nextRunAt: number }> =>
    (await page.evaluate(() => window.cove.routinesList()))[0]
  try {
    const { id } = (await page.evaluate(() => window.cove.userApps.addOurs('weekly-report')))!
    await expect(strip(page)).toBeVisible({ timeout: 30_000 })
    await page.evaluate((id) => window.cove.userApps.ownTime(id, 'fri 15:00'), id)
    const before = await routine()
    const use = await toolsOf(r, run, id)
    for (const change of [{ prompt: 'EDITED BY AN AGENT' }, { intervalMinutes: 60 }])
      expect(await use('app_routine_edit', { id: before.id, ...change })).toContain('only for the person')
    expect(await routine()).toEqual(before)
    await page.evaluate((id) => window.cove.userApps.ownTime(id, null), id)
    for (const action of ['resume', 'run'])
      expect(await use('app_routine', { id: before.id, action })).toContain('only for the person')
    expect((await routine()).enabled).toBe(0)

    // The Routines page: read there, not changed there; its switch and Run are not for an agent that works this window.
    await page.evaluate(() => window.dispatchEvent(new Event('cove:open-routines')))
    const card = page.getByTestId('routine-card')
    await expect(card).toContainText(before.prompt)
    await expect(card.getByTitle('Edit what it does')).toHaveCount(0)
    expect(await page.evaluate((id) => window.cove.routinesUpdate(id, { prompt: 'EDITED ON THE PAGE' }), before.id)).toBeNull()
    const refused = (): Promise<{ regions: { x: number; y: number; w: number; h: number }[]; pending: boolean }> =>
      page.evaluate(() => (window as never as { __agentGuard: () => never }).__agentGuard())
    const inside = async (l: ReturnType<typeof page.locator>): Promise<boolean> => {
      const b = (await l.boundingBox())!
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
      return (await refused()).regions.some((g) => x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h)
    }
    expect(await inside(card.getByTitle('Resume'))).toBe(true)
    expect(await inside(card.getByTitle('Run now'))).toBe(true)

    // The sheet shows what will run, says how freely, and is the person's to press.
    await openFromPage(page, id)
    await strip(page).getByRole('button', { name: 'Let it work by itself…' }).click()
    const sheet = page.getByTestId('own-time-sheet')
    const shown = await sheet.locator('blockquote').innerText()
    await expect(sheet).toContainText('With Full access it does not ask first')
    await expect(sheet).toContainText('send, pay, post and delete nothing')
    expect(await inside(sheet.getByRole('button', { name: 'Switch it on' }))).toBe(true)
    expect((await refused()).pending).toBe(true)
    for (const theme of process.env.SHEET_SHOTS ? ['light', 'dark'] : []) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(process.env.SHEET_SHOTS!, `sheet-${theme}.png`) })
    }
    await sheet.getByRole('button', { name: 'Switch it on' }).click()
    await expect(strip(page)).toContainText('Fridays at')
    expect(await routine()).toMatchObject({ enabled: 1, prompt: shown })
    await page.evaluate((id) => window.cove.routinesRunNow(id), before.id)
    await expect.poll(() => told(r.log).filter((t) => t.includes('works by itself now')).length, { timeout: 30_000 }).toBe(1)
    expect(told(r.log).find((t) => t.includes('works by itself now'))!.split('\n')[1]).toBe(shown)
  } finally {
    await app.close()
  }
})

/** Quit in the middle of its own job: started, it is not started again; never started, it runs once. */
const JOBS = '[Superagent] Weekly report works by itself now'
const jobs = (log: string): number => told(log).filter((t) => t.startsWith(JOBS)).length
const sql = (r: ReturnType<typeof rig>, q: string): string =>
  execFileSync('/usr/bin/sqlite3', ['-cmd', '.timeout 5000', join(r.data, 'cove.db'), q], { encoding: 'utf8' }).trim()
const DUE = "update routines set nextRunAt = (strftime('%s','now') - 3 * 86400) * 1000"
/** Weekly report, switched on, its time passed while Superagent was closed. */
async function dueJob(): Promise<ReturnType<typeof rig>> {
  const r = rig()
  const { app, page } = await r.launch({ FAKE_MAP: MAP })
  await page.evaluate(() => window.cove.userApps.addOurs('weekly-report'))
  await expect(strip(page)).toBeVisible({ timeout: 30_000 })
  const id = await weekly(page)
  await page.evaluate((id) => window.cove.userApps.ownTime(id, 'fri 15:00'), id)
  await app.close()
  sql(r, DUE)
  // Its chat was carried on three times before, and nobody wrote in it since: a new job starts anew.
  sql(r, "insert or replace into kv (key, value) select 'restartResume.counts', json_object(chatId, 3) from user_apps where catalogId = 'weekly-report'")
  return r
}
const routineOf = async (page: Run['page']): Promise<{ lastRunStatus: string | null; nextRunAt: number }> =>
  (await page.evaluate(() => window.cove.routinesList()))[0]

for (const how of ['quit just after the start', 'killed while it works'])
  test(`${how}: the job is carried on in its chat, not started again`, async () => {
    test.setTimeout(300_000)
    const r = await dueJob()
    let { app, page } = await r.launch({ FAKE_MS: '60000', FAKE_MAP: MAP })
    try {
      await expect.poll(() => jobs(r.log), { timeout: 100_000, intervals: [50] }).toBe(1)
      if (how.startsWith('quit')) await app.close()
      else {
        await page.waitForTimeout(3000)
        const gone = app.waitForEvent('close')
        app.process().kill('SIGKILL')
        await gone
      }
      ;({ app, page } = await r.launch({ FAKE_MS: '1500', FAKE_MAP: MAP }))
      expect((await routineOf(page)).nextRunAt).toBeGreaterThan(Date.now())
      await expect.poll(async () => (await routineOf(page)).lastRunStatus, { timeout: 60_000 }).toBe('ok')
      await expect(strip(page).or(page.getByTestId('sidebar-apps')).first()).toBeVisible()
      // Past the first looks at what is due.
      await page.waitForTimeout(75_000)
      expect(jobs(r.log)).toBe(1)
      const on = told(r.log).filter((t) => t.startsWith('[Superagent] Continue from where you stopped'))
      expect(on).toHaveLength(1)
      // It had shown no sign of the job, so the job goes along, to be done once.
      expect(on[0]).toContain('Unless its job is already done, do it now, once')
      expect(sql(r, 'select count(*) from routine_runs')).toBe('1')
    } finally {
      await app.close()
    }
  })

test('quit just before the start: the job still runs, once', async () => {
  test.setTimeout(300_000)
  const r = await dueJob()
  // Marked as running, and closed before its agent was told.
  sql(
    r,
    "update routines set lastRunStatus = 'running', lastRunAt = strftime('%s','now') * 1000; insert into routine_runs (id, routineId, startedAt, status) select 'cut', id, lastRunAt, 'running' from routines"
  )
  const { app, page } = await r.launch({ FAKE_MS: '1500', FAKE_MAP: MAP })
  try {
    await expect.poll(() => jobs(r.log), { timeout: 100_000 }).toBe(1)
    await expect.poll(async () => (await routineOf(page)).lastRunStatus, { timeout: 30_000 }).toBe('ok')
    await page.waitForTimeout(65_000)
    expect(jobs(r.log)).toBe(1)
    expect((await routineOf(page)).nextRunAt).toBeGreaterThan(Date.now())
  } finally {
    await app.close()
  }
})
