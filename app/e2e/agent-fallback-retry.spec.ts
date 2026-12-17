import { test, expect, _electron as electron } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Stand-in backends exercise the real renderer and persistence, without model
// calls. A data_copy supplies the surrounding real projects and transcripts.
for (const { conductor, initialProvider } of [
  { conductor: false, initialProvider: 'codex' as const },
  { conductor: true, initialProvider: 'codex' as const },
  { conductor: true, initialProvider: 'antigravity' as const }
]) {
  test(`${conductor ? 'Conductor Main' : 'regular chat'}: fallback from ${initialProvider} answers carried and later sends`, async () => {
    test.setTimeout(120_000)
    const data = mkdtempSync(join(tmpdir(), 'fallback-retry-'))
    const project = mkdtempSync(join(tmpdir(), 'fallback-project-'))
    writeFileSync(join(project, 'README.md'), '# fallback check\n')
    if (process.env.COVE_PERF_DATA) {
      for (const file of ['cove.db', 'transcripts.sqlite'])
        execFileSync('cp', ['-c', join(process.env.COVE_PERF_DATA, file), join(data, file)])
    }
    const entry = join(__dirname, '../out/main/quiet-launch.cjs')
    copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
    const app = await electron.launch({
      args: ['--use-mock-keychain', '--password-store=basic', entry],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: project,
        COVE_E2E_QUIET: '1',
        COVE_NO_GIT_FETCH: '1',
        NODE_ENV: 'production'
      }
    })
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await app.evaluate(({ ipcMain }) => {
        const g = globalThis as any
        g.fallbackStarts = []
        g.fallbackSends = []
        ipcMain.removeHandler('agent:start')
        ipcMain.handle('agent:start', (_e, opts) => {
          const id = `fallback-${g.fallbackStarts.length}`
          g.fallbackStarts.push({ id, provider: opts.provider, chatId: opts.chatId })
          return id
        })
        ipcMain.removeHandler('agent:suggestTitle')
        ipcMain.handle('agent:suggestTitle', () => null)
        ipcMain.removeAllListeners('agent:send')
        ipcMain.on('agent:send', (e, id, text) => {
          g.fallbackSends.push({ id, text })
          // The adopted first process is the exhausted backend. Its successor answers.
          if (g.fallbackStarts.filter((s: any) => s.chatId === g.targetChat).length < 2) return
          setTimeout(() => {
            e.sender.send(`agent:event:${id}`, {
              type: 'assistant',
              message: { content: [{ type: 'text', text: `Answered: ${text}` }] }
            })
            e.sender.send(`agent:event:${id}`, {
              type: 'result',
              subtype: 'success',
              is_error: false,
              result: `Answered: ${text}`
            })
          }, 50)
        })
      })
      const chatId = await page.evaluate(
        async ({ main, initialProvider }) => {
          localStorage.setItem('cove.onboarded', '1')
          localStorage.setItem('cove.connectionsOffered', '1')
          const tree = await window.cove.storeTree()
          const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
          const chat = main
            ? (await window.cove.conductorEnable(ws.id, []))!.chatId
            : await window.cove.chatCreate(ws.id)
          await window.cove.chatUpdate(chat, { provider: initialProvider, claudeSessionId: null })
          return chat
        },
        { main: conductor, initialProvider }
      )
      await app.evaluate((_e, id) => {
        ;(globalThis as any).targetChat = id
      }, chatId)
      await page.reload()
      await page.waitForSelector('.sidebar')
      if (conductor)
        await page
          .getByTestId('sidebar-conductor-row')
          .filter({ hasText: 'e2e-project' })
          .locator('.sidebar-conductor-name')
          .click()
      else await page.locator('.sidebar-item').filter({ hasText: 'e2e-project' }).first().click()
      const input = page.locator('textarea.easy-input:visible').first()
      await expect(input).toBeVisible()
      await input.fill('first instruction')
      await input.press('Enter')
      await expect
        .poll(() => app.evaluate(() => (globalThis as any).fallbackSends.length))
        .toBeGreaterThan(0)
      await app.evaluate(({ BrowserWindow }, id) => {
        const notice = {
          chatId: id,
          provider: 'antigravity',
          account: { id: 'agy:login', name: 'Your Antigravity login' },
          until: Date.now() + 3600000,
          alternatives: [],
          switchedTo: null,
          mode: 'auto',
          agents: ['codex'],
          switchedToAgent: 'codex',
          again: 'instruction from phone'
        }
        // Duplicate limit events for one outgoing process must be one handoff.
        for (let i = 0; i < 2; i++)
          BrowserWindow.getAllWindows()[0].webContents.send('accounts:limit', notice)
      }, chatId)
      await expect(
        page.locator('.easy-msg').filter({ hasText: 'continuing on Codex' })
      ).toHaveCount(1)
      await expect(
        page.locator('.easy-msg').getByText('Answered: instruction from phone', { exact: true })
      ).toBeVisible()
      await input.fill('message after switch')
      await input.press('Enter')
      await expect(
        page.locator('.easy-msg').getByText('Answered: message after switch', { exact: true })
      ).toBeVisible()
      await expect(page.locator('.easy-thinking:visible')).toHaveCount(0)
      const state = await app.evaluate(() => {
        const g = globalThis as any
        return {
          starts: g.fallbackStarts.filter((s: any) => s.chatId === g.targetChat),
          sent: g.fallbackSends
        }
      })
      expect(state.starts).toHaveLength(2)
      expect(state.starts[1].provider).toBe('codex')
      expect(state.sent.filter((s: any) => s.text === 'instruction from phone')).toHaveLength(1)
      await expect(
        page.locator('.easy-msg').filter({ hasText: 'continuing on Codex' })
      ).toHaveCount(1)
      if (process.env.FALLBACK_SHOTS) {
        mkdirSync(process.env.FALLBACK_SHOTS, { recursive: true })
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.screenshot({
            path: join(
              process.env.FALLBACK_SHOTS,
              `${conductor ? 'main' : 'regular'}-${initialProvider}-${theme}.png`
            )
          })
        }
      }
    } finally {
      await app.close()
      rmSync(data, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })
}
