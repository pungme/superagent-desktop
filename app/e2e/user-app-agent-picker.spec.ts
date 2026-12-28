import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, onAppsPage, openFromPage, rig, shoot } from './_user-apps'

const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.APPS_SHOTS

// Implements the same app-server wire protocol as Codex, with no network or model calls.
const CODEX = `#!${process.execPath}
const fs = require('fs'), path = require('path')
if (process.argv.includes('--version')) { console.log('codex 0.100.0'); process.exit() }
if (process.argv.includes('login')) { console.error('Logged in using ChatGPT'); process.exit() }
if (!process.argv.includes('app-server')) process.exit()
let buf = '', cwd = '', sid = 'fake-codex-' + process.pid
const out = o => process.stdout.write(JSON.stringify(o) + '\\n')
process.stdin.on('data', c => {
 buf += c; let i
 while ((i = buf.indexOf('\\n')) >= 0) {
  const line = buf.slice(0, i); buf = buf.slice(i + 1)
  let m; try { m = JSON.parse(line) } catch { continue }
  if (m.id === undefined) continue
  let result = {}
  if (/^thread\\/(start|resume)$/.test(m.method)) { cwd = m.params.cwd; result = { thread: { id: sid } } }
  if (m.method === 'turn/start') result = { turn: { id: 'turn1' } }
  if (m.method === 'model/list') result = { data: [{ id: 'gpt-5.3-codex', model: 'gpt-5.3-codex', displayName: 'Codex stand-in', isDefault: true }] }
  out({ id: m.id, result })
  if (m.method === 'turn/start') {
    out({ method: 'turn/started', params: { threadId: sid, turn: { id: 'turn1' } } })
    const text = m.params.input.map(p => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ provider: 'codex', cwd, text }) + '\\n')
    setTimeout(() => {
      const page = (/page:([a-z0-9]+)/.exec(text) || [])[1]
      if (page && path.basename(cwd) === 'files') fs.copyFileSync(path.join(process.env.FAKE_PAGES, page + '.html'), path.join(cwd, 'index.html'))
      out({ method: 'item/completed', params: { threadId: sid, item: { type: 'agentMessage', id: 'a1', text: 'Built by the Codex stand-in.' } } })
      out({ method: 'turn/completed', params: { threadId: sid, turn: { id: 'turn1', status: 'completed' } } })
    }, 1200)
  }
 }
})
`

