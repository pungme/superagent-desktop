import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * ⌘↩ while an agent works (2026-12-23, review of 31d624fd): Esc and Stop work in the seconds the old run
 * takes to end, and an attached picture and file go with the words. The stand-in claude ends slowly.
 * COVE_APP_OUT runs an older build.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.357 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...o }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 's1', ...o }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let busy = false
process.on('SIGINT', () => {}) // ends only when it is killed, 1.9 s after it is asked to
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type === 'control_request' && m.request.subtype === 'interrupt' && busy) {
      busy = false
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, duration_api_ms: 900 })
    }
    if (m.type !== 'user') continue
    const parts = [].concat(m.message.content)
    const text = parts.map((p) => p.text || '').join('')
    note({ text, images: parts.filter((p) => p.type === 'image').length })
    if (text.includes('BUSY')) {
      busy = true
      out({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm run build' } }] } })
    } else {
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'Looked at it.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 1800 })
    }
  }
})
`
type Line = { pid: number; text: string; images: number }

async function chat(run: (c: { page: Page; lines: () => Line[]; say: (t: string, key?: string) => Promise<void> }) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-stop-'))
  const [proj, log] = [join(tmp, 'proj'), join(tmp, 'log')]
  mkdirSync(proj)
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: join(tmp, 'data'),
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      FAKE_LOG: log,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      await window.cove.chatCreate(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id)
    })
    await page.reload()
    await page.locator('.sidebar-item').filter({ hasText: 'e2e-project' }).first().click()
    const input = page.locator('textarea.easy-input:visible').first()
    const say = async (text: string, key = 'Enter'): Promise<void> => {
      await input.fill(text)
      await input.press(key)
    }
    await say('BUSY build it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run build', { timeout: 30_000 })
    await run({
      page,
      say,
      lines: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : [])
    })
  } finally {
    await app.close()
  }
}

for (const how of ['Escape', 'Stop'] as const)
  test(`${how} right after ⌘↩ stops it: the message is taken back`, async () => {
    test.setTimeout(90_000)
    await chat(async ({ page, say, lines }) => {
      await say('INSTEAD do this', 'Meta+Enter')
      await page.waitForTimeout(400)
      const stop = page.locator('.easy-stop:visible').first()
      await expect(stop).toBeVisible({ timeout: 300 })
      if (how === 'Stop') await stop.click()
      else await page.locator('textarea.easy-input:visible').first().press('Escape')
      await page.waitForTimeout(7000)
      expect(lines().filter((l) => l.text.includes('INSTEAD'))).toEqual([])
      await expect(page.locator('.easy-stop:visible')).toHaveCount(0)
      await expect(page.getByTestId('system-notice').filter({ hasText: /^Stopped\./ })).toHaveCount(1)
      // …and the chat still works.
      await say('AGAIN please')
      await expect(page.locator('.easy-msg:visible', { hasText: 'Looked at it.' })).toHaveCount(1, { timeout: 20_000 })
      expect(lines().filter((l) => l.text.includes('INSTEAD'))).toEqual([])
    })
  })

test('⌘↩ sends the attached picture with the words, or by itself', async () => {
  test.setTimeout(90_000)
  await chat(async ({ page, say, lines }) => {
    const paste = (): Promise<void> =>
      page.locator('textarea.easy-input:visible').first().evaluate(async (el) => {
        const c = Object.assign(document.createElement('canvas'), { width: 40, height: 30 })
        c.getContext('2d')!.fillRect(0, 0, 20, 30)
        const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))
        const data = new DataTransfer()
        data.items.add(new File([blob], 'shot.png', { type: 'image/png' }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      })
    await paste()
    await expect(page.locator('.easy-attachment:visible')).toHaveCount(1)
    await say('INSTEAD look at this', 'Meta+Enter')
    await expect(page.locator('.easy-attachment:visible')).toHaveCount(0)
    await expect(page.locator('.easy-msg.easy-user:visible .easy-msg-images img')).toHaveCount(1)
    await expect.poll(() => lines().filter((l) => l.text.includes('INSTEAD')).map((l) => l.images), { timeout: 20_000 }).toEqual([1])
    await expect(page.locator('.easy-msg:visible', { hasText: 'Looked at it.' })).toHaveCount(1, { timeout: 20_000 })
    // No words, only a picture.
    await say('BUSY again')
    await expect(page.locator('.easy-step-now:visible').first()).toBeVisible({ timeout: 20_000 })
    await paste()
    await expect(page.locator('.easy-attachment:visible')).toHaveCount(1)
    await page.locator('textarea.easy-input:visible').first().press('Meta+Enter')
    await expect(page.locator('.easy-attachment:visible')).toHaveCount(0)
    await expect.poll(() => lines().reduce((n, l) => n + l.images, 0), { timeout: 20_000 }).toBe(2)
  })
})
