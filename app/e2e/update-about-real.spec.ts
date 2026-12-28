import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dataSource = process.env.COVE_PERF_DATA
const shots = process.env.UPDATE_SHOTS
const tag = process.env.UPDATE_TAG ?? 'after'
test.skip(!dataSource || !shots, 'Needs read-only data copy and screenshot folder')
test('About update states stay aligned on real data in both themes and widths', async () => {
  test.setTimeout(180_000)
  const tmp = mkdtempSync(join(tmpdir(), 'update-about-'))
  const data = join(tmp, 'data')
  const home = join(tmp, 'home')
  mkdirSync(data)
  mkdirSync(home)
  mkdirSync(shots!, { recursive: true })
  for (const file of ['cove.db', 'transcripts.sqlite'])
    execFileSync('/bin/cp', ['-c', join(dataSource!, file), join(data, file)])
  const agent = join(tmp, 'agent')
  writeFileSync(agent, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.358"; fi\nexit 0\n')
  chmodSync(agent, 0o755)
  const instance = await electron.launch({
    args: [
      join(__dirname, '../out/main/index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: agent,
      COVE_E2E_AGY_BIN: agent,
      COVE_E2E_DOT: '1',
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  instance.process().stderr?.on('data', (chunk) => console.log(String(chunk)))
  try {
    await expect
      .poll(
        () =>
          instance.windows().some((p) => p.url().includes('index.html') && !p.url().includes('#')),
        { timeout: 60_000 }
      )
      .toBe(true)
    const page = instance
      .windows()
      .find((p) => p.url().includes('index.html') && !p.url().includes('#'))!
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await instance.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('app:version')
      ipcMain.handle('app:version', () => '2.1.38-beta.2')
    })
    const measures: unknown[] = []
    for (const width of [1440, 760]) {
      await instance.evaluate(({ BrowserWindow }, width) => {
        const win = BrowserWindow.getAllWindows().find(
          (w) =>
            w.webContents.getURL().includes('index.html') && !w.webContents.getURL().includes('#')
        )!
        win.setSize(width, 900)
        win.webContents.setZoomFactor(1)
      }, width)
      for (const state of [
        'idle',
        'checking',
        'current',
        'downloading',
        'offline',
        'long-error',
        'reopen'
      ]) {
        await page.reload()
        await page.waitForSelector('.sidebar', { state: 'attached' })
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
        await page.locator('.settings-nav-item[title="About"]').click()
        await expect(page.locator('.settings-about')).toBeVisible()
        await instance.evaluate(({ ipcMain }, state) => {
          ipcMain.removeHandler('update:check')
          ipcMain.handle('update:check', () =>
            state === 'checking'
              ? new Promise(() => {})
              : {
                  current: '2.1.38-beta.2',
                  latest: null,
                  ...(state === 'offline'
                    ? { error: "Couldn't reach the update server — check your connection." }
                    : {}),
                  ...(state === 'long-error'
                    ? {
                        error:
                          'Could not download update: ' +
                          'the remote server returned an unexpected response. '.repeat(8)
                      }
                    : {}),
                  ...(state === 'reopen'
                    ? {
                        error:
                          'The update service stopped responding. Quit and reopen Superagent, then check for updates.'
                      }
                    : {})
                }
          )
        }, state)
        if (state === 'downloading') {
          await instance.evaluate(({ BrowserWindow }) => {
            for (const win of BrowserWindow.getAllWindows())
              win.webContents.send('update:progress', { version: '2.1.38-beta.2', percent: 43 })
          })
          await expect(page.locator('.settings-update-msg')).toContainText('43%')
        } else if (state !== 'idle') {
          await page.locator('.settings-about button').click()
          if (state === 'checking')
            await expect(page.locator('.settings-about button')).toHaveText('Checking…')
          else await expect(page.locator('.settings-update-msg')).toBeVisible()
        }
        for (const theme of ['light', 'dark']) {
          await page.evaluate((theme) => {
            document.documentElement.setAttribute('data-theme', theme)
            window.cove.setTheme(theme as 'light' | 'dark')
          }, theme)
          await page.waitForTimeout(100)
          const box = await page.locator('.settings-about').boundingBox()
          const button = await page.locator('.settings-about button').boundingBox()
          measures.push({ width, state, theme, box, button })
          if (tag === 'after') {
            expect(Math.abs(box!.x + box!.width - 17 - button!.x - button!.width)).toBeLessThan(2)
            expect(button!.y - box!.y).toBeLessThan(70)
            expect(
              await page.locator('.settings-about').evaluate((e) => e.scrollWidth <= e.clientWidth)
            ).toBe(true)
          }
          await page.screenshot({ path: join(shots!, `${tag}-${width}-${state}-${theme}.png`) })
        }
      }
    }
    writeFileSync(join(shots!, `${tag}-measurements.json`), JSON.stringify(measures, null, 2))
  } finally {
    await instance.close()
  }
})
