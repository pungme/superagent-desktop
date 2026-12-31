import { test, expect } from '@playwright/test'
import { rig } from './_user-apps'

// "i try stripe.com but then it goes to another website" (2026-12-29): a visited address that
// only contained what was typed was chosen. Made-up .test sites; empty home, stand-in agents.
test('Return opens the address that was typed', async () => {
  const r = rig()
  const { app, page } = await r.launch({})
  try {
    await page.evaluate(async () => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces)[0]
      await window.cove.chatCreate(ws.id)
      for (const [url, title] of [
        ['https://www.soundstripe.test/', 'Soundstripe'],
        ['https://soundstripe.test/music', 'Music']
      ])
        window.cove.historyRecord(url, title, ws.id, true)
    })
    // The Browser is not in a new project's strip by itself.
    await page.evaluate(() =>
      localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
    )
    await page.reload()
    await page.locator('.sidebar-item:has-text("proj")').first().click()
    await page.waitForSelector('textarea.easy-input', { timeout: 20_000 })
    await page.locator('.toolbar-btn[data-tab="browser"]:visible').click()
    const address = page.locator('.browser-address:visible')
    await expect(address).toBeVisible({ timeout: 10_000 })

    // Slowly, so the suggestions are there when Return comes; then at once.
    for (const delay of [120, 0]) {
      await address.click()
      await address.press('ControlOrMeta+a')
      await address.pressSequentially('stripe.test', { delay })
      if (delay) await page.waitForTimeout(400)
      await address.press('Enter')
      await expect(address).toHaveValue(/^https:\/\/stripe\.test\/?$/)
    }

    // The start of a visited address still completes, and a resting pointer chooses nothing.
    await address.click()
    await address.press('ControlOrMeta+a')
    await address.pressSequentially('sound', { delay: 120 })
    await expect(address).toHaveValue('soundstripe.test')
    await page.locator('.omnibox-item').last().hover()
    await address.press('Enter')
    await expect(address).toHaveValue(/^https:\/\/www\.soundstripe\.test\/?$/)
  } finally {
    await app.close()
  }
})
