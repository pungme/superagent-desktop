import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { shortUse } from '../src/shared/keys'
import { watchSecretWhy } from '../src/shared/watch-message'
import { rig } from './_user-apps'

/**
 * The guard card of a turn an Apple Watch message started (main/watch-turn.ts): it says so, and has
 * no "Allow for this turn"; the cards of a kept key and a saved login have no "Always" then. The usual cards keep all of theirs. WATCH_SHOTS=<dir> saves pictures, WATCH_THEME=dark the dark ones.
 */
const SHOTS = process.env.WATCH_SHOTS
const THEME = process.env.WATCH_THEME === 'dark' ? 'dark' : 'light'

test('the guard card says that a Watch message started it, and asks each time', async () => {
  test.setTimeout(120_000)
  const r = rig()
  const { app, page } = await r.launch({ FAKE_MAP: '[]' })
  try {
    const chat = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id
      return window.cove.chatCreate(ws)
    })
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), THEME)
    await page.evaluate((t) => localStorage.setItem('cove.theme', t), THEME)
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
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(SHOTS, `guard-${THEME}.png`) })
    }
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('guardrail:resolved', { requestId: 'g1' })
    )
    await ask('g2', { preview: 'git push origin main' })
    await expect(card).toContainText('web, email or an agent’s page')
    await expect(page.getByTestId('guard-allow-turn')).toHaveCount(1)
    const end = (requestId: string): Promise<void> =>
      app.evaluate(({ BrowserWindow }, requestId) => BrowserWindow.getAllWindows()[0].webContents.send('guardrail:resolved', { requestId }), requestId)
    await end('g2')
    const uses = [{ key: 'made-up key', as: 'env' as const, env: 'API_KEY' }]
    const found = [{ argv: ['node', '/p/release.js'], path: '/usr/local/bin/node' }]
    const key = (always: boolean): object => ({
      toolName: 'mcp__cove-browser__run_with_key',
      kind: 'login',
      preview: 'Use the key “made-up key” in:\nnode /p/release.js\n\nRuns in /p',
      card: {
        note: 'n',
        says: 'Release the next version',
        ...(always ? { always: 'Always note' } : { noAlways: 'Always allow is off here.' }),
        short: shortUse(uses, found, '/p', { home: '/Users/x', code: true, ...(always ? { always: 'script' } : {}) })
      }
    })
    const login = { toolName: 'mcp__cove-browser__sign_in', kind: 'login', preview: 'Sign in to acme.test with “Acme”' }
    for (const [what, more, once, always] of [
      ['key', key, 'key-use-once', 'key-use-always'],
      ['login', () => login, 'login-once', 'login-always']
    ] as const) {
      await ask(`${what}1`, { ...more(false), why: watchSecretWhy(what) })
      await expect(card).toContainText(`never a go to use a ${what}`)
      await expect(page.getByTestId(once)).toHaveCount(1)
      await expect(page.getByTestId(always)).toHaveCount(0)
      if (SHOTS) {
        await page.waitForTimeout(900)
        await page.screenshot({ path: join(SHOTS, `${what}-${THEME}.png`) })
      }
      await end(`${what}1`)
      await ask(`${what}2`, more(true))
      await expect(page.getByTestId(always)).toHaveCount(1)
      await expect(card).not.toContainText('Apple Watch')
      await end(`${what}2`)
    }
  } finally {
    await app.close()
  }
})
