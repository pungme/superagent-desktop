import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { inApp } from './_user-apps'
import { begin, HAND, panel, told } from './_app-start'

/**
 * The parts of the shared start only some apps use (main/user-app-steps.ts), with the two example apps of
 * main/user-app-examples.ts: a month and a folder, project lines, words of the app's own, a job in a
 * conversation of its own, and the page's word on which button stands out. Apple Mail is never asked.
 */
test('for a month: turned, into a folder, one press; what the app refuses is said in place', async () => {
  test.setTimeout(90_000)
  const t = await begin('example-month', [{ when: 'Count this month', steps: [[300, HAND, { say: 'One', put: { things: [{ id: 'a', name: 'Seen' }, { id: 'b', name: 'Counted', where: '/x' }] } }]], last: 4000, say: 'One counted.' }])
  const { page, r, run } = t
  const choose = (p: string): Promise<void> =>
    run.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never
    }, p)
  try {
    const month = page.getByTestId('app-month')
    const start = month.getByRole('button', { name: 'Count the month' })
    await expect(start).toBeFocused()
    await expect(panel(page).locator('.uapp-field')).toHaveCount(0)
    const now = new Date()
    const words = (n: number): string => new Date(now.getFullYear(), now.getMonth() + n, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
    const first = now.getDate() >= 25 ? 0 : -1
    await expect(month).toContainText(words(first))
    if (!first) await expect(month.getByRole('button', { name: 'Month after' })).toBeDisabled()
    await month.getByRole('button', { name: 'Month before' }).click()
    await expect(month).toContainText(words(first - 1))

    // Mail is missing: said there, with the button that connects it. Not pressed: that would be the real Mail.
    const mail = join(r.tmp, 'needs-mail')
    mkdirSync(mail)
    await choose(mail)
    await month.getByRole('button', { name: /^Into/ }).click()
    await expect(month).toContainText('needs-mail')
    await start.click()
    await expect(panel(page).getByRole('alert')).toContainText('Apple Mail is not connected yet.')
    await expect(panel(page).getByRole('button', { name: 'Connect Apple Mail' })).toBeVisible()
    expect(told(r)).toEqual([])

    await choose(r.pages)
    await month.getByRole('button', { name: /^Into/ }).click()
    await start.click()
    const working = page.getByTestId('app-working')
    await expect(working).toContainText(words(first - 1), { timeout: 20_000 })
    await expect(working).toContainText('1 counted thing', { timeout: 15_000 })
    await expect(panel(page)).toContainText('One counted.', { timeout: 20_000 })
    expect(told(r)).toEqual([`Count this month:\n\n${words(first - 1)}\n${r.pages}`])
    // By itself once a month.
    await panel(page).getByRole('button', { name: 'Let it work by itself…' }).click()
    const sheet = page.getByTestId('own-time-sheet')
    await expect(sheet.getByLabel('Day')).toHaveValue('day-1')
    await sheet.getByRole('button', { name: 'Switch it on' }).click()
    await expect(panel(page)).toContainText('On the 1st of each month')
    const next = new Date((await page.evaluate(() => window.cove.routinesList()))[0].nextRunAt)
    expect([next.getDate(), next.getHours()]).toEqual([1, 8])
  } finally {
    await t.close()
  }
})

test('project lines, the app’s own words, the button that stands out, and a job in a conversation of its own', async () => {
  test.setTimeout(90_000)
  const t = await begin('example-lines', [{ when: 'in my own words', steps: [[300, HAND, { say: 'Two', put: { things: [{ id: 'a', name: 'Broken' }, { id: 'b', name: 'Also' }] } }]], say: 'Two found.' }])
  const { page, r, run } = t
  try {
    const tile = page.getByRole('group', { name: 'Start with a project' }).getByRole('button').first()
    await expect(tile).toContainText('3 changes since 1.0')
    await expect(tile).toContainText('Look at it')
    await tile.click()
    await expect(page.getByTestId('app-working')).toContainText('Looking at proj', { timeout: 20_000 })
    await expect(panel(page)).toContainText('Two found.', { timeout: 20_000 })
    expect(told(r)).toEqual([`Look at this, in my own words:\n\n${join(r.tmp, 'proj')}`])
    const main = panel(page).locator('.uapp-next .uapp-job')
    await expect(main).toHaveText('Look again')
    // Its page takes a moment to come after the hand-in.
    await expect.poll(() => inApp(run.app, t.id, 'document.readyState')).toBe('complete')
    await inApp(run.app, t.id, "superagent.data.set('next', 'Write it up')")
    await expect(main).toHaveText('Write it up', { timeout: 10_000 })

    await page.getByTestId('app-open-item').first().getByRole('button', { name: 'Fix this' }).click()
    await expect(panel(page)).toContainText('An agent is on it, in the project')
    // Nothing was said in the app's own chat.
    expect(told(r)).toHaveLength(1)
    await panel(page).getByRole('button', { name: 'Open its chat' }).click()
    await expect(page.getByTestId('app-pane').filter({ visible: true })).toHaveCount(0)
    expect(await page.evaluate(async () => (await window.cove.userApps.list()).length)).toBe(1)
  } finally {
    await t.close()
  }
})
