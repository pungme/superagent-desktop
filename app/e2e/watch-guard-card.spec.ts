import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { rig } from './_user-apps'

/**
 * The guard card of a turn an Apple Watch message started (main/watch-turn.ts): it says so, and has
 * no "Allow for this turn". The usual card keeps both of its own. WATCH_SHOTS=<dir>: light and dark.
 */
const SHOTS = process.env.WATCH_SHOTS

test('the guard card says that a Watch message started it, and asks each time', async () => {
  test.setTimeout(120_000)
  const r = rig()
  const { app, page } = await r.launch({ FAKE_MAP: '[]' })
  try {
    const chat = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id
      return window.cove.chatCreate(ws)
    })
    await page.reload()
    await page.waitForSelector('.sidebar')
    await page.locator(`.sidebar [data-chat-id="${chat}"], .sidebar [data-root-chat-id="${chat}"]`).first().click()
    const ask = (requestId: string, more: object): Promise<void> =>
      app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows()[0].webContents.send('guardrail:ask', a), {
        requestId,
        workspaceId: 'w',
        sessionId: chat,
        toolName: 'Bash',
        kind: 'guardrail',
        ...more
      })
    await ask('g1', {
      preview: '# Started from your Apple Watch: this needs your yes here.\ngit push origin main',
      why: 'A message from your Apple Watch started this work, and it pushes to a main branch. A Watch message is never a go for that, so it asks you here, each time.'
    })
    const card = page.locator('.easy-guard:visible')
    await expect(card).toContainText('A message from your Apple Watch started this work')
    await expect(card).toContainText('git push origin main')
    await expect(card).not.toContainText('web, email')
    await expect(page.getByTestId('guard-allow-turn')).toHaveCount(0)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(SHOTS, `guard-${theme}.png`) })
      }
    }
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('guardrail:resolved', { requestId: 'g1' })
    )
    await ask('g2', { preview: 'git push origin main' })
    await expect(card).toContainText('web, email or an agent’s page')
    await expect(page.getByTestId('guard-allow-turn')).toHaveCount(1)
  } finally {
    await app.close()
  }
})
