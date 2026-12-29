import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { join } from 'path'
import Database from 'better-sqlite3'
import { stripCopiedCompanion } from '../src/main/data-copy'

const source = process.env.COVE_PERF_DATA
const output = process.env.COPY_RELAY_OUT
test.skip(!source || !output, 'requires a data_copy folder and COPY_RELAY_OUT')

test('real-data copy stays offline through reconnect and pairing, in both themes', async () => {
  test.setTimeout(180_000)
  mkdirSync(output!, { recursive: true })
  const data = mkdtempSync(join(output!, 'data-'))
  const home = join(output!, 'home')
  const bin = join(home, '.local', 'bin')
  mkdirSync(data, { recursive: true })
  mkdirSync(bin, { recursive: true })
  for (const name of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(source!, name), join(data, name)])
  const before = new Database(join(data, 'cove.db'), { readonly: true })
  const devicesBefore = before.prepare('SELECT count(*) FROM devices').pluck().get()
  const chats = before.prepare('SELECT count(*) FROM chats').pluck().get()
  before.close()
  await stripCopiedCompanion(join(data, 'cove.db'))
  const after = new Database(join(data, 'cove.db'), { readonly: true })
  expect(after.prepare('SELECT count(*) FROM devices').pluck().get()).toBe(0)
  expect(after.prepare("SELECT count(*) FROM kv WHERE key LIKE 'companion.%'").pluck().get()).toBe(
    0
  )
  after.close()
  const tr = new Database(join(data, 'transcripts.sqlite'), { readonly: true })
  const messages = tr.prepare('SELECT count(*) FROM transcript_items').pluck().get()
  tr.close()
  for (const name of ['claude', 'codex', 'agy', 'gemini'])
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      COVE_USER_DATA: data,
      COVE_E2E_QUIET: '1',
      COVE_E2E_RELAY: '0',
      COVE_RELAY_URL: '',
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((w) => !w.isAlwaysOnTop())?.setSize(1440, 900)
    })
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const state = await page.evaluate(async () => {
      window.cove.companionReconnect()
      const push = await window.cove.companionTestPush('not-a-phone')
      let pairingBlocked = false
      try {
        await window.cove.companionPairStart()
      } catch {
        pairingBlocked = true
      }
      return { companion: await window.cove.companionState(), push, pairingBlocked }
    })
    expect(state.companion.relay.state).toBe('offline')
    expect(state.companion.machineId).toBe('')
    expect(state.companion.devices).toHaveLength(0)
    expect(state.push).toBe(false)
    expect(state.pairingBlocked).toBe(true)
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit('resume')
      powerMonitor.emit('unlock-screen')
    })
    expect(await page.evaluate(async () => (await window.cove.companionState()).relay.state)).toBe(
      'offline'
    )
    await page.locator('.sidebar-settings[title="Settings"]').click()
    for (const theme of ['light', 'dark']) {
      await page
        .locator('.mode-switch-btn', { hasText: theme === 'light' ? 'Light' : 'Dark' })
        .click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.locator('.settings-nav-item', { hasText: 'Phone' }).click()
      await expect(page.getByRole('heading', { name: 'Phone', exact: true })).toBeVisible()
      await page.screenshot({ path: join(output!, `${theme}.png`) })
      await page.locator('.settings-nav-item', { hasText: 'General' }).click()
    }
    writeFileSync(
      join(output!, 'result.json'),
      JSON.stringify({ devicesBefore, devicesAfter: 0, chats, messages, state }, null, 2)
    )
  } finally {
    await app.close()
  }
})