test('app choice reaches the builder; Change focuses; switching keeps data and undo', async () => {
  test.setTimeout(240_000)
  const r = rig()
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(r.data, f)])
    console.log('Copied-data chats/events:', execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), 'select count(*) from chats; select count(*) from chat_events;'], { encoding: 'utf8' }).trim())
    const scratch = join(r.tmp, 'proj')
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), `update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}';`])
  }
  const bin = join(r.tmp, 'home', '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['codex', 'claude', 'agy', 'gemini']) {
    const file = join(bin, name)
    if (name === 'claude') copyFileSync(join(r.tmp, 'claude'), file)
    else writeFileSync(file, name === 'codex' ? CODEX : '#!/bin/sh\nexit 1\n')
    chmodSync(file, 0o755)
  }
  copyFileSync(join(bin, 'codex'), join(r.tmp, 'bin', 'codex'))
  for (const [name, title] of [['one', 'Freezer'], ['two', 'Freezer updated']]) writeFileSync(join(r.pages, `${name}.html`), `<!doctype html><meta charset="utf-8"><title>${title}</title><style>:root{color-scheme:light dark}body{font:18px system-ui;padding:32px;color:CanvasText;background:Canvas}li{padding:12px}</style><h1>${title}</h1><p>Use these first</p><ul><li>Peas — 450 g — 28 December</li><li>Vegetable soup — 2 portions — 2 January</li><li>Blueberries — 300 g — 15 January</li></ul>`)
  const { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' })
  page.setDefaultTimeout(15_000)
  try {
    // Readiness is deterministic; both actual subprocesses above are stand-ins.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('env:detect')
      ipcMain.handle('env:detect', () => ({ claude: { installed: true, loggedIn: true }, codex: { installed: true, loggedIn: true }, antigravity: { installed: true, loggedIn: false } }))
    })
    await page.evaluate(() => localStorage.setItem('cove.provider', 'claude'))
    await page.reload()
    await page.getByTestId('sidebar-apps').click()
    await page.getByTestId('make-own').click()
    const sheet = page.getByTestId('new-app-sheet')
    await sheet.locator('textarea').fill('Keep a freezer list page:one')
    await sheet.getByRole('button', { name: 'Agent for this app', exact: true }).click()
    await expect(sheet.getByRole('menuitemradio', { name: /Gemini/ })).toBeDisabled()
    await sheet.getByRole('menuitemradio', { name: /Codex/ }).click()
    await sheet.getByRole('button', { name: /Make it/ }).click()
    await expect(sheet).toBeHidden()
    const bar = page.getByTestId('app-bar')
    await expect(bar).toBeVisible()
    const a = await page.evaluate(async () => (await window.cove.userApps.list()).find(a => a.name.includes('freezer'))!)
    expect(a).toBeTruthy()
    await expect.poll(() => inApp(app, a.id, 'document.title'), { timeout: 45_000 }).toBe('Freezer')
    expect(readFileSync(r.log, 'utf8')).toContain('"provider":"codex"')
    expect(await page.evaluate(() => localStorage.getItem('cove.provider'))).toBe('claude')
    await inApp(app, a.id, `superagent.data.set('food', [{name:'Peas',grams:450}])`)
    const composer = page.locator('textarea.easy-input:visible').first()
    await bar.getByRole('button', { name: 'Hide the chat', exact: true }).click()
    await bar.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(composer).toBeFocused()
    await composer.fill('Add dates page:two')
    await composer.press('Enter')
    await expect.poll(() => readFileSync(join(r.data, 'apps', a.id, 'files', 'index.html'), 'utf8')).toContain('Freezer updated')
    // Quiet windows defer refresh until focus returns; emit that event without showing a window.
    await page.waitForTimeout(350) // the source watcher coalesces saves for 250 ms
    // Answered a moment later: at once, 3 of 4 runs failed with "promise was garbage collected".
    await app.evaluate(async ({ app, BrowserWindow }) => {
      await new Promise((r) => setImmediate(r))
      app.emit('browser-window-focus', {}, BrowserWindow.getAllWindows()[0])
    })
    await expect.poll(() => inApp(app, a.id, 'document.title'), { timeout: 30_000 }).toBe('Freezer updated')
    await expect.poll(async () => (await page.evaluate(() => window.cove.userApps.list())).find(x => x.id === a.id)?.working).toBe(false)
    const before = (await page.evaluate(() => window.cove.userApps.list())).find(x => x.id === a.id)!
    expect(before.undo).toBeGreaterThan(0)
    // The existing composer's picker switches only this conversation.
    const settings = page.getByRole('button', { name: 'Show the settings', exact: true })
    if (await settings.isVisible()) await settings.click()
    await page.locator('button[title="Which agent and account run this chat"]:visible').click()
    await page.locator('.easy-agent-group[data-provider="claude"] > button.easy-agent-row:visible').click()
    await expect(page.locator('button[title="Which agent and account run this chat"]:visible')).toContainText('Claude')
    await expect.poll(() => inApp(app, a.id, `superagent.data.get('food')`)).toEqual([{ name: 'Peas', grams: 450 }])
    expect((await page.evaluate(() => window.cove.userApps.list())).find(x => x.id === a.id)?.undo).toBe(before.undo)
    await composer.fill('Keep the list page:two')
    await composer.press('Enter')
    await expect.poll(() => readFileSync(r.log, 'utf8')).toContain('Keep the list page:two')
    await expect.poll(async () => (await page.evaluate(() => window.cove.userApps.list())).find(x => x.id === a.id)?.working).toBe(false)
    expect(await page.evaluate((id) => window.cove.userApps.undo(id), a.id)).toEqual({ ok: true })
    await expect.poll(() => inApp(app, a.id, `superagent.data.get('food')`)).toEqual([{ name: 'Peas', grams: 450 }])
    await page.locator('button[title="Which agent and account run this chat"]:visible').click()
    await page.locator('.easy-agent-group[data-provider="codex"] > button.easy-agent-row:visible').click()
    await expect(page.locator('button[title="Which agent and account run this chat"]:visible')).toContainText('Codex')
    expect(await page.evaluate(() => localStorage.getItem('cove.provider'))).toBe('claude')
    if (SHOTS) mkdirSync(SHOTS, { recursive: true })
    const revealSidebar = async (): Promise<void> => {
      await page.locator('.sidebar').waitFor({ state: 'attached' })
      await page.waitForTimeout(650) // automatic folding follows the mounted desk's width
      if (await page.locator('.app.sidebar-collapsed:not(.sidebar-peek)').count()) await page.locator('.sidebar-show').click()
    }
    for (const theme of ['light', 'dark']) for (const width of [1440, 800]) {
      await app.evaluate(({ BrowserWindow, nativeTheme }, { theme, width }) => {
        nativeTheme.themeSource = theme as 'light' | 'dark'
        BrowserWindow.getAllWindows()[0].setSize(width, 900)
      }, { theme, width })
      await page.evaluate(t => localStorage.setItem('cove.theme', t), theme)
      await page.reload()
      await revealSidebar()
      await openFromPage(page, a.id)
      await expect(bar).toBeVisible()
      if (SHOTS) await shoot(app, page, a.id, join(SHOTS, `bar-${theme}-${width}.png`))
      if (SHOTS && width === 1440) {
        const pill = page.locator('button[title="Which agent and account run this chat"]:visible')
        if (await settings.isVisible()) await settings.click()
        await pill.click()
        await page.waitForTimeout(400)
        await shoot(app, page, a.id, join(SHOTS, `agent-change-${theme}.png`))
        await pill.click()
      }
      await bar.getByRole('button', { name: 'Hide the chat', exact: true }).click()
      const conductor = page.getByTestId('sidebar-conductor-row').filter({ hasText: 'superagent' }).first()
      if (await conductor.count()) {
        await revealSidebar()
        await conductor.locator('.sidebar-conductor-name').click()
        await page.waitForTimeout(600)
      }
      await revealSidebar()
      await (await onAppsPage(page, a.id)).click({ button: 'right' })
      await expect(page.getByRole('menuitem', { name: 'Change', exact: true })).toBeVisible()
      await expect(page.getByTestId('ctx-menu')).toHaveCSS('opacity', '1')
      if (SHOTS) await shoot(app, page, null, join(SHOTS, `menu-${theme}-${width}.png`))
      await page.getByRole('menuitem', { name: 'Change', exact: true }).click()
      await expect(composer).toBeFocused()
      if (await conductor.count()) {
        await revealSidebar()
        await conductor.locator('.sidebar-conductor-name').click()
        await page.waitForTimeout(600)
      }
      await revealSidebar()
      await page.getByTestId('sidebar-apps').click()
    await page.getByTestId('make-own').click()
      await sheet.getByRole('button', { name: 'Agent for this app', exact: true }).click()
      await expect(sheet.getByRole('menuitemradio', { name: /Claude/ })).toBeEnabled()
      if (SHOTS) await shoot(app, page, null, join(SHOTS, `picker-${theme}-${width}.png`))
      await sheet.getByRole('button', { name: 'Cancel' }).click()
    }
  } catch (e) {
    console.log('Stand-in app calls:', readFileSync(r.log, 'utf8').split('\n').filter(l => l.includes('/files')).map(l => l.slice(0, 300)))
    console.log('Screen:', await page.locator('body').innerText())
    throw e
  } finally { await app.close() }
})
