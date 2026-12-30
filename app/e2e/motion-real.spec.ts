import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MOTION_MAC_OUT
const BEFORE = process.env.MOTION_MAC_BEFORE === '1'
test.skip(!DATA || !OUT, 'Requires a data_copy clone and artifact folder')

// Capture exact animation frames, not a reconstruction. All input is inside the hidden copy.
async function film(page: Page, target: Locator, name: string): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error(`Missing capture target ${name}`)
  const clip = { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1100, box.width + 16), height: Math.min(780, box.height + 16) }
  await page.evaluate(() => { for (const a of document.getAnimations()) a.pause() })
  for (let i = 0; i <= 8; i++) {
    await page.evaluate((t) => {
      for (const a of document.getAnimations()) {
        const duration = Number(a.effect?.getTiming().duration) || 260
        a.currentTime = Math.min(t, duration)
      }
    }, i * 40)
    await page.screenshot({ path: join(OUT!, `${name}-${i}.png`), clip })
  }
  await page.evaluate(() => { for (const a of document.getAnimations()) a.cancel() })
}

test('motion on real history: 37 agents, light/dark, steady first load and reduced motion', async () => {
  test.setTimeout(300_000)
  const root = mkdtempSync(join(tmpdir(), 'motion-mac-'))
  const data = join(root, 'data')
  execFileSync('cp', ['-cR', DATA!, data])
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  mkdirSync(bin); mkdirSync(home); mkdirSync(OUT!, { recursive: true })
  for (const name of ['claude', 'codex', 'agy', 'gemini']) {
    const path = join(bin, name)
    writeFileSync(path, '#!/bin/sh\nexit 0\n'); chmodSync(path, 0o755)
  }
  // One real child process, but entirely a stand-in: it emits protocol records only.
  // No tools are executed, no account is read, and no model service is contacted.
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'motion@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
const out = value => process.stdout.write(JSON.stringify(value) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 'motion-stub', model: 'claude-opus-5-5', tools: [] })
const picture = ${JSON.stringify(join(OUT!, 'agents-37-light.png'))}
let sent = false
process.stdin.on('data', () => {
  if (sent) return
  sent = true
  out({ type: 'assistant', session_id: 'motion-stub', message: { id: 'motion-tool', role: 'assistant', content: [{ type: 'tool_use', id: 'motion-read', name: 'Read', input: { file_path: '/motion-test-only' } }] } })
  out({ type: 'user', session_id: 'motion-stub', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'motion-read', is_error: true, content: 'Simulated error for renderer verification; no file was read.' }] } })
  setTimeout(() => out({ type: 'assistant', session_id: 'motion-stub', message: { id: 'motion-answer', role: 'assistant', content: [{ type: 'text', text: 'Motion verification reply. ' + 'This is a long stand-in response used to verify wrapping, scrolling and arrival feedback. '.repeat(30) + '\\n\\n![Motion verification screenshot](' + picture + ')'  }] } }), 350)
})
setInterval(() => {}, 1000)
`)

  const app = await electron.launch({
    args: [process.env.MOTION_MAC_MAIN || join(__dirname, '..', 'out', 'main', 'index.js'), '--use-mock-keychain', '--password-store=basic'],
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'), COVE_E2E_QUIET: '1', COVE_E2E_FAKE_WORKING: '1', COVE_NO_GIT_FETCH: '1', NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setSize(1440, 900)
      win.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    await page.waitForSelector('.sidebar')
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: 'wepush' }).filter({ hasNotText: 'portal' }).first()
    await row.locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid="conductor-panel"]:visible')
    await expect(panel).toBeVisible()
    await page.waitForTimeout(2000)
    const count = await panel.locator('[data-testid="conductor-session"]').count()
    expect(count).toBe(37)
    const stats = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'wepush')!
      const state = (await window.cove.conductorGet(ws.id))!
      const sessions = state.sessions.filter((s) => s.status !== 'closed')
      return { workspace: ws.id, agents: sessions.length, working: sessions.filter((s) => s.status === 'working').length, ids: sessions.map((s) => s.chatId) }
    })
    // Record long real history without logging its text.
    const history = await page.evaluate(async (ids) => {
      const sizes: { id: string; items: number; bytes: number }[] = []
      for (const id of ids) {
        const { json } = await window.cove.chatLoadSnapshot(id)
        const data = JSON.parse(json || '[]') as unknown[]
        sizes.push({ id, items: data.length, bytes: json.length })
      }
      return sizes.sort((a, b) => b.items - a.items)
    }, stats.ids)
    writeFileSync(join(OUT!, 'real-data.json'), JSON.stringify({ ...stats, history }, null, 2))
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.screenshot({ path: join(OUT!, `agents-37-${theme}.png`) })
    }
    // The Settings helper must skip its first mount and remain immediately readable on changes.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
    await expect(page.locator('.settings-page')).toBeVisible()
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'motion-change').length)).toBe(0)
    // Sample actual frame intervals during repeated settings changes, before capture instrumentation.
    await page.evaluate(() => {
      const w = window as unknown as { motionFrames: number[]; motionRaf: number }
      w.motionFrames = []
      let previous = performance.now()
      const tick = (now: number): void => {
        w.motionFrames.push(now - previous); previous = now
        w.motionRaf = requestAnimationFrame(tick)
      }
      w.motionRaf = requestAnimationFrame(tick)
      document.documentElement.classList.remove('app-asleep')
    })
    for (let i = 0; i < 10; i++) {
      await page.locator('.settings-nav-item').filter({ hasText: i % 2 ? 'About' : 'General' }).click()
      await page.waitForTimeout(280)
    }
    const frames = await page.evaluate(() => {
      const w = window as unknown as { motionFrames: number[]; motionRaf: number }
      cancelAnimationFrame(w.motionRaf)
      return { samples: w.motionFrames.length, over25ms: w.motionFrames.filter((t) => t > 25).length,
        worstMs: Math.max(...w.motionFrames) }
    })
    writeFileSync(join(OUT!, 'frames.json'), JSON.stringify(frames, null, 2))
    await page.evaluate(() => {
      const original = Element.prototype.animate
      Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
        const a = original.apply(this, args)
        queueMicrotask(() => { if (a.id === 'motion-change') a.pause() })
        return a
      }
      document.documentElement.classList.remove('app-asleep')
    })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.locator('.settings-nav-item').filter({ hasText: 'General' }).click()
      await page.locator('.settings-nav-item').filter({ hasText: 'About' }).click()
      await expect(page.locator('.settings-section-head h2')).toHaveText('About')
      if (!BEFORE) expect(await page.evaluate(() => document.getAnimations().some((a) => a.id === 'motion-change'))).toBe(true)
      await film(page, page.locator('.settings-page'), `settings-${theme}`)
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.locator('.settings-nav-item').filter({ hasText: 'General' }).click()
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'motion-change').length)).toBe(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const search = page.getByRole('combobox', { name: 'Search settings' })
    await search.fill('sound')
    await expect(search).toBeFocused()
    await page.screenshot({ path: join(OUT!, 'settings-search-dark.png') })
    await page.locator('.settings-done').click()
    await row.locator('.sidebar-conductor-name').click()
    // A real right-click menu, with stable button rectangles throughout the reveal.
    await row.locator('.sidebar-conductor-name').click({ button: 'right' })
    const menu = page.locator('.ctx-menu').first()
    await expect(menu).toBeVisible()
    const rect = await menu.boundingBox()
    await film(page, menu, 'menu-dark')
    expect(await menu.boundingBox()).toEqual(rect)
    await page.keyboard.press('Escape')
    // A real long chat, using the existing transcript and tool rows.
    const id = history[0].id
    await page.evaluate(() => {
      const w = window as unknown as { historyEntrances: string[] }
      w.historyEntrances = []
      document.addEventListener('animationstart', (e) => {
        if (e.animationName.startsWith('easy-msg-in')) w.historyEntrances.push(e.animationName)
      })
    })
    await panel.locator(`[data-chat="${id}"] .cr-open`).first().click()
    const chat = page.locator(`[data-testid="agent-docked-chat"][data-desk="${id}"]`)
    await expect(chat.locator('.easy-msg').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1000)
    const historyAnimations = await chat.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation && a.animationName.startsWith('easy-msg-in')).length)
    expect(historyAnimations).toBe(0)
    expect(await page.evaluate(() => (window as unknown as { historyEntrances: string[] }).historyEntrances)).toEqual([])
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.screenshot({ path: join(OUT!, `long-chat-${theme}.png`) })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    const tools = chat.locator('.easy-tools-toggle:visible').last()
    if (await tools.count()) {
      if (await tools.getAttribute('aria-expanded') === 'true') await tools.click()
      await tools.click()
      await expect(tools).toHaveAttribute('aria-expanded', 'true')
      await film(page, chat, 'tool-steps-dark')
    }
    // Send through the normal composer to the stand-in CLI. The copied history remains in place.
    const input = chat.locator('textarea.easy-input')
    await input.fill('Motion verification: reply using the local stand-in only.')
    await input.press('Enter')
    await expect(chat.locator('.easy-msg').filter({ hasText: 'Motion verification reply.' })).toBeVisible({ timeout: 30_000 })
    await expect(chat.getByRole('img', { name: 'Motion verification screenshot' })).toBeVisible({ timeout: 15_000 })
    await page.screenshot({ path: join(OUT!, 'running-stub-long-output-dark.png') })
    await page.getByTestId('conductor-inspector-back').click()
    await expect(panel.locator('.cd-tree:visible')).toBeVisible()
    // Progress is a true status update on the copied database only.
    await page.evaluate(async ({ workspace, id }) => window.cove.conductorMark(workspace, id, 'done', 'Motion verification complete'), { workspace: stats.workspace, id })
    await page.waitForTimeout(1400)
    await page.screenshot({ path: join(OUT!, 'agent-finished-dark.png') })
    // Explore the remaining top-level surfaces without changing the person's data.
    for (const [event, name] of [['cove:open-today', 'today'], ['cove:open-routines', 'routines']]) {
      await page.evaluate((event) => window.dispatchEvent(new CustomEvent(event)), event)
      await page.waitForTimeout(300)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.screenshot({ path: join(OUT!, `${name}-${theme}.png`) })
      }
    }
    await page.getByTestId('sidebar-apps').click()
    await page.waitForTimeout(300)
    await expect(page.getByTestId('apps-page')).toBeVisible()
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.screenshot({ path: join(OUT!, `apps-${theme}.png`) })
    }
    await page.evaluate(() => {
      document.addEventListener('animationstart', (e) => {
        if ((e.target as Element).matches('.new-project')) {
          for (const a of (e.target as Element).getAnimations()) a.pause()
        }
      })
    })
    await page.getByRole('button', { name: 'New group', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'New group' })
    await expect(dialog).toBeVisible()
    const dialogBox = await dialog.boundingBox()
    await film(page, dialog, 'dialog-dark')
    if (!BEFORE) expect(await dialog.boundingBox()).toEqual(dialogBox)
    await expect(dialog.getByPlaceholder('Group name')).toBeFocused()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
  } finally { await app.close() }
})
