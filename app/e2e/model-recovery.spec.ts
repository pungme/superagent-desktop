import { test, expect, _electron as electron } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('model rejection has one repair button, preserves input, and retries on provider Default', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'model-recovery-data-'))
  const project = mkdtempSync(join(tmpdir(), 'model-recovery-project-'))
  writeFileSync(join(project, 'README.md'), '# model recovery check\n')
  if (process.env.COVE_PERF_DATA)
    for (const file of ['cove.db', 'transcripts.sqlite'])
      execFileSync('cp', ['-c', join(process.env.COVE_PERF_DATA, file), join(data, file)])
  // Any copied background chat is pinned to the inert stand-in before startup.
  if (process.env.COVE_PERF_DATA)
    execFileSync('sqlite3', [join(data, 'cove.db'), "UPDATE chats SET provider='claude'"])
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
      COVE_E2E_CLAUDE_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1800, height: 1100 })
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as any
      g.modelStarts = []
      g.modelSends = []
      ipcMain.removeHandler('agent:start')
      ipcMain.handle('agent:start', (e, opts) => {
        const id = `model-recovery-${g.modelStarts.length}`
        g.modelStarts.push({ id, ...opts })
        setTimeout(
          () =>
            e.sender.send(`agent:event:${id}`, {
              type: 'system',
              subtype: 'init',
              session_id: 'preserved-thread',
              model: 'gpt-test',
              models: [{ id: 'gpt-test', label: 'Codex test', hint: '' }]
            }),
          100
        )
        return id
      })
      ipcMain.removeHandler('agent:suggestTitle')
      ipcMain.handle('agent:suggestTitle', () => null)
      ipcMain.removeAllListeners('agent:send')
      ipcMain.on('agent:send', (e, id, text) => {
        g.modelSends.push({ id, text })
        const count = g.modelStarts.filter((s: any) => s.chatId === g.modelChat).length
        setTimeout(() => {
          if (count === 1) {
            e.sender.send(`agent:event:${id}`, {
              type: 'result',
              is_error: true,
              subtype: 'error_during_execution',
              result:
                "The 'opus[1m]' model is not supported when using Codex with a ChatGPT account."
            })
          } else {
            e.sender.send(`agent:event:${id}`, {
              type: 'assistant',
              message: { content: [{ type: 'text', text: `Recovered: ${text}` }] }
            })
            e.sender.send(`agent:event:${id}`, {
              type: 'result',
              subtype: 'success',
              is_error: false
            })
          }
        }, 250)
      })
    })
    const chatId = await page.evaluate(async () => {
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      const id = await window.cove.chatCreate(ws.id)
      await window.cove.chatUpdate(id, { provider: 'codex', claudeSessionId: null })
      return id
    })
    await app.evaluate((_e, id) => {
      ;(globalThis as any).modelChat = id
    }, chatId)
    await page.reload()
    await page.waitForSelector('.sidebar')
    await page.locator('.sidebar-item').filter({ hasText: 'e2e-project' }).first().click()
    const chat = page.locator(`[data-chat-view="${chatId}"]`)
    const input = chat.locator('textarea.easy-input').first()
    await input.fill('Keep my unanswered phone request')
    await input.press('Enter')
    const repair = chat.getByRole('button', { name: 'Use provider default and retry', exact: true })
    await expect(repair).toHaveCount(1)
    await expect(chat.locator('.easy-error')).toContainText("'opus[1m]' model is not supported")
    await page.waitForTimeout(300)
    expect(await app.evaluate(() => {
      const g = globalThis as any
      return g.modelSends.filter((m: any) => g.modelStarts.some((s: any) => s.id === m.id && s.chatId === g.modelChat)).length
    })).toBe(1)
    if (process.env.MODEL_SHOTS) {
      mkdirSync(process.env.MODEL_SHOTS, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.screenshot({ path: join(process.env.MODEL_SHOTS, `model-failure-${theme}.png`) })
      }
    }
    await repair.click()
    await expect(
      chat.getByText('Recovered: Keep my unanswered phone request', { exact: true })
    ).toBeVisible()
    const starts = await app.evaluate(() => {
      const g = globalThis as any
      return g.modelStarts.filter((s: any) => s.chatId === g.modelChat)
    })
    expect(starts).toHaveLength(2)
    expect(starts[1].model).toBeUndefined()
    expect(starts[1].resumeSessionId).toBe('preserved-thread')
    await expect(repair).toHaveCount(0)
    if (process.env.MODEL_SHOTS)
      await page.screenshot({ path: join(process.env.MODEL_SHOTS, 'model-recovered.png') })
    // Replay the shared boundary's notice through the real renderer.
    await app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as any
      const id = g.modelStarts.filter((s: any) => s.chatId === g.modelChat).at(-1).id
      BrowserWindow.getAllWindows()[0].webContents.send(`agent:event:${id}`, {
        type: 'system', subtype: 'model_recovery', message: 'Network connection interrupted. Reconnecting automatically (retry delay capped at 30 seconds). Your request is kept. You can stop this turn at any time.'
      })
    })
    await expect(chat.getByText('Network connection interrupted.', { exact: false })).toHaveCount(1)
    const notice = chat.locator('.easy-system').filter({ hasText: 'Reconnecting automatically' })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await expect(notice).toBeVisible()
      await expect(notice).toHaveCSS('color', theme === 'light' ? 'rgba(0, 0, 0, 0.85)' : 'rgba(255, 255, 255, 0.86)')
      const presentation = await notice.evaluate((el) => {
        const style = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        const clocks = [...el.closest('[data-chat-view]')!.querySelectorAll('.easy-msg-time')]
        return {
          color: style.color,
          primary: getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim(),
          opacity: style.opacity,
          animation: style.animationName,
          overlappingClocks: clocks.filter((clock) => {
            const css = getComputedStyle(clock)
            const box = clock.getBoundingClientRect()
            return css.visibility !== 'hidden' && Number(css.opacity) > 0 &&
              box.top < rect.bottom && box.bottom > rect.top
          }).length
        }
      })
      expect(presentation.color).toBe(presentation.primary)
      expect(presentation.opacity).toBe('1')
      expect(presentation.animation).toBe('none')
      expect(presentation.overlappingClocks).toBe(0)
      if (process.env.MODEL_SHOTS)
        await chat.screenshot({ path: join(process.env.MODEL_SHOTS, `automatic-recovery-${theme}.png`) })
    }

  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})
