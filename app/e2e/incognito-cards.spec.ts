import { test, expect, _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN } from './stand-in'

/**
 * A key and a saved login asked for in an incognito chat: each card says why it has no "Always" without a click.
 * The two requests are made up and only drawn. INCOGNITO_SHOTS=<dir> takes pictures.
 */
const SHOTS = process.env.INCOGNITO_SHOTS
const KEY = {
  toolName: 'mcp__cove-browser__run_with_key',
  preview: 'Use the key “shop-dev” in:\n/usr/bin/curl https://api.shop.example/orders\n\nRuns in an empty folder',
  card: {
    note: 'The key goes to this program only.',
    says: 'See which orders are open.',
    noAlways: 'Always allow is off in an incognito chat: it would keep this command after the chat.',
    short: {
      what: '/usr/bin/curl https://api.shop.example/orders',
      where: 'Runs in an empty folder',
      warn: 'The program gets the key itself.',
      code: false,
      cut: false
    }
  }
}
const LOGIN = {
  toolName: 'mcp__cove-browser__sign_in',
  preview: 'Sign in to shop.example as me@shop.example',
  noAlways: 'Always for this project is off in an incognito chat: it would keep this site after the chat.'
}

test('the key card and the login card say up front why there is no Always', async () => {
  test.setTimeout(120_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-incog-cards-'))
  for (const d of ['data', 'home', 'garden']) mkdirSync(join(tmp, d))
  writeFileSync(join(tmp, 'garden', 'README.md'), '# garden\n')
  const app = await electron.launch({
    args: [...NO_KEYCHAIN, join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      HOME: join(tmp, 'home'),
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: join(tmp, 'data'),
      COVE_E2E_PROJECT: join(tmp, 'garden'),
      COVE_E2E_CLAUDE_BIN: '/usr/bin/false',
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 760))
    await page.getByTestId('new-incognito-chat').click()
    const row = page.locator('.sidebar-chat-row.incognito')
    await expect(row).toHaveCount(1)
    const chat = await row.getAttribute('data-chat-id')
    const ask = (id: string, a: object): Promise<void> =>
      app.evaluate(({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0].webContents.send('guardrail:ask', x), {
        requestId: id, workspaceId: 'w', sessionId: chat, kind: 'login', expiresAt: Date.now() + 600_000, ...a
      })
    const over = (id: string): Promise<void> =>
      app.evaluate(({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0].webContents.send('guardrail:resolved', { requestId: x }), id)
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
      await page.emulateMedia({ colorScheme: theme })
      for (const [name, a, testid, why] of [
        ['key', KEY, 'key-use', 'key-use-no-always'],
        ['login', LOGIN, 'login-ask', 'login-no-always']
      ] as const) {
        await ask(`${name}-${theme}`, a)
        const card = page.locator(`[data-testid="${testid}"]:visible`)
        await expect(card.getByTestId(why)).toContainText('off in an incognito chat')
        await expect(card.getByRole('button', { name: /^Always/ })).toHaveCount(0)
        await expect(card.getByRole('button', { name: 'Allow once' })).toBeEnabled()
        // Drawn whole: a card fades in.
        await card.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((x) => x.finished.catch(() => undefined))))
        if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
        await over(`${name}-${theme}`)
        await expect(card).toHaveCount(0)
      }
    }
  } finally {
    await app.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
