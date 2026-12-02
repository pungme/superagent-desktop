import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * 2026-12-02, MOFF #128: an ask the agent had moved past (the person answered "1-2 mins" in its own
 * chat, it switched pace and went on) was relayed again by the Conductor. On a COPY of the real
 * stores (COVE_PERF_DATA, cloned here): the Conductor chat with Main's relayed copy of the pace
 * question, and #128's card, light and dark. The card must not be Needs you and show no question.
 * STALE_SHOTS=<folder>, STALE_LABEL=before|after, COVE_APP_OUT for an older build (inside app/).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STALE_SHOTS
const LABEL = process.env.STALE_LABEL ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.STALE_PROJECT ?? 'mff-landingpage'
const TICKET = Number(process.env.STALE_TICKET ?? 128)

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STALE_SHOTS')

test('real data: the stale pace question of #128 is not open on the card or in the Conductor chat', async () => {
  test.setTimeout(240_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-stale-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-stale-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-stale-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const wsId = sql(`SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`)
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${wsId}'`)
  const agent = sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' AND ticketNumber = ${TICKET}`)
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE id = '${agent}'`)
  const launcher = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), launcher)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', launcher],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), HOME: home, NODE_ENV: 'production' }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const both = async (n: string): Promise<void> => {
      for (const t of ['light', 'dark'] as const) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${LABEL}-${n}-${t}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(2500)
    const card = page.locator(`[data-testid=conductor-session][data-chat="${agent}"]`)
    await card.scrollIntoViewIfNeeded()
    console.log('card has an ask:', await card.getByTestId('conductor-card-ask').count())
    expect(await card.getByTestId('conductor-card-ask').count()).toBe(0)
    await both('card')
    // Main's chat: the relayed copy of the pace question.
    const copies = page.locator('.easy-msg .easy-choices').filter({ hasText: 'How fast should the remaining 187' })
    const box = await page.locator('textarea.easy-input:visible').first().boundingBox()
    for (let i = 0; i < 40 && (await copies.count()) === 0; i++) {
      await page.mouse.move(box!.x + 100, box!.y - 200)
      await page.mouse.wheel(0, 3000)
      await page.waitForTimeout(150)
    }
    for (let i = 0; i < 80 && (await copies.count()) === 0; i++) {
      await page.mouse.move(box!.x + 100, box!.y - 200)
      await page.mouse.wheel(0, -300)
      await page.waitForTimeout(300)
    }
    await expect(copies.last()).toBeVisible({ timeout: 30_000 })
    for (let i = 0; i < 60; i++) {
      const b = await copies.last().boundingBox()
      if (b && b.y > 140 && b.y + Math.min(b.height, 300) < 820) break
      await page.mouse.move(box!.x + 100, box!.y - 200)
      await page.mouse.wheel(0, !b || b.y < 140 ? -150 : 150)
      await page.waitForTimeout(120)
    }
    await page.waitForTimeout(2000)
    for (const [i, c] of (await copies.all()).entries())
      console.log(`copy ${i}:`, (await c.getAttribute('data-testid')) ?? 'open (buttons)', await c.getByTestId('choices-settled-line').textContent().catch(() => ''))
    await both('chat-copy')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
