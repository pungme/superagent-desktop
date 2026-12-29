import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { rig, shoot } from './_user-apps'

const KEY = 'cove.stripApps.v1'
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.STRIP_SHOTS
const four = ['files', 'board', 'term', 'browser']

test('existing profile: missing marker, unavailable settings, uncertainty and recovery', async () => {
  test.skip(!DATA || !SHOTS, 'needs data_copy and STRIP_SHOTS')
  test.setTimeout(180_000)
  const r = rig()
  mkdirSync(SHOTS!, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(r.data, 'cove.db'),
    `UPDATE kv SET value='default' WHERE key='space.active'; DELETE FROM kv WHERE key IN ('${KEY}', 'cove.onboarded'); UPDATE chats SET provider='claude', cwd=NULL; UPDATE workspaces SET path='${join(r.tmp, 'proj')}';`
  ])
  const { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' })
  const membership = () => page.evaluate((k) => localStorage.getItem(k), KEY)
  try {
    // Initial migration ran before the rig bypassed onboarding. The marker was absent.
    expect(JSON.parse((await membership())!).builtins).toEqual(expect.arrayContaining(four))
    const project = async () => {
      await page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: 'superagent' })
        .first()
        .locator('.sidebar-conductor-name')
        .click()
      await expect(page.locator('.desk-tabs:visible').first()).toBeVisible()
    }
    for (const theme of ['light', 'dark']) {
      await app.evaluate(
        ({ BrowserWindow }, theme) =>
          BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
        theme
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.waitForTimeout(1200)
      await project()
      const bar = page.locator('.desk-tabs:visible').first()
      for (const name of ['Files', 'Todo', 'Terminal', 'Browser'])
        await expect(bar.getByRole('button', { name, exact: true })).toBeVisible()
      await shoot(app, page, null, join(SHOTS!, `existing-no-marker-${theme}.png`))
    }
    await app.evaluate(({ ipcMain }) => {
      const main = ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, unknown> }
      ;(globalThis as any).stripTestHandlers = new Map(main._invokeHandlers)
    })
    for (const mode of ['empty', 'failed', 'uncertain']) {
      await page.evaluate((k) => {
        localStorage.removeItem(k)
        window.cove.kvDel(k)
      }, KEY)
      await page.evaluate(() => window.cove.kvAll())
      await app.evaluate(({ ipcMain }, mode) => {
        ipcMain.removeHandler('kv:all')
        ipcMain.handle('kv:all', () => {
          if (mode === 'failed') throw new Error('test read unavailable')
          return {}
        })
        if (mode === 'uncertain') {
          ipcMain.removeHandler('strip-apps:startup')
          ipcMain.handle('strip-apps:startup', () => {
            throw new Error('test store unavailable')
          })
        }
      }, mode)
      await page.reload()
      await page.waitForSelector('.sidebar')
      if (mode === 'uncertain') {
        expect(await membership()).toBeNull()
        const saved = await app.evaluate(async () =>
          (globalThis as any).stripTestHandlers.get('kv:all')()
        )
        expect(saved[KEY]).toBeUndefined()
        await project()
        await expect(
          page
            .locator('.desk-tabs:visible')
            .first()
            .getByRole('button', { name: 'Files', exact: true })
        ).toBeVisible()
      } else {
        expect(JSON.parse((await membership())!).builtins).toEqual(expect.arrayContaining(four))
      }
      await app.evaluate(({ ipcMain }) => {
        for (const channel of ['kv:all', 'strip-apps:startup']) {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, (globalThis as any).stripTestHandlers.get(channel))
        }
      })
      await page.reload()
      await page.waitForSelector('.sidebar')
      expect(JSON.parse((await membership())!).builtins).toEqual(expect.arrayContaining(four))
    }
    await page.evaluate(
      (k) => localStorage.setItem(k, JSON.stringify({ builtins: [], removed: [] })),
      KEY
    )
    await page.evaluate(() => window.cove.kvAll())
    await page.evaluate(() => localStorage.clear()) // cache loss; clear() is not mirrored
    await page.reload()
    await page.waitForSelector('.sidebar')
    expect(JSON.parse((await membership())!).builtins).toEqual([])
  } finally {
    await app.close()
  }
})
