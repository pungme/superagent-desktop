import { test, expect } from '@playwright/test'
import { rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { begin, panel } from './_app-start'
import { inApp } from './_user-apps'
import { checking, html, plain, serve, SHOTS, wait, type Check, type Reply, type Site } from './_ship-bad'

/** The sixth review: an older check is looked at while the newest one goes on. The line, its button and the Apps page stay with the newest. */
const GOOD = 'No problems found'
const line = (t: Check): Promise<string> => panel(t.page).innerText()
const main = (t: Check): Promise<string> => panel(t.page).locator('.uapp-next .uapp-job').innerText()
const tile = async (t: Check): Promise<string> => {
  await t.page.getByTestId('sidebar-apps').click()
  const it = t.page.locator(`.appsp-mine[data-app-id="${t.id}"]`)
  await it.scrollIntoViewIfNeeded()
  return it.innerText()
}
const shop = async (): Promise<{ s: Site; worse: () => void }> => {
  let bad = false
  const s = await serve((u): Reply => (u === '/' ? html(`<h1>Shop</h1>${bad ? '<a href=/orders>Orders</a>' : '<p>Open daily</p>'}`) : u === '/orders' ? { s: 500, b: '<h1>Broken</h1>' } : plain(u)))
  return { s, worse: () => void (bad = true) }
}
/** One good check, then the next one begins and the person looks back at the first. */
async function lookBack(t: Check, url: string, between: () => void): Promise<string> {
  await t.use('ship_look', { check: t.check, url })
  await t.use('apps_hand_in', { say: 'x', put: { checks: [{ id: t.check, ended: true, changed: ['Everything works.'] }], screens: [{ id: 'mine', check: t.check, name: 'Settings', state: 'fine' }] } })
  t.over()
  await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
  await expect(panel(t.page)).toContainText(GOOD)
  expect(await main(t)).toBe('Write the release notes')
  // What its agent says is said to be its word.
  await expect.poll(() => t.text()).toMatch(/What changed\s+Its agent says:\s+Everything works\./)
  expect(await t.text()).toMatch(/Settings\s+Its agent says: fine/)
  between()
  rmSync(join(dirname(t.dir), 'done'))
  await panel(t.page).getByRole('button', { name: 'Check it again' }).click()
  await expect.poll(() => t.kept('checks').length, { timeout: 30_000 }).toBe(2)
  await expect.poll(() => t.text()).toContain('No verdict yet')
  // Two checks of one day, each with its time.
  const names = String(await inApp(t.run.app, t.id, "[...document.querySelectorAll('#page nav button')].map((b) => b.textContent).join('|')")).split('|')
  expect(new Set(names).size, names.join()).toBe(2)
  for (const n of names) expect(n).toMatch(/, today, \d\d:\d\d/)
  await inApp(t.run.app, t.id, "document.querySelectorAll('#page nav button')[1].click()")
  await expect.poll(() => t.text()).toMatch(/An older check\. The newest, today, \d\d:\d\d.*?: No verdict yet\./)
  expect(await line(t)).not.toContain(GOOD)
  return String(t.kept('checks')[1].id)
}
for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  test(`the newest check found a fault while the older one is looked at, ${theme}`, async () => {
    test.setTimeout(170_000)
    const { s, worse } = await shop()
    await checking([s], s.url, async (t) => {
      const second = await lookBack(t, s.url, worse)
      await t.use('ship_look', { check: second, url: s.url })
      await t.use('apps_hand_in', { say: 'x', put: { checks: [{ id: second, ended: true }] } })
      t.over()
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await expect(panel(t.page)).toContainText('1 thing to fix first')
      expect(await line(t)).not.toContain(GOOD)
      expect(await main(t)).toBe('Check it again')
      // The page still shows the older one, and says so with what the newest found.
      await expect.poll(() => t.text()).toMatch(/An older check\. The newest, today, \d\d:\d\d.*?: 1 thing to fix first/)
      expect(await t.text()).toContain(GOOD)
      await t.snap('older-page')
      const on = await tile(t)
      expect(on).toContain('1 thing to fix first')
      expect(on).not.toContain(GOOD)
      if (SHOTS) await t.page.screenshot({ path: join(SHOTS, `older-apps-page-${theme}.png`) })
      await t.page.locator(`.appsp-mine[data-app-id="${t.id}"] .appsp-tile`).click()
      await inApp(t.run.app, t.id, "document.querySelector('#page .old button').click()")
      await expect.poll(() => t.text()).toMatch(/^1 thing to fix first$/m)
      expect(await t.text()).not.toContain('An older check')
      await t.snap('newest-page')
    }, theme)
  })
for (const [how, state] of [['stopped', 'You stopped it.'], ['died', 'used up its allowance']] as const)
  test(`the newest check ${how} while the older one is looked at`, async () => {
    test.setTimeout(170_000)
    const { s, worse } = await shop()
    await checking([s], s.url, async (t) => {
      await lookBack(t, s.url, () => {
        worse()
        if (how === 'died') writeFileSync(join(t.r.tmp, 'plan.json'), JSON.stringify([{ when: 'Check this app', steps: [[6000, 'Read', { file_path: '/x' }]], end: 'limit' }]))
      })
      if (how === 'stopped') await panel(t.page).getByRole('button', { name: 'Stop' }).click()
      await expect(panel(t.page)).toHaveAttribute('data-state', 'trouble', { timeout: 40_000 })
      await expect(panel(t.page)).toContainText(state)
      await expect(panel(t.page)).toContainText('No verdict yet')
      await wait(500)
      expect(await line(t)).not.toContain(GOOD)
      expect(await t.text()).toMatch(/An older check\. The newest, .*: No verdict yet\./)
      expect(await tile(t)).not.toContain(GOOD)
      // Looked at, it says that it stopped, and no more what comes next.
      await inApp(t.run.app, t.id, "document.querySelector('#page nav button').click()")
      await expect.poll(() => t.text()).toMatch(/The check stopped before a screen was opened|No verdict: the check stopped before its end/)
      expect(await t.text()).not.toMatch(/First what changed|has not finished|On it now/)
    })
  })

test('a check that was cut off when Superagent was quit says that it stopped', async () => {
  test.setTimeout(100_000)
  const row = { id: 'c-aaaaaaa1', project: 'shop', where: '/x/shop', kind: 'web', date: '2026-12-31', began: 5, since: '', count: 0, changed: [] }
  const t = await begin('ship-check', [{ when: 'zzz', say: 'x' }], { checks: [row], screens: [{ id: 'c-aaaaaaa1-s1', check: row.id, name: 'Start page', state: 'trying' }] })
  try {
    await expect.poll(() => inApp(t.run.app, t.id, 'document.body.innerText'), { timeout: 20_000 }).toContain('The check stopped before a screen was opened.')
    expect(await inApp(t.run.app, t.id, 'document.body.innerText')).toContain('Not finished')
  } finally {
    await t.close()
  }
})

test('the same for a check under way when Superagent is really quit and opened again', async () => {
  test.setTimeout(150_000)
  const { s } = await shop()
  try {
    await checking([s], s.url, async (t) => {
      expect(await t.text()).toContain('First what changed')
      await t.run.app.close()
      const again = await t.r.launch()
      try {
        await again.page.evaluate((id) => window.cove.userApps.open(id), t.id)
        await expect.poll(() => inApp(again.app, t.id, 'document.body.innerText').catch(() => ''), { timeout: 60_000 }).toContain('The check stopped before a screen was opened.')
      } finally {
        await again.app.close()
      }
    })
  } finally {
    s.s.close()
  }
})
